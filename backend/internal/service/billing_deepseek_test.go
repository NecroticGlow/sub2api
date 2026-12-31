//go:build unit

package service

import (
	"testing"
	"time"

	"github.com/stretchr/testify/require"
)

// DeepSeek 计费必须使用官方定价（https://api-docs.deepseek.com/quick_start/pricing），
// 即使流量经由第三方上游（如 ClinePass 的 cline-pass/deepseek-v4-* slug）转发。
// ClinePass 参考价（V4 Pro $1.74/$3.48）是第三方口径，不得用于计费。
func TestDeepSeekPricingUsesOfficialRates(t *testing.T) {
	svc := newTestBillingService()

	officialV4Pro := struct{ in, out, cache float64 }{4.62e-6, 13.86e-6, 0.154e-6}
	officialV4Flash := struct{ in, out, cache float64 }{1.54e-6, 4.62e-6, 0.049e-6}
	officialV41Flash := struct{ in, out, cache float64 }{1.05e-6, 4.2e-6, 0.021e-6}

	cases := []struct {
		model string
		in    float64
		out   float64
		cache float64
	}{
		{"deepseek-v4-pro", officialV4Pro.in, officialV4Pro.out, officialV4Pro.cache},
		{"deepseek-v4-flash", officialV4Flash.in, officialV4Flash.out, officialV4Flash.cache},
		{"deepseek-v4-flash-vision-exp", officialV41Flash.in, officialV41Flash.out, officialV41Flash.cache},
		// ClinePass 上游 slug：按官方 V4 价计费，而非 ClinePass 参考价。
		{"cline-pass/deepseek-v4-pro", officialV4Pro.in, officialV4Pro.out, officialV4Pro.cache},
		{"cline-pass/deepseek-v4-flash", officialV4Flash.in, officialV4Flash.out, officialV4Flash.cache},
	}

	for _, tc := range cases {
		t.Run(tc.model, func(t *testing.T) {
			pricing, err := svc.getModelPricingAt(tc.model, time.Date(2026, 9, 12, 0, 0, 0, 0, time.UTC))
			require.NoError(t, err)
			require.NotNil(t, pricing)
			require.InEpsilon(t, tc.in, pricing.InputPricePerToken, 1e-12, "input price")
			require.InEpsilon(t, tc.out, pricing.OutputPricePerToken, 1e-12, "output price")
			require.InEpsilon(t, tc.cache, pricing.CacheReadPricePerToken, 1e-12, "cache-hit price")
		})
	}
}

func TestDeepSeekWalletDoesNotConvertSiteRatesTwice(t *testing.T) {
	svc := newTestBillingService()
	ctx := withBillingSettlement(t.Context(), BillingSettlementConfig{Currency: "CNY", USDToCNYRate: 7})
	for model, expected := range map[string]float64{
		"deepseek-v4.1-flash": 1.05,
		"deepseek-v4-flash":   1.54,
		"deepseek-v4-pro":     4.62,
	} {
		p, err := svc.GetModelPricing(model)
		require.NoError(t, err)
		require.Equal(t, "CNY", p.OriginalCurrency())
		require.InEpsilon(t, expected, svc.SettlePrice(ctx, p.InputPricePerToken*1e6, p.OriginalCurrency()), 1e-12, model)
	}
}

func TestDeepSeekPricingOverridesStaleDynamicCatalog(t *testing.T) {
	stale := &PricingService{pricingData: map[string]*LiteLLMModelPricing{
		"deepseek-v4-pro": {
			InputCostPerToken:       4.35e-7,
			OutputCostPerToken:      8.7e-7,
			CacheReadInputTokenCost: 3.625e-9,
		},
	}}
	svc := NewBillingService(nil, stale)

	pricing, err := svc.getModelPricingAt("deepseek-v4-pro", time.Date(2026, 9, 12, 0, 0, 0, 0, time.UTC))
	require.NoError(t, err)
	require.InEpsilon(t, 4.62e-6, pricing.InputPricePerToken, 1e-12)
	require.InEpsilon(t, 13.86e-6, pricing.OutputPricePerToken, 1e-12)
	require.InEpsilon(t, 0.154e-6, pricing.CacheReadPricePerToken, 1e-12)
}

func TestDeepSeekPeakMultiplierUsesBeijingWindows(t *testing.T) {
	utc := time.FixedZone("UTC", 0)
	for _, tc := range []struct {
		name string
		at   time.Time
		want float64
	}{
		{"peak-morning", time.Date(2026, 8, 17, 1, 0, 0, 0, utc), 2},     // 09:00 Beijing
		{"peak-afternoon", time.Date(2026, 8, 17, 6, 0, 0, 0, utc), 2},   // 14:00 Beijing
		{"off-peak", time.Date(2026, 8, 17, 5, 59, 0, 0, utc), 1},        // 13:59 Beijing
		{"saturday-morning", time.Date(2026, 8, 22, 1, 0, 0, 0, utc), 1}, // 09:00 Beijing Saturday
		{"sunday-afternoon", time.Date(2026, 8, 23, 6, 0, 0, 0, utc), 1}, // 14:00 Beijing Sunday
	} {
		t.Run(tc.name, func(t *testing.T) {
			require.Equal(t, tc.want, deepseekPeakMultiplierAt(tc.at))
		})
	}
}

func TestDeepSeekOfficialPricingPreservesPeakMultiplier(t *testing.T) {
	svc := newTestBillingService()

	pricing, err := svc.GetModelPricing("cline-pass/deepseek-v4-flash")
	require.NoError(t, err)
	require.InEpsilon(t, 1.54e-6, pricing.InputPricePerToken, 1e-12, "legacy V4-Flash off-peak input")
	require.InEpsilon(t, 4.62e-6, pricing.OutputPricePerToken, 1e-12, "legacy V4-Flash off-peak output")
	require.InEpsilon(t, 0.049e-6, pricing.CacheReadPricePerToken, 1e-12, "legacy V4-Flash off-peak cache hit")

	utc := time.FixedZone("UTC", 0)
	offPeak := time.Date(2026, 8, 17, 5, 59, 0, 0, utc) // 13:59 Beijing
	peak := time.Date(2026, 8, 17, 6, 0, 0, 0, utc)     // 14:00 Beijing
	require.InEpsilon(t, 1.54e-6, pricing.InputPricePerToken*deepseekPeakMultiplierAt(offPeak), 1e-12)
	require.InEpsilon(t, 3.08e-6, pricing.InputPricePerToken*deepseekPeakMultiplierAt(peak), 1e-12)
}

// Only models with an existing upstream/local price are required to have a
// fallback. Inactive MiMo/Qwen models intentionally have no invented tariff;
// their pricing can come from the upstream pricing service when enabled.
func TestClinePassConfiguredModelsHaveFallbackPricing(t *testing.T) {
	svc := newTestBillingService()

	models := []string{
		"cline-pass/deepseek-v4-pro",
		"cline-pass/deepseek-v4-flash",
		"cline-pass/deepseek-v4-flash-vision-exp",
		"cline-pass/glm-5.2",
		"cline-pass/kimi-k3",
		"cline-pass/kimi-k2.7-code",
		"cline-pass/kimi-k2.6",
		"cline-pass/minimax-m3",
	}

	for _, model := range models {
		t.Run(model, func(t *testing.T) {
			pricing, err := svc.GetModelPricing(model)
			require.NoError(t, err)
			require.NotNil(t, pricing)
			require.Greater(t, pricing.InputPricePerToken, 0.0, "input price must be positive")
			require.Greater(t, pricing.OutputPricePerToken, 0.0, "output price must be positive")
		})
	}
}
