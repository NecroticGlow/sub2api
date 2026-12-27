//go:build unit

package service

import (
	"context"
	"errors"
	"testing"

	"github.com/Wei-Shaw/sub2api/internal/config"
	"github.com/stretchr/testify/require"
)

func apiKeyFallbackTestContext(primaryGroupID, fallbackGroupID int64) context.Context {
	primary := &Group{ID: primaryGroupID, Name: "primary", Platform: PlatformOpenAI, Status: StatusActive, Hydrated: true}
	fallback := &Group{ID: fallbackGroupID, Name: "fallback", Platform: PlatformOpenAI, Status: StatusActive, Hydrated: true}
	return WithAPIKeyGroupFallbackRouting(context.Background(), &APIKey{
		GroupID:         &primaryGroupID,
		FallbackGroupID: &fallbackGroupID,
		Group:           primary,
		FallbackGroup:   fallback,
	})
}

func newAPIKeyFallbackOpenAIService(accounts []Account) *OpenAIGatewayService {
	cfg := &config.Config{}
	cfg.Gateway.Scheduling.LoadBatchEnabled = false
	return &OpenAIGatewayService{
		accountRepo: schedulerGroupAwareOpenAIAccountRepo{
			schedulerTestOpenAIAccountRepo: schedulerTestOpenAIAccountRepo{accounts: accounts},
		},
		cache:              &schedulerTestGatewayCache{},
		cfg:                cfg,
		concurrencyService: NewConcurrencyService(schedulerTestConcurrencyCache{}),
	}
}

type keyFallbackGatewayRepo struct {
	*mockAccountRepoForPlatform
}

func (r keyFallbackGatewayRepo) ListSchedulableByGroupIDAndPlatforms(_ context.Context, id int64, _ []string) ([]Account, error) {
	var candidates []Account
	for _, a := range r.accounts {
		if a.GroupIDs[0] == id {
			candidates = append(candidates, a)
		}
	}
	return candidates, nil
}

func TestGatewayProviderFailoverRespectsAPIKeyFallbackExclusions(t *testing.T) {
	primary := &Group{ID: 701, Platform: PlatformAnthropic, Status: StatusActive, Hydrated: true}
	backup := &Group{ID: 702, Platform: PlatformAnthropic, Status: StatusActive, Hydrated: true}
	ctx := WithAPIKeyGroupFallbackRouting(t.Context(), &APIKey{
		GroupID: &primary.ID, Group: primary, FallbackGroupID: &backup.ID, FallbackGroup: backup,
	})
	state := enabledTestFailover()
	ctx = WithRequestFailover(ctx, state)
	repo := &mockAccountRepoForPlatform{accountsByID: map[int64]*Account{}}
	for _, group := range []*Group{primary, backup} {
		account := &Account{
			ID: group.ID + 1000, GroupIDs: []int64{group.ID}, Platform: PlatformAnthropic,
			Type: AccountTypeAPIKey, Status: StatusActive, Schedulable: true, Concurrency: 1,
		}
		repo.accounts = append(repo.accounts, *account)
		repo.accountsByID[account.ID] = account
	}
	svc := &GatewayService{
		accountRepo: keyFallbackGatewayRepo{repo}, cfg: testConfig(),
		groupRepo: &mockGroupRepoForGateway{groups: map[int64]*Group{primary.ID: primary, backup.ID: backup}},
	}
	excluded := map[int64]struct{}{1701: {}}
	selection, err := svc.SelectAccountWithLoadAwareness(ctx, &primary.ID, "", "claude-sonnet-4-6", excluded, "", 0)
	require.NoError(t, err)
	require.NotNil(t, selection)
	require.EqualValues(t, 1702, selection.Account.ID)
	require.True(t, selection.UsedAPIKeyFallback)
	require.Equal(t, backup.ID, state.currentTurn().selection.RoutedGroupID)
	selection.ReleaseFunc()
	excluded[1702] = struct{}{}
	_, err = svc.SelectAccountWithLoadAwareness(ctx, &primary.ID, "", "claude-sonnet-4-6", excluded, "", 0)
	require.ErrorIs(t, err, ErrNoAvailableAccounts)
}

