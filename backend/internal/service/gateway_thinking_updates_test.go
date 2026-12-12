//go:build unit

package service

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/Wei-Shaw/sub2api/internal/config"
	"github.com/Wei-Shaw/sub2api/internal/pkg/claude"
	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/require"
	"github.com/tidwall/gjson"
)

func TestThinkingUpdatesPreservesSignedHistoryAndExplicitControls(t *testing.T) {
	body := []byte(`{"model":"claude-opus-5-5","thinking":{"type":"adaptive","display":"updates"},"context_management":{"edits":[{"type":"clear_thinking_20251015","keep":"all"}]},"messages":[{"role":"assistant","content":[{"type":"thinking","thinking":"","signature":""}]},{"role":"user","content":"Summarize the document. Do not ask me what to do."}]}`)
	require.Equal(t, body, FilterThinkingBlocks(body, "claude-opus-5-5"))
	require.Equal(t, body, FilterThinkingBlocksForRetry(body, "claude-opus-5-5"))
	for _, beta := range []string{"", claude.BetaContextManagement} {
		out, changed := sanitizeAnthropicBodyForBetaTokens(body, beta)
		require.False(t, changed)
		require.Equal(t, body, out, "a missing capability beta must not silently remove explicit controls")
	}
	legacy := bytes.Replace(body, []byte(`"display":"updates"`), []byte(`"display":"omitted"`), 1)
	require.NotEqual(t, legacy, FilterThinkingBlocksForRetry(legacy, "claude-opus-5-5"), "legacy repair behavior is unchanged for requests without updates")
}

func TestThinkingUpdatesDoesNotSilentlyAdaptUnsupportedEnabledMode(t *testing.T) {
	body := []byte(`{"model":"claude-opus-5-5","thinking":{"type":"enabled","display":"updates","budget_tokens":8000},"messages":[{"role":"user","content":"Preserve this instruction"}]}`)
	parsed, err := ParseGatewayRequest(NewRequestBodyRef(body), "anthropic")
	require.NoError(t, err)
	account := &Account{Platform: PlatformAnthropic, Type: AccountTypeAPIKey, Credentials: map[string]any{"base_url": "https://relay.example.invalid"}}
	_, err = prepareClaudeMessagesRequest(account, parsed, "claude-opus-5-5")
	require.ErrorContains(t, err, "requires adaptive thinking")
	require.Equal(t, body, parsed.Body.Bytes())

	legacyBody := bytes.Replace(body, []byte(`"display":"updates",`), nil, 1)
	legacy, err := ParseGatewayRequest(NewRequestBodyRef(legacyBody), "anthropic")
	require.NoError(t, err)
	adapted, err := prepareClaudeMessagesRequest(account, legacy, "claude-opus-5-5")
	require.NoError(t, err)
	require.Equal(t, "adaptive", gjson.GetBytes(adapted.Body.Bytes(), "thinking.type").String())
	require.Equal(t, legacyBody, legacy.Body.Bytes(), "legacy adaptation stays attempt-local")
}

func TestThinkingUpdatesBetaIsPreservedOnlyWhenExplicit(t *testing.T) {
	svc := &GatewayService{cfg: &config.Config{}}
	for _, kind := range []string{"apikey", "oauth"} {
		for _, mimic := range []bool{false, true} {
			headers := http.Header{}
			headers.Set("anthropic-beta", claude.BetaContextManagement+","+claude.BetaThinkingDisplayUpdates+",unknown-experiment")
			beta, set := svc.computeFinalAnthropicBeta(kind, mimic, "claude-opus-5-5", headers, nil, nil)
			require.True(t, set)
			require.True(t, containsBetaToken(beta, claude.BetaThinkingDisplayUpdates))
			require.True(t, containsBetaToken(beta, claude.BetaContextManagement))
			if kind == "oauth" && mimic {
				require.False(t, containsBetaToken(beta, "unknown-experiment"))
			}
		}
	}
	beta, _ := svc.computeFinalAnthropicBeta("oauth", true, "claude-opus-5-5", http.Header{}, nil, nil)
	require.False(t, containsBetaToken(beta, claude.BetaThinkingDisplayUpdates), "do not enable an unrequested beta")
	headers := http.Header{"Anthropic-Beta": []string{claude.BetaThinkingDisplayUpdates}}
	beta, _ = svc.computeFinalAnthropicBeta("oauth", true, "claude-opus-5-5", headers, nil, map[string]struct{}{claude.BetaThinkingDisplayUpdates: {}})
	require.False(t, containsBetaToken(beta, claude.BetaThinkingDisplayUpdates), "explicit operator header policy still applies")
}

