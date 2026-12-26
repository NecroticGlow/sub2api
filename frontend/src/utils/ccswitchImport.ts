import { buildCodexModelCatalogUrl } from '@/api/codex'
import type { GroupPlatform } from '@/types'
import { encodeUtf8Base64, escapeTomlBasicString } from '@/utils/codexQuickConfig'

export const OPENAI_CC_SWITCH_CODEX_MODEL = 'gpt-5.6-sol'
export const GROK_CC_SWITCH_MODEL = 'grok-4.6'
export const ANTHROPIC_CC_SWITCH_MODEL = 'claude-opus-4-8'
export const DEEPSEEK_CC_SWITCH_MODEL = 'deepseek-chat'
export const CC_SWITCH_PROVIDER_API_BASE_URL = 'https://wanwuplus.com'

// CodeBuddy uses a manual models.json export; its provider deep link is not
// supported by CC Switch v4.0.52. Never emit app=codebuddy as a provider link.
export type CcSwitchApp = 'claude' | 'claude-desktop' | 'codex' | 'gemini' | 'grokbuild' | 'opencode' | 'dsh' | 'agy' | 'workbuddy' | 'codebuddy' | 'zcode'

export interface CcSwitchImportDeeplinkInput {
  homepage: string
  platform?: GroupPlatform | null
  app: CcSwitchApp
  providerName: string
  apiKey: string
  usageScript: string
  model?: string
  haikuModel?: string
  sonnetModel?: string
  opusModel?: string
  fableModel?: string
  contextWindow?: number
  maxOutputTokens?: number
  codexTransport?: 'http' | 'websocket'
}

/**
 * Balance query CC Switch runs against the imported provider. CC Switch fills
 * `{{baseUrl}}` with the provider's stored base URL. Strip any trailing
 * `/v1` before building the usage endpoint.
 */
export const CC_SWITCH_USAGE_SCRIPT = `({
    request: {
      url: "{{baseUrl}}".replace(/\\/+$/, "").replace(/\\/chat\\/completions$/, "").replace(/\\/v1$/, "") + "/v1/usage",
      method: "GET",
      headers: { "Authorization": "Bearer {{apiKey}}" }
    },
    extractor: function(response) {
      const remaining = response?.remaining ?? response?.quota?.remaining ?? response?.balance;
      const unit = response?.unit ?? response?.quota?.unit ?? "USD";
      return {
        isValid: response?.is_active ?? response?.isValid ?? true,
        remaining,
        unit
      };
    }
  })`

function withV1Endpoint(baseUrl: string): string {
  const normalizedBaseUrl = baseUrl.replace(/\/+$/, '')
  return normalizedBaseUrl.endsWith('/v1') ? normalizedBaseUrl : `${normalizedBaseUrl}/v1`
}

export function defaultCcSwitchAppForPlatform(platform: GroupPlatform | undefined | null): CcSwitchApp {
  switch (platform || 'anthropic') {
    case 'openai': return 'codex'
    case 'gemini':
    case 'antigravity': return 'agy'
    case 'grok': return 'grokbuild'
    default: return 'claude'
  }
}

export function defaultCcSwitchModelForPlatform(platform: GroupPlatform | undefined | null): string {
  switch (platform || 'anthropic') {
    case 'openai': return OPENAI_CC_SWITCH_CODEX_MODEL
    case 'grok': return GROK_CC_SWITCH_MODEL
    case 'anthropic': return ANTHROPIC_CC_SWITCH_MODEL
    case 'deepseek': return DEEPSEEK_CC_SWITCH_MODEL
    default: return ''
  }
}

export function resolveCcSwitchEndpoint(platform: GroupPlatform | undefined | null, baseUrl: string): string {
  switch (platform || 'anthropic') {
    case 'antigravity': return `${baseUrl.replace(/\/+$/, '')}/antigravity`
    case 'openai': return baseUrl.replace(/\/+$/, '')
    case 'grok': return withV1Endpoint(baseUrl)
    default: return baseUrl
  }
}

function ccSwitchImportApiBase(app: CcSwitchApp): string {
  // The AGY listener is loopback-only. Its public /agy entry removes SSE
  // heartbeats while preserving the platform route and client protocol suffix.
  return CC_SWITCH_PROVIDER_API_BASE_URL + (app === 'agy' ? '/agy' : '')
}

