package service

import (
	"context"
	"encoding/json"
	"testing"

	"github.com/stretchr/testify/require"
)

func TestAPIKeyAuthModelPolicyRoundtripAndIsolation(t *testing.T) {
	svc := &APIKeyService{}
	subsiteID := int64(7)
	key := &APIKey{ID: 10, UserID: 20, User: &User{ID: 20, SubsiteID: &subsiteID}, ConcurrencyLimit: 3, AllowedAccountIDs: []int64{123, 456}, ModelMapping: map[string]string{"gpt-6.1-sol": "gpt-5.6-sol"}, ReasoningEffort: "high"}
	snapshot := svc.snapshotFromAPIKey(context.Background(), key)
	key.ModelMapping["gpt-6.1-sol"] = "changed"
	key.AllowedAccountIDs[0] = 999
	require.Equal(t, "gpt-5.6-sol", snapshot.ModelMapping["gpt-6.1-sol"])
	require.Equal(t, []int64{123, 456}, snapshot.AllowedAccountIDs)
	payload, err := json.Marshal(APIKeyAuthCacheEntry{Snapshot: snapshot})
	require.NoError(t, err)
	var cached APIKeyAuthCacheEntry
	require.NoError(t, json.Unmarshal(payload, &cached))
	first, used, err := svc.applyAuthCacheEntry("sk-fixture", &cached)
	require.NoError(t, err)
	require.True(t, used)
	second, used, err := svc.applyAuthCacheEntry("sk-fixture", &cached)
	require.NoError(t, err)
	require.True(t, used)
	first.ModelMapping["gpt-6.1-sol"] = "changed"
	first.AllowedAccountIDs[0] = 888
	require.Equal(t, []int64{123, 456}, second.AllowedAccountIDs)
	require.Equal(t, []int64{123, 456}, cached.Snapshot.AllowedAccountIDs)
	require.Equal(t, 3, second.ConcurrencyLimit)
	require.Equal(t, &subsiteID, second.User.SubsiteID)
	require.Equal(t, "gpt-5.6-sol", second.ModelMapping["gpt-6.1-sol"])
	require.Equal(t, "high", second.ReasoningEffort)
	require.Equal(t, "gpt-5.6-sol", cached.Snapshot.ModelMapping["gpt-6.1-sol"])

	_, used, err = svc.applyAuthCacheEntry("sk-fixture", &APIKeyAuthCacheEntry{Snapshot: &APIKeyAuthSnapshot{Version: 31}})
	require.NoError(t, err)
	require.False(t, used, "snapshots predating key policy must be fetched again")
	_, used, err = svc.applyAuthCacheEntry("sk-fixture", &APIKeyAuthCacheEntry{Snapshot: &APIKeyAuthSnapshot{Version: 39}})
	require.NoError(t, err)
	require.False(t, used, "the fork's old v39 snapshot has no account allowlist")
	_, used, err = svc.applyAuthCacheEntry("sk-fixture", &APIKeyAuthCacheEntry{Snapshot: &APIKeyAuthSnapshot{Version: 40}})
	require.NoError(t, err)
	require.False(t, used, "the fork's old v40 snapshot has no 8K group image pricing")
	_, used, err = svc.applyAuthCacheEntry("sk-fixture", &APIKeyAuthCacheEntry{Snapshot: &APIKeyAuthSnapshot{Version: 41}})
	require.NoError(t, err)
	require.False(t, used, "the fork's old v41 snapshot has no group API formats")
}