// Ten sequential synthetic request builds test wire integrity, not upstream
// model quality or the customer's ten-run CLI acceptance. No HTTP call occurs.
func TestThinkingUpdatesLargeDocumentWireIntegrityTenBuilds(t *testing.T) {
	gin.SetMode(gin.TestMode)
	document := strings.Repeat("# Synthetic section\nThis document describes deterministic widgets.\n", 1000)
	require.Greater(t, len(document), 50*1024)
	instruction := "Summarize this document directly. Do not ask what task to perform."
	body, err := json.Marshal(map[string]any{
		"model": "claude-opus-5-5", "max_tokens": 4096, "stream": true,
		"thinking":           map[string]any{"type": "adaptive", "display": "updates"},
		"context_management": map[string]any{"edits": []any{map[string]any{"type": "clear_thinking_20251015", "keep": "all"}}},
		"messages": []any{
			map[string]any{"role": "user", "content": instruction},
			map[string]any{"role": "assistant", "content": []any{
				map[string]any{"type": "thinking", "thinking": "", "signature": "opaque-synthetic-signature"},
				map[string]any{"type": "tool_use", "id": "read-fixture", "name": "Read", "input": map[string]any{"file_path": "fixture.md"}},
			}},
			map[string]any{"role": "user", "content": []any{
				map[string]any{"type": "tool_result", "tool_use_id": "read-fixture", "content": document},
				map[string]any{"type": "text", "text": instruction},
			}},
		},
	})
	require.NoError(t, err)
	account := &Account{ID: 999001, Platform: PlatformAnthropic, Type: AccountTypeAPIKey,
		Credentials: map[string]any{"api_key": "synthetic-key", "base_url": "https://api.anthropic.com"}}
	svc := &GatewayService{cfg: &config.Config{}}
	for i := 0; i < 10; i++ {
		c, _ := gin.CreateTestContext(httptest.NewRecorder())
		c.Request = httptest.NewRequest(http.MethodPost, "/v1/messages", nil)
		c.Request.Header.Set("anthropic-beta", claude.BetaThinkingDisplayUpdates+","+claude.BetaContextManagement)
		filtered := FilterThinkingBlocks(body, "claude-opus-5-5")
		req, wire, err := svc.buildUpstreamRequest(context.Background(), c, account, filtered, "synthetic-key", "apikey", "claude-opus-5-5", true, false)
		require.NoError(t, err)
		sent, err := io.ReadAll(req.Body)
		require.NoError(t, err)
		require.Equal(t, wire, sent)
		for _, path := range []string{"thinking", "context_management", "messages"} {
			require.JSONEq(t, gjson.GetBytes(body, path).Raw, gjson.GetBytes(sent, path).Raw)
		}
		require.Equal(t, document, gjson.GetBytes(sent, "messages.2.content.0.content").String())
		require.Equal(t, instruction, gjson.GetBytes(sent, "messages.2.content.1.text").String())
		require.True(t, containsBetaToken(getHeaderRaw(req.Header, "anthropic-beta"), claude.BetaThinkingDisplayUpdates))
		require.True(t, containsBetaToken(getHeaderRaw(req.Header, "anthropic-beta"), claude.BetaContextManagement))
	}
}