// Antigravity only infers limits for these model families. Other models need
// explicit client budgets; do not guess upstream capabilities from the model ID.
export function requiresAgyModelLimits(model: string): boolean {
  return !/gemini|gpt|claude/i.test(model)
}

export function validCcSwitchModelLimits(context?: number, output?: number): boolean {
  return Number.isSafeInteger(context) && Number.isSafeInteger(output)
    && (output ?? 0) > 0 && (context ?? 0) >= (output ?? 0) * 2
}

/** Minimum versions from the tagged CC Switch release notes, not main alone. */
export function ccSwitchMinimumVersion(input: Pick<CcSwitchImportDeeplinkInput, 'app' | 'platform' | 'model' | 'fableModel'>): string | undefined {
  if (input.app === 'claude-desktop') return input.fableModel?.trim() ? '4.0.52' : '4.0.26'
  if (input.app === 'dsh') return '4.0.26'
  if (input.app !== 'agy') return undefined
  if (input.model?.trim() && requiresAgyModelLimits(input.model)) return '4.0.50'
  if (input.platform !== 'gemini' && input.platform !== 'antigravity') return '4.0.49'
  return undefined
}

export function buildCcSwitchImportDeeplink(input: CcSwitchImportDeeplinkInput): string {
  if (input.app === 'codebuddy') throw new Error('CodeBuddy requires manual models.json configuration')
  const apiFormat = input.app === 'claude-desktop'
    ? input.platform === 'openai' ? 'openai_responses'
      : input.platform === 'gemini' || input.platform === 'antigravity' ? 'gemini_native'
      : !input.platform || input.platform === 'anthropic' ? 'anthropic' : 'openai_chat'
    : input.app === 'dsh' || input.app === 'zcode'
    ? input.platform === 'anthropic' ? 'anthropic' : input.platform === 'openai' ? 'openai_responses' : 'openai_chat'
    : input.app === 'agy'
      ? input.platform === 'gemini' || input.platform === 'antigravity' ? 'gemini_native' : 'openai_chat'
      : input.app === 'workbuddy' ? 'openai_chat' : undefined
  const apiBase = ccSwitchImportApiBase(input.app)
  let endpoint = resolveCcSwitchEndpoint(input.platform, apiBase)
  if (input.app === 'opencode') endpoint = withV1Endpoint(apiBase)
  else if (input.app === 'workbuddy') endpoint = `${withV1Endpoint(endpoint)}/chat/completions`
  else if ((input.app === 'dsh' || input.app === 'zcode') && apiFormat !== 'anthropic') endpoint = withV1Endpoint(endpoint)
  const homepage = input.homepage.trim().replace(/\/+$/, '')
  const entries: [string, string][] = [
    ['resource', 'provider'], ['app', input.app], ['name', input.providerName],
    ['homepage', homepage], ['endpoint', endpoint], ['apiKey', input.apiKey],
    ['configFormat', 'json'], ['usageEnabled', 'true'],
    ['usageScript', btoa(input.usageScript)], ['usageAutoInterval', '30']
  ]
  const model = input.model?.trim()
  if ((['dsh', 'agy', 'workbuddy', 'zcode'].includes(input.app)
    || (input.app === 'claude-desktop' && apiFormat !== 'anthropic')) && !model) {
    throw new Error('A model is required for this CC Switch client')
  }
  if (apiFormat) entries.push(['apiFormat', apiFormat])
  if (model) entries.splice(2, 0, ['model', model])
  if (input.app === 'agy' && model && requiresAgyModelLimits(model)) {
    if (!validCcSwitchModelLimits(input.contextWindow, input.maxOutputTokens)) {
      throw new Error('Antigravity needs positive token limits with context at least twice the output limit')
    }
    entries.push(['config', encodeUtf8Base64(JSON.stringify({ gateway: {
      models: [model], defaultModel: model,
      modelOptions: { [model]: { maxTokens: input.contextWindow, maxOutputTokens: input.maxOutputTokens } }
    } }))])
  }
  if (input.app === 'claude' || input.app === 'claude-desktop') {
    for (const [key, value] of [['haikuModel', input.haikuModel], ['sonnetModel', input.sonnetModel], ['opusModel', input.opusModel]] as const) {
      const trimmed = value?.trim()
      if (trimmed) entries.push([key, trimmed])
    }
    if (input.app === 'claude-desktop' && input.fableModel?.trim()) entries.push(['fableModel', input.fableModel.trim()])
  }

  if (input.app === 'codex') {
    // Embed TOML rather than a query parameter: service_tier is a root setting.
    // CC Switch v4.0.25 still drops this field from imported TOML; its
    // deeplink/codex_link.rs whitelist uses ROW_TOP_FIELDS + CODEX_EXCLUSIVE_TOP.
    const model = input.model?.trim()
    const toml = `model_provider = "sub2api"
model = ${JSON.stringify(model || defaultCcSwitchModelForPlatform(input.platform) || OPENAI_CC_SWITCH_CODEX_MODEL)}
review_model = ${JSON.stringify(model || defaultCcSwitchModelForPlatform(input.platform) || OPENAI_CC_SWITCH_CODEX_MODEL)}
model_reasoning_effort = "high"
service_tier = "fast"

[model_providers.sub2api]
name = ${JSON.stringify(input.providerName)}
base_url = ${JSON.stringify(endpoint)}
model_catalog_url = ${JSON.stringify(buildCodexModelCatalogUrl(endpoint))}
wire_api = "responses"
${input.codexTransport ? `supports_websockets = ${input.codexTransport === 'websocket'}\n` : ''}http_headers = { "x-openai-actor-authorization" = "local-image-extension" }
requires_openai_auth = false
experimental_bearer_token = "${escapeTomlBasicString(input.apiKey)}"
`
    entries.push(['config', encodeUtf8Base64(JSON.stringify({
      auth: { OPENAI_API_KEY: input.apiKey },
      config: toml
    }))])
  }

  return `ccswitch://v1/import?${new URLSearchParams(entries).toString()}`
}

