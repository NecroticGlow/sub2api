package service

import "strings"

// isDeepSeekV4Model recognizes the native and ClinePass slugs that represent
// DeepSeek V4 Flash/Pro. Legacy chat/reasoner aliases are retained for billing
// compatibility and map to V4 Flash in the fallback pricing table.
func isDeepSeekV4Model(model string) bool {
	m := strings.ToLower(strings.TrimSpace(model))
	return strings.Contains(m, "deepseek-v4.1-flash") ||
		strings.Contains(m, "deepseek-flash") ||
		strings.Contains(m, "deepseek-v4-flash") ||
		strings.Contains(m, "deepseek-v4-pro") ||
		strings.Contains(m, "deepseek-chat") ||
		strings.Contains(m, "deepseek-reasoner")
}
