//go:build unit

package service

import (
	"context"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
)

// Exercise both real accounting entrypoints: testing CalculateCostUnified alone
// would miss an extra multiplier applied before it receives RateMultiplier.
func TestDeepSeekRecordUsagePeakAppliedOnce(t *testing.T) {
	for _, model := range []struct {
		name    string
		offPeak float64
	}{
		{"deepseek-v4-flash", 1000*1.54e-6 + 500*4.62e-6 + 1000*.049e-6},
		{"deepseek-v4.1-flash", 1000*1.05e-6 + 500*4.2e-6 + 1000*.021e-6},
		{"deepseek-v4-pro", 1000*4.62e-6 + 500*13.86e-6 + 1000*.154e-6},
	} {
		for _, slot := range []struct {
			name      string
			at        time.Time
			priceRate float64
		}{
			{"weekday_peak", time.Date(2026, 11, 27, 2, 0, 0, 0, time.UTC), 2},
			{"weekday_off_peak", time.Date(2026, 11, 27, 4, 0, 0, 0, time.UTC), 1},
			{"weekend", time.Date(2026, 11, 28, 2, 0, 0, 0, time.UTC), 1},
		} {
			for _, transport := range []string{"gateway", "openai"} {
				t.Run(model.name+"/"+slot.name+"/"+transport, func(t *testing.T) {
					logs := &openAIRecordUsageLogRepoStub{inserted: true}
					users := &openAIRecordUsageUserRepoStub{}
					subscriptions := &openAIRecordUsageSubRepoStub{}
					groupID := int64(18)
					key := &APIKey{ID: 11, GroupID: &groupID, Group: &Group{ID: groupID, Platform: PlatformDeepseek, RateMultiplier: .35}}
					user := &User{ID: 12}
					account := &Account{ID: 13, Platform: PlatformDeepseek}
					var err error
					if transport == "gateway" {
						svc := newGatewayRecordUsageServiceForTest(logs, users, subscriptions)
						svc.resolver = NewModelPricingResolver(nil, svc.billingService)
						err = svc.RecordUsage(context.Background(), &RecordUsageInput{
							Result: &ForwardResult{RequestID: t.Name(), Model: model.name, UpstreamModel: model.name, Usage: ClaudeUsage{InputTokens: 1000, OutputTokens: 500, CacheReadInputTokens: 1000}},
							APIKey: key, User: user, Account: account, PricingAt: slot.at,
						})
					} else {
						svc := newOpenAIRecordUsageServiceForTest(logs, users, subscriptions, nil)
						svc.resolver = NewModelPricingResolver(nil, svc.billingService)
						err = svc.RecordUsage(context.Background(), &OpenAIRecordUsageInput{
							Result: &OpenAIForwardResult{RequestID: t.Name(), Model: model.name, BillingModel: model.name, UpstreamModel: model.name, Usage: OpenAIUsage{InputTokens: 2000, OutputTokens: 500, CacheReadInputTokens: 1000}},
							APIKey: key, User: user, Account: account, PricingAt: slot.at,
						})
					}
					require.NoError(t, err)
					require.NotNil(t, logs.lastLog)
					require.Equal(t, .35, logs.lastLog.RateMultiplier, "DeepSeek's tariff must not multiply the user's group rate again")
					expected := model.offPeak * slot.priceRate
					require.InDelta(t, expected, logs.lastLog.TotalCost, 1e-12)
					require.InDelta(t, QuantizeUsageBillingAmount(expected*.35), logs.lastLog.ActualCost, 1e-12)
					require.Equal(t, 1, users.deductCalls)
					require.InDelta(t, logs.lastLog.ActualCost, users.lastAmount, 1e-12)
				})
			}
		}
	}
}