/** Native CodeBuddy models.json, verified against CC Switch v4.0.52 and the
 * CodeBuddy CLI models guide. Limits and image support are not guessed. */
export function buildCodeBuddyConfig(input: Pick<CcSwitchImportDeeplinkInput, 'platform' | 'model' | 'providerName' | 'apiKey'>): string {
  const model = input.model?.trim()
  if (!model) throw new Error('A model is required for CodeBuddy')
  return JSON.stringify({ models: [{
    id: model, name: model, vendor: input.providerName,
    url: `${withV1Endpoint(resolveCcSwitchEndpoint(input.platform, CC_SWITCH_PROVIDER_API_BASE_URL))}/chat/completions`,
    apiKey: input.apiKey, supportsToolCall: true
  }] }, null, 2)
}

export function ccSwitchModelsUrls(baseUrl: string, currentOrigin: string, platform?: GroupPlatform | null): string[] {
  const urls = new Set<string>()
  for (const candidate of [currentOrigin, baseUrl, CC_SWITCH_PROVIDER_API_BASE_URL]) {
    try {
      const url = new URL(candidate.trim())
      if (url.protocol !== 'https:' && url.protocol !== 'http:') continue
      url.search = ''
      url.hash = ''
      let endpoint = url.toString().replace(/\/+$/, '')
      if (platform === 'antigravity') {
        endpoint = endpoint.replace(/\/v1$/, '')
        if (!endpoint.endsWith('/antigravity')) endpoint += '/antigravity'
      }
      urls.add(withV1Endpoint(endpoint) + '/models')
    } catch { /* Ignore malformed settings and continue with a usable endpoint. */ }
  }
  return [...urls]
}

/** Accept both the OpenAI list and the Codex model catalogue without inventing IDs. */
export function parseCcSwitchModelIds(payload: unknown): string[] {
  if (!payload || typeof payload !== 'object') return []
  const body = payload as { data?: unknown; models?: unknown }
  const items = Array.isArray(body.data) ? body.data : body.models
  if (!Array.isArray(items)) return []
  const models = new Set<string>()
  for (const item of items) {
    let id: unknown
    if (typeof item === 'string') {
      id = item
    } else if (item && typeof item === 'object') {
      const model = item as { id?: unknown; slug?: unknown; name?: unknown }
      id = model.id ?? model.slug ?? model.name
      if (id === model.name && typeof id === 'string') id = id.replace(/^models\//, '')
    }
    if (typeof id === 'string' && id.trim()) models.add(id.trim())
  }
  return [...models]
}