func TestAPIKeyGroupFallback_PrimaryAlwaysWins(t *testing.T) {
	resetOpenAIAdvancedSchedulerSettingCacheForTest()
	primaryGroupID := int64(51001)
	fallbackGroupID := int64(51002)
	svc := newAPIKeyFallbackOpenAIService([]Account{
		{ID: 52001, GroupIDs: []int64{primaryGroupID}, Platform: PlatformOpenAI, Type: AccountTypeAPIKey, Status: StatusActive, Schedulable: true, Concurrency: 1},
		{ID: 52002, GroupIDs: []int64{fallbackGroupID}, Platform: PlatformOpenAI, Type: AccountTypeAPIKey, Status: StatusActive, Schedulable: true, Concurrency: 1},
	})

	selection, _, err := svc.SelectAccountWithScheduler(
		apiKeyFallbackTestContext(primaryGroupID, fallbackGroupID),
		&primaryGroupID, "", "", "gpt-5.4", nil, OpenAIUpstreamTransportAny, false,
	)

	require.NoError(t, err)
	require.Equal(t, int64(52001), selection.Account.ID)
	require.False(t, selection.UsedAPIKeyFallback)
	require.Zero(t, selection.RoutedGroupID)
}

func TestAPIKeyGroupFallback_UsesFallbackOnlyAfterPrimaryUnavailable(t *testing.T) {
	resetOpenAIAdvancedSchedulerSettingCacheForTest()
	primaryGroupID := int64(51011)
	fallbackGroupID := int64(51012)
	svc := newAPIKeyFallbackOpenAIService([]Account{
		{ID: 52012, GroupIDs: []int64{fallbackGroupID}, Platform: PlatformOpenAI, Type: AccountTypeAPIKey, Status: StatusActive, Schedulable: true, Concurrency: 1},
	})

	selection, _, err := svc.SelectAccountWithScheduler(
		apiKeyFallbackTestContext(primaryGroupID, fallbackGroupID),
		&primaryGroupID, "", "", "gpt-5.4", nil, OpenAIUpstreamTransportAny, false,
	)

	require.NoError(t, err)
	require.Equal(t, int64(52012), selection.Account.ID)
	require.True(t, selection.UsedAPIKeyFallback)
	require.Equal(t, fallbackGroupID, selection.RoutedGroupID)
}

func TestAPIKeyGroupFallback_DoesNotRunForInfrastructureError(t *testing.T) {
	primaryGroupID := int64(51021)
	fallbackGroupID := int64(51022)
	ctx := apiKeyFallbackTestContext(primaryGroupID, fallbackGroupID)

	fallback, _, ok := apiKeyFallbackGroupForSelection(ctx, &primaryGroupID, errors.New("database unavailable"))

	require.False(t, ok)
	require.Nil(t, fallback)
}

func TestAPIKeyGroupFallback_AccountSelectionPreservesPrimaryFirst(t *testing.T) {
	primaryGroupID := int64(51023)
	fallbackGroupID := int64(51024)
	ctx := apiKeyFallbackTestContext(primaryGroupID, fallbackGroupID)
	var attempted []int64

	account, err := selectAccountWithAPIKeyGroupFallback(ctx, &primaryGroupID, "gpt-test", func(_ context.Context, groupID *int64) (*Account, error) {
		attempted = append(attempted, *groupID)
		if *groupID == primaryGroupID {
			return nil, ErrNoAvailableAccounts
		}
		return &Account{ID: 52024}, nil
	})

	require.NoError(t, err)
	require.Equal(t, int64(52024), account.ID)
	require.Equal(t, []int64{primaryGroupID, fallbackGroupID}, attempted)
}

func TestAPIKeyGroupFallback_RejectsInvalidConfiguration(t *testing.T) {
	primaryGroupID := int64(51031)
	fallbackGroupID := int64(51032)
	primary := &Group{ID: primaryGroupID, Platform: PlatformOpenAI, Status: StatusActive, Hydrated: true}
	fallback := &Group{ID: fallbackGroupID, Platform: PlatformAnthropic, Status: StatusActive, Hydrated: true}
	ctx := WithAPIKeyGroupFallbackRouting(context.Background(), &APIKey{
		GroupID:         &primaryGroupID,
		FallbackGroupID: &fallbackGroupID,
		Group:           primary,
		FallbackGroup:   fallback,
	})

	selected, _, ok := apiKeyFallbackGroupForSelection(ctx, &primaryGroupID, ErrNoAvailableAccounts)

	require.False(t, ok)
	require.Nil(t, selected)
}
