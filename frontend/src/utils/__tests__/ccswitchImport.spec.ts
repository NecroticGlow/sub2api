import { describe, expect, it } from 'vitest'
import {
  CC_SWITCH_PROVIDER_API_BASE_URL,
  CC_SWITCH_USAGE_SCRIPT,
  GROK_CC_SWITCH_MODEL,
  OPENAI_CC_SWITCH_CODEX_MODEL,
  buildCcSwitchImportDeeplink,
  ccSwitchModelsUrls,
  parseCcSwitchModelIds,
  ccSwitchMinimumVersion,
  buildCodeBuddyConfig
} from '@/utils/ccswitchImport'
import type { GroupPlatform } from '@/types'

function paramsFromDeeplink(deeplink: string): URLSearchParams {
  const query = deeplink.split('?')[1] || ''
  return new URLSearchParams(query)
}

describe('ccswitchImport utils', () => {
  it.each([
    ['claude-desktop', 'anthropic', 'claude-opus-4-8', '4.0.26'],
    ['dsh', 'deepseek', 'deepseek-chat', '4.0.26'],
    ['agy', 'openai', 'gpt-6-astra', '4.0.49'],
    ['agy', 'deepseek', 'deepseek-chat', '4.0.50'],
    ['agy', 'gemini', 'gemini-4-neon', undefined],
    ['codex', 'openai', 'gpt-6-astra', undefined]
  ] as const)('states the released compatibility requirement for %s / %s / %s', (app, platform, model, expected) => {
    expect(ccSwitchMinimumVersion({ app, platform, model })).toBe(expected)
  })

  it('requires the version that introduced the optional Desktop Fable mapping', () => {
    expect(ccSwitchMinimumVersion({ app: 'claude-desktop', fableModel: 'claude-fable-4-8' })).toBe('4.0.52')
  })

  it('deduplicates model endpoints and falls back to the fixed import gateway', () => {
    expect(ccSwitchModelsUrls('https://wanwuplus.com/v1/', 'https://current-site.example.com')).toEqual([
      'https://current-site.example.com/v1/models', 'https://wanwuplus.com/v1/models'
    ])
    expect(ccSwitchModelsUrls('not-a-url', 'https://current-site.example.com')).toHaveLength(2)
  })

  it('uses the Antigravity discovery route without duplicating path segments', () => {
    expect(ccSwitchModelsUrls('https://gateway.example.com/antigravity/v1/', 'https://current-site.example.com', 'antigravity')).toEqual([
      'https://current-site.example.com/antigravity/v1/models',
      'https://gateway.example.com/antigravity/v1/models',
      'https://wanwuplus.com/antigravity/v1/models'
    ])
  })

  it('parses OpenAI lists defensively and preserves namespaced model IDs', () => {
    expect(parseCcSwitchModelIds({ data: [null, {}, { id: ' gpt-6.1-sol ' }, { id: 'gpt-6.1-sol' }, { id: 'vendor/model' }, { id: '' }] })).toEqual(['gpt-6.1-sol', 'vendor/model'])
  })

  it('accepts Codex catalogues and Gemini model names', () => {
    expect(parseCcSwitchModelIds({ models: [{ slug: 'gpt-6-astra' }, { name: 'models/gemini-3-pro' }] })).toEqual(['gpt-6-astra', 'gemini-3-pro'])
    expect(parseCcSwitchModelIds({ models: ['gpt-6-astra', 'gpt-6-astra'] })).toEqual(['gpt-6-astra'])
  })

  it.each([null, {}, { data: {} }, { models: null }])('does not invent models for an invalid response: %j', payload => {
    expect(parseCcSwitchModelIds(payload)).toEqual([])
  })

  it.each(['https://wanwuplus.com', 'https://wanwuplus.com/', 'https://wanwuplus.com/v1', 'https://wanwuplus.com/v1/', 'https://wanwuplus.com/v1/chat/completions'])('uses exactly one /v1 for the balance query from %s', baseUrl => {
    const script = CC_SWITCH_USAGE_SCRIPT.replaceAll('{{baseUrl}}', baseUrl).replaceAll('{{apiKey}}', 'test-key')
    const config = Function(`return ${script}`)()
    expect(config.request.url).toBe('https://wanwuplus.com/v1/usage')
    expect(config.request.headers.Authorization).toBe('Bearer test-key')
  })
  it('defaults OpenAI CC Switch imports to the current Codex model', () => {
    expect(OPENAI_CC_SWITCH_CODEX_MODEL).toBe('gpt-5.6-sol')
  })

  it('defaults Grok Build imports to the current Grok model', () => {
    expect(GROK_CC_SWITCH_MODEL).toBe('grok-4.6')
  })

  it('pins the API endpoint to wanwuplus.com and follows the current site for homepage', () => {
    const params = paramsFromDeeplink(
      buildCcSwitchImportDeeplink({
        homepage: 'https://current-site.example.com/',
        platform: 'openai',
        app: 'codex',
        providerName: 'Sub2API',
        apiKey: 'sk-test',
        usageScript: 'return true'
      })
    )

    expect(CC_SWITCH_PROVIDER_API_BASE_URL).toBe('https://wanwuplus.com')
    expect(params.get('homepage')).toBe('https://current-site.example.com')
    expect(params.get('endpoint')).toBe('https://wanwuplus.com')
  })

  const baseInput = {
    homepage: 'https://current-site.example.com',
    providerName: 'Sub2API',
    apiKey: 'sk-test',
    usageScript: 'return true'
  }

  it.each([
    ['anthropic', 'anthropic', ''],
    ['deepseek', 'openai_chat', ''],
    ['openai', 'openai_responses', ''],
    ['gemini', 'gemini_native', ''],
    ['antigravity', 'gemini_native', '/antigravity']
  ] as const)('imports the separate Desktop app for %s with its real model and upstream protocol', (platform, format, suffix) => {
    const params = paramsFromDeeplink(buildCcSwitchImportDeeplink({
      ...baseInput, app: 'claude-desktop', platform, model: 'selected-model'
    }))
    expect(params.get('app')).toBe('claude-desktop')
    expect(params.get('apiFormat')).toBe(format)
    expect(params.get('model')).toBe('selected-model')
    expect(params.get('endpoint')).toBe(CC_SWITCH_PROVIDER_API_BASE_URL + suffix)
    expect(params.get('homepage')).toBe(baseInput.homepage)
    expect(params.get('apiKey')).toBe(baseInput.apiKey)
    expect(params.has('config')).toBe(false)
  })

  it('exports the four Desktop role overrides without inventing aliases for the upstream model', () => {
    const params = paramsFromDeeplink(buildCcSwitchImportDeeplink({
      ...baseInput, app: 'claude-desktop', platform: 'deepseek', model: 'deepseek-chat',
      sonnetModel: ' deepseek-flash ', opusModel: 'deepseek-pro', haikuModel: 'deepseek-fast', fableModel: 'deepseek-main'
    }))
    expect(params.get('model')).toBe('deepseek-chat')
    expect(params.get('sonnetModel')).toBe('deepseek-flash')
    expect(params.get('opusModel')).toBe('deepseek-pro')
    expect(params.get('haikuModel')).toBe('deepseek-fast')
    expect(params.get('fableModel')).toBe('deepseek-main')
  })

  it('allows native Anthropic Desktop discovery and rejects a missing model for routed formats', () => {
    expect(() => buildCcSwitchImportDeeplink({ ...baseInput, app: 'claude-desktop', platform: 'anthropic' })).not.toThrow()
    expect(() => buildCcSwitchImportDeeplink({ ...baseInput, app: 'claude-desktop', platform: 'openai' })).toThrow('model is required')
  })

  it('imports WorkBuddy using its full Chat Completions endpoint even for an OpenAI group', () => {
    const params = paramsFromDeeplink(buildCcSwitchImportDeeplink({
      ...baseInput, app: 'workbuddy', platform: 'openai', model: 'gpt-6-astra'
    }))
    expect(params.get('app')).toBe('workbuddy')
    expect(params.get('apiFormat')).toBe('openai_chat')
    expect(params.get('model')).toBe('gpt-6-astra')
    expect(params.get('endpoint')).toBe('https://wanwuplus.com/v1/chat/completions')
    expect(params.get('homepage')).toBe(baseInput.homepage)
    expect(params.get('apiKey')).toBe(baseInput.apiKey)
  })

  it.each([
    ['deepseek', 'openai_chat', '/v1'],
    ['openai', 'openai_responses', '/v1'],
    ['anthropic', 'anthropic', '']
  ] as const)('imports ZCode for %s with a supported format', (platform, format, suffix) => {
    const params = paramsFromDeeplink(buildCcSwitchImportDeeplink({
      ...baseInput, app: 'zcode', platform, model: 'selected-model'
    }))
    expect(params.get('app')).toBe('zcode')
    expect(params.get('apiFormat')).toBe(format)
    expect(params.get('endpoint')).toBe(CC_SWITCH_PROVIDER_API_BASE_URL + suffix)
    expect(params.get('model')).toBe('selected-model')
  })

  it('exports valid native CodeBuddy JSON without a failing provider deep link or guessed limits', () => {
    const input = { ...baseInput, platform: 'deepseek' as const, model: 'vendor/model', apiKey: 'sk-"\\中文-key', providerName: '万物 "测试"' }
    const config = JSON.parse(buildCodeBuddyConfig(input))
    expect(config).toEqual({ models: [{
      id: 'vendor/model', name: 'vendor/model', vendor: input.providerName,
      url: 'https://wanwuplus.com/v1/chat/completions', apiKey: input.apiKey, supportsToolCall: true
    }] })
    expect(config.availableModels).toBeUndefined()
    expect(() => buildCcSwitchImportDeeplink({ ...input, app: 'codebuddy' })).toThrow('manual models.json')
    expect(() => buildCodeBuddyConfig({ ...input, model: ' ' })).toThrow('model is required')
  })

  it.each([
    ['deepseek', 'openai_chat', '/v1'],
    ['openai', 'openai_responses', '/v1'],
    ['anthropic', 'anthropic', '']
  ] as const)('imports DeepSeek Harness for %s with a supported native protocol', (platform, format, suffix) => {
    const params = paramsFromDeeplink(buildCcSwitchImportDeeplink({
      ...baseInput, platform, app: 'dsh', model: 'selected-model'
    }))
    expect(params.get('app')).toBe('dsh')
    expect(params.get('apiFormat')).toBe(format)
    expect(params.get('endpoint')).toBe(CC_SWITCH_PROVIDER_API_BASE_URL + suffix)
    expect(params.get('model')).toBe('selected-model')
    expect(params.get('homepage')).toBe(baseInput.homepage)
    expect(params.get('apiKey')).toBe(baseInput.apiKey)
  })

  it('imports DeepSeek into the Antigravity client using Chat Completions and explicit budgets', () => {
    const params = paramsFromDeeplink(buildCcSwitchImportDeeplink({
      ...baseInput, platform: 'deepseek', app: 'agy', model: 'deepseek-chat',
      contextWindow: 131072, maxOutputTokens: 8192
    }))
    expect(params.get('app')).toBe('agy')
    expect(params.get('apiFormat')).toBe('openai_chat')
    expect(params.get('endpoint')).toBe(CC_SWITCH_PROVIDER_API_BASE_URL + '/agy')
    expect(params.get('homepage')).toBe(baseInput.homepage)
    expect(JSON.parse(atob(params.get('config')!))).toEqual({ gateway: {
      models: ['deepseek-chat'], defaultModel: 'deepseek-chat',
      modelOptions: { 'deepseek-chat': { maxTokens: 131072, maxOutputTokens: 8192 } }
    } })
  })

  it.each(['gemini', 'antigravity'] as const)('preserves the %s native route for the Antigravity client', platform => {
    const params = paramsFromDeeplink(buildCcSwitchImportDeeplink({
      ...baseInput, platform, app: 'agy', model: 'gemini-4-neon'
    }))
    expect(params.get('apiFormat')).toBe('gemini_native')
    expect(params.get('endpoint')).toBe(CC_SWITCH_PROVIDER_API_BASE_URL + '/agy' + (platform === 'antigravity' ? '/antigravity' : ''))
    expect(params.has('config')).toBe(false)
  })

  it.each([
    ['agy', 'openai', 'gpt-6-astra', '/agy'],
    ['agy', 'antigravity', 'claude-opus-4-8', '/agy/antigravity'],
    ['agy', 'antigravity', 'gemini-4-neon', '/agy/antigravity'],
    ['claude-desktop', 'gemini', 'models/gemini-4-neon', ''],
    ['codex', 'openai', 'google/gemini-4-neon', ''],
    ['opencode', 'openai', 'Gemini-4-neon', '/v1'],
    ['workbuddy', 'openai', 'gemini-4-neon', '/v1/chat/completions'],
    ['zcode', 'openai', 'gemini-4-neon', '/v1'],
    ['dsh', 'deepseek', 'gemini-4-neon', '/v1'],
    ['claude', 'antigravity', 'claude-opus-4-8', '/antigravity'],
    ['opencode', 'openai', 'not-gemini-4-neon', '/v1']
  ] as const)('routes %s / %s / %s through the correct public entry', (app, platform, model, suffix) => {
    const params = paramsFromDeeplink(buildCcSwitchImportDeeplink({ ...baseInput, app, platform, model }))
    expect(params.get('endpoint')).toBe(CC_SWITCH_PROVIDER_API_BASE_URL + suffix)
    expect(params.get('homepage')).toBe(baseInput.homepage)
    expect(params.get('apiKey')).toBe(baseInput.apiKey)
    if (app === 'codex') {
      const embedded = JSON.parse(atob(params.get('config')!))
      expect(embedded.config).toContain(`base_url = "${CC_SWITCH_PROVIDER_API_BASE_URL + suffix}"`)
    }
  })

  it('does not redirect CodeBuddy merely because its model is Gemini', () => {
    const config = JSON.parse(buildCodeBuddyConfig({ ...baseInput, platform: 'openai', model: 'gemini-4-neon' }))
    expect(config.models[0].url).toBe('https://wanwuplus.com/v1/chat/completions')
  })

  it.each(['dsh', 'agy', 'workbuddy', 'zcode'] as const)('rejects an incomplete %s import instead of using a different model', app => {
    expect(() => buildCcSwitchImportDeeplink({ ...baseInput, app, model: ' ' })).toThrow('model is required')
  })

  it.each([
    [undefined, undefined], [8192, 8192], [NaN, 1], [131072, 0], [131072.5, 8192]
  ])('rejects missing or inconsistent Antigravity limits (%s, %s)', (contextWindow, maxOutputTokens) => {
    expect(() => buildCcSwitchImportDeeplink({
      ...baseInput, app: 'agy', model: 'deepseek-chat', contextWindow, maxOutputTokens
    })).toThrow('token limits')
  })

  it('adds the Codex model parameter for OpenAI imports', () => {
    const params = paramsFromDeeplink(
      buildCcSwitchImportDeeplink({
        ...baseInput,
        platform: 'openai',
        app: 'codex',
        model: OPENAI_CC_SWITCH_CODEX_MODEL
      })
    )

    expect(params.get('resource')).toBe('provider')
    expect(params.get('app')).toBe('codex')
    expect(params.get('homepage')).toBe(baseInput.homepage)
    expect(params.get('endpoint')).toBe(CC_SWITCH_PROVIDER_API_BASE_URL)
    expect(params.get('model')).toBe(OPENAI_CC_SWITCH_CODEX_MODEL)
    const embedded = JSON.parse(atob(params.get('config')!)) as {
      auth: { OPENAI_API_KEY: string }
      config: string
    }
    expect(params.get('configFormat')).toBe('json')
    expect(embedded.auth.OPENAI_API_KEY).toBe(baseInput.apiKey)
    expect(embedded.config).toContain(`model = "${OPENAI_CC_SWITCH_CODEX_MODEL}"`)
    expect(embedded.config).toContain(`review_model = "${OPENAI_CC_SWITCH_CODEX_MODEL}"`)
    expect(embedded.config).not.toMatch(/^(disable_response_storage|network_access|windows_wsl_setup_acknowledged) =/m)
    expect(embedded.config.split('\n[')[0]).toContain('service_tier = "fast"')
    expect(embedded.config.match(/^service_tier = /gm)).toHaveLength(1)
    expect(embedded.config).toContain(`base_url = "${CC_SWITCH_PROVIDER_API_BASE_URL}"`)
    expect(embedded.config).toContain('model_catalog_url = "https://wanwuplus.com/v1/models"')
    expect(embedded.config).toMatch(/^requires_openai_auth = false$/m)
    expect(embedded.config).toContain(`experimental_bearer_token = "${baseInput.apiKey}"`)
    expect(atob(params.get('usageScript') || '')).toBe(baseInput.usageScript)
    expect(embedded.config).not.toContain("supports_websockets")
    expect(embedded.config).not.toContain("[features]")
  })

  it.each(['http', 'websocket'] as const)('preserves %s transport with provider auth and the fixed catalog endpoint', codexTransport => {
    const params = paramsFromDeeplink(buildCcSwitchImportDeeplink({ ...baseInput, app: 'codex', codexTransport }))
    const { config } = JSON.parse(atob(params.get('config')!))
    expect(config).toContain(`supports_websockets = ${codexTransport === 'websocket'}`)
    expect(config).toContain('http_headers = { "x-openai-actor-authorization" = "local-image-extension" }')
    expect(config).toContain('model_catalog_url = "https://wanwuplus.com/v1/models"')
    expect(config).toContain('requires_openai_auth = false')
  })

  it('encodes embedded Codex configuration as UTF-8 and escapes TOML strings', () => {
    const apiKey = 'sk-"test\\key'
    const params = paramsFromDeeplink(buildCcSwitchImportDeeplink({
      ...baseInput,
      apiKey,
      homepage: 'https://example.com/网关',
      platform: 'openai',
      app: 'codex'
    }))
    const bytes = Uint8Array.from(atob(params.get('config') || ''), (char) => char.charCodeAt(0))
    const payload = JSON.parse(new TextDecoder().decode(bytes)) as { config: string }
    expect(payload.config).toContain('base_url = "https://wanwuplus.com"')
    expect(payload.config).toContain(`experimental_bearer_token = ${JSON.stringify(apiKey)}`)
    expect(params.get('apiKey')).toBe(apiKey)
  })

  it('imports Grok Build with one /v1 suffix on the fixed API endpoint', () => {
    const params = paramsFromDeeplink(
      buildCcSwitchImportDeeplink({
        ...baseInput,
        platform: 'grok',
        app: 'grokbuild',
        model: GROK_CC_SWITCH_MODEL
      })
    )

    expect(params.get('app')).toBe('grokbuild')
    expect(params.get('endpoint')).toBe('https://wanwuplus.com/v1')
    expect(params.get('model')).toBe(GROK_CC_SWITCH_MODEL)
    expect(params.has('config')).toBe(false)
  })

  it.each([
    { platform: 'anthropic' as GroupPlatform, app: 'claude' as const },
    { platform: 'gemini' as GroupPlatform, app: 'gemini' as const }
  ])('does not add a model parameter for $platform imports', ({ platform, app }) => {
    const params = paramsFromDeeplink(
      buildCcSwitchImportDeeplink({
        ...baseInput,
        platform,
        app
      })
    )

    expect(params.get('app')).toBe(app)
    expect(params.get('endpoint')).toBe(CC_SWITCH_PROVIDER_API_BASE_URL)
    expect(params.has('model')).toBe(false)
    expect(params.has('config')).toBe(false)
  })

  it('keeps Antigravity imports on the selected client endpoint without a model parameter', () => {
    const params = paramsFromDeeplink(
      buildCcSwitchImportDeeplink({
        ...baseInput,
        platform: 'antigravity',
        app: 'gemini'
      })
    )

    expect(params.get('app')).toBe('gemini')
    expect(params.get('endpoint')).toBe(`${CC_SWITCH_PROVIDER_API_BASE_URL}/antigravity`)
    expect(params.has('model')).toBe(false)
  })

  it('encodes Unicode provider names and TOML string escapes in Codex config', () => {
    const providerName = '中文 "Fast" \\ provider'
    const params = paramsFromDeeplink(buildCcSwitchImportDeeplink({
      ...baseInput, platform: 'openai', app: 'codex', providerName
    }))
    const bytes = Uint8Array.from(atob(params.get('config')!), (character) => character.charCodeAt(0))
    const embedded = JSON.parse(new TextDecoder().decode(bytes)) as { config: string }
    expect(embedded.config).toContain(`name = ${JSON.stringify(providerName)}`)
    expect(embedded.config.split('\n[')[0]).toContain('service_tier = "fast"')
  })

  it('imports OpenCode with /v1 on the fixed API endpoint', () => {
    const params = paramsFromDeeplink(
      buildCcSwitchImportDeeplink({
        ...baseInput,
        platform: 'openai',
        app: 'opencode',
        model: OPENAI_CC_SWITCH_CODEX_MODEL
      })
    )

    expect(params.get('homepage')).toBe(baseInput.homepage)
    expect(params.get('endpoint')).toBe('https://wanwuplus.com/v1')
  })
})
