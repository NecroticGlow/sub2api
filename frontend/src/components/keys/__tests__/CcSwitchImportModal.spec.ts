import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import CcSwitchImportModal from '../CcSwitchImportModal.vue'
import type { ApiKey } from '@/types'
import type { CcSwitchApp } from '@/utils/ccswitchImport'

const copyMock = vi.hoisted(() => vi.fn())
vi.mock('@/composables/useClipboard', () => ({ useClipboard: () => ({ copyToClipboard: copyMock }) }))

vi.mock('vue-i18n', () => ({ useI18n: () => ({ t: (key: string, params?: { detail?: string; version?: string }) => `${key}${params?.detail ? `: ${params.detail}` : params?.version ? `: ${params.version}` : ''}` }) }))
vi.mock('@/stores', () => ({ useAppStore: () => ({ showError: vi.fn() }) }))
vi.mock('@/api/keys', () => ({ keysAPI: { getModels: async (id: number, options: unknown) => {
  const result = await fetchMock(id, options)
  if (!result.ok) throw { status: result.status }
  return result.json()
} } }))

const wrappers: VueWrapper[] = []
let fetchMock: ReturnType<typeof vi.fn>
const key = (id = 1, platform = 'openai') => ({ id, key: `synthetic-key-${id}`, group: { id, platform } }) as ApiKey
const response = (payload: unknown, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => payload })

function createWrapper(show = true, apiKey = key(), initialApp?: CcSwitchApp) {
  const wrapper = mount(CcSwitchImportModal, {
    props: { show, apiKey, publicSettings: null, initialApp },
    global: {
      stubs: {
        BaseDialog: { template: '<div><slot /><slot name="footer" /></div>' },
        Select: { name: 'Select', props: ['modelValue', 'options', 'loading'], template: '<div class="model-select" />' }
      }
    }
  })
  wrappers.push(wrapper)
  return wrapper
}

function mainSelect(wrapper: VueWrapper) { return wrapper.findAllComponents({ name: 'Select' })[0] }

beforeEach(() => {
  copyMock.mockReset().mockResolvedValue(true)
  fetchMock = vi.fn()
  vi.stubGlobal('fetch', vi.fn(() => { throw new Error('Must not send keys through a cross-origin redirect') }))
})

afterEach(() => {
  wrappers.splice(0).forEach(wrapper => wrapper.unmount())
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('CC Switch import model discovery', () => {
  it.each(['gemini', 'antigravity'] as const)('defaults %s groups to the Antigravity client and its AGY entry', async platform => {
    fetchMock.mockResolvedValue(response({ data: [{ id: 'gemini-4-neon' }] }))
    const open = vi.spyOn(window, 'open').mockImplementation(() => null)
    const wrapper = createWrapper(true, key(1, platform))
    await flushPromises()
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(fetchMock.mock.calls[0][0]).toBe(1)
    expect(open).not.toHaveBeenCalled()
    await wrapper.findAll('button').find(item => item.text() === 'keys.ccsImport.open')!.trigger('click')
    const params = new URL(String(open.mock.calls[0][0])).searchParams
    expect(params.get('app')).toBe('agy')
    expect(params.get('endpoint')).toBe('https://wanwuplus.com/agy' + (platform === 'antigravity' ? '/antigravity' : ''))
    expect(params.get('model')).toBe('gemini-4-neon')
    expect(params.get('apiKey')).toBe('synthetic-key-1')
  })

  it('exports the Desktop app, chosen protocol and role mappings from its own hub entry', async () => {
    fetchMock.mockResolvedValue(response({ data: [{ id: 'deepseek-chat' }] }))
    const open = vi.spyOn(window, 'open').mockImplementation(() => null)
    const wrapper = createWrapper(true, key(1, 'deepseek'), 'claude-desktop')
    await flushPromises()
    expect(wrapper.get('[data-testid="ccs-desktop-hint"]').text()).toContain('keys.ccsImport.claudeDesktopHint')
    expect(wrapper.get('[data-testid="ccs-version-hint"]').text()).toContain('4.0.26')
    const fields = wrapper.findAllComponents({ name: 'Select' })
    expect(fields).toHaveLength(5)
    for (const [index, value] of ['haiku-upstream', 'sonnet-upstream', 'opus-upstream', 'fable-upstream'].entries()) {
      fields[index + 1].vm.$emit('update:modelValue', value)
    }
    await flushPromises()
    expect(wrapper.get('[data-testid="ccs-version-hint"]').text()).toContain('4.0.52')
    await wrapper.findAll('button').find(item => item.text() === 'keys.ccsImport.open')!.trigger('click')
    const params = new URL(String(open.mock.calls[0][0])).searchParams
    expect(params.get('app')).toBe('claude-desktop')
    expect(params.get('apiFormat')).toBe('openai_chat')
    expect(params.get('model')).toBe('deepseek-chat')
    expect(params.get('sonnetModel')).toBe('sonnet-upstream')
    expect(params.get('opusModel')).toBe('opus-upstream')
    expect(params.get('haikuModel')).toBe('haiku-upstream')
    expect(params.get('fableModel')).toBe('fable-upstream')
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(copyMock).not.toHaveBeenCalled()
  })

  it.each(['workbuddy', 'zcode'] as const)('launches the registered %s deep link only on request', async app => {
    fetchMock.mockResolvedValue(response({ data: [{ id: 'deepseek-chat' }] }))
    const open = vi.spyOn(window, 'open').mockImplementation(() => null)
    const wrapper = createWrapper(true, key(1, 'deepseek'), app)
    await flushPromises()
    expect(open).not.toHaveBeenCalled()
    await wrapper.findAll('button').find(item => item.text() === 'keys.ccsImport.open')!.trigger('click')
    const params = new URL(String(open.mock.calls[0][0])).searchParams
    expect(params.get('app')).toBe(app)
    expect(params.get('model')).toBe('deepseek-chat')
    expect(copyMock).not.toHaveBeenCalled()
  })

  it('copies native CodeBuddy config on request and never launches an unsupported provider link', async () => {
    fetchMock.mockResolvedValue(response({ data: [{ id: 'deepseek-chat' }] }))
    const open = vi.spyOn(window, 'open').mockImplementation(() => null)
    const wrapper = createWrapper(true, key(1, 'deepseek'), 'codebuddy')
    await flushPromises()
    expect(wrapper.find('[data-testid="codebuddy-manual"]').exists()).toBe(true)
    expect(copyMock).not.toHaveBeenCalled()
    expect(wrapper.html()).not.toContain('synthetic-key-1')
    await wrapper.findAll('button').find(item => item.text() === 'keys.ccsImport.copyCodeBuddy')!.trigger('click')
    const config = JSON.parse(copyMock.mock.calls[0][0])
    expect(config.models[0]).toMatchObject({ id: 'deepseek-chat', apiKey: 'synthetic-key-1', url: 'https://wanwuplus.com/v1/chat/completions' })
    expect(open).not.toHaveBeenCalled()
    expect(wrapper.emitted('close')).toBeUndefined()
  })

  it('preselects the hub client and displays its actual minimum released version', async () => {
    fetchMock.mockResolvedValue(response({ data: [{ id: 'deepseek-chat' }] }))
    const wrapper = createWrapper(true, key(1, 'deepseek'), 'dsh')
    await flushPromises()
    const hint = () => wrapper.get('[data-testid="ccs-version-hint"]')
    expect(hint().text()).toContain('4.0.26')
    expect(hint().get('a').attributes('href')).toBe('https://github.com/farion1231/cc-switch/releases')
    expect(wrapper.findAll('button').find(item => item.text() === 'DeepSeek Harness')!.classes()).toContain('border-primary-500')
    await wrapper.setProps({ initialApp: 'agy' })
    await flushPromises()
    expect(hint().text()).toContain('4.0.50')
    mainSelect(wrapper).vm.$emit('update:modelValue', 'gpt-6-astra')
    await flushPromises()
    expect(hint().text()).toContain('4.0.49')
  })

  it.each(['deepseek', 'grok'])('offers Antigravity without a separate Gemini import option for %s', async platform => {
    fetchMock.mockResolvedValue(response({ data: [{ id: 'deepseek-chat' }] }))
    const wrapper = createWrapper(true, key(1, platform))
    await flushPromises()
    const labels = wrapper.findAll('button').map(button => button.text())
    expect(labels.slice(0, 9)).toEqual(['Claude Code', 'Claude Desktop', 'Codex', 'OpenCode', 'DeepSeek Harness', 'Antigravity', 'WorkBuddy', 'CodeBuddy', 'ZCode'])
    expect(labels).not.toContain('Gemini')
  })

  it('exports the chosen model for each new client and prevents incomplete Antigravity imports', async () => {
    fetchMock.mockResolvedValue(response({ data: [{ id: 'deepseek-chat' }] }))
    const open = vi.spyOn(window, 'open').mockImplementation(() => null)
    const wrapper = createWrapper(true, key(1, 'deepseek'))
    await flushPromises()
    const button = (label: string) => wrapper.findAll('button').find(item => item.text() === label)!
    await button('DeepSeek Harness').trigger('click')
    await button('keys.ccsImport.open').trigger('click')
    let params = new URL(String(open.mock.calls[0][0])).searchParams
    expect(params.get('app')).toBe('dsh')
    expect(params.get('model')).toBe('deepseek-chat')
    expect(params.get('endpoint')).toBe('https://wanwuplus.com/v1')

    await button('Antigravity').trigger('click')
    expect(button('keys.ccsImport.open').attributes('disabled')).toBeDefined()
    await wrapper.get('[data-testid="ccs-context-window"]').setValue('131072')
    await wrapper.get('[data-testid="ccs-max-output"]').setValue('8192')
    expect(button('keys.ccsImport.open').attributes('disabled')).toBeUndefined()
    await button('keys.ccsImport.open').trigger('click')
    params = new URL(String(open.mock.calls[1][0])).searchParams
    expect(params.get('app')).toBe('agy')
    expect(params.get('apiFormat')).toBe('openai_chat')
    expect(params.get('model')).toBe('deepseek-chat')
    expect(params.get('endpoint')).toBe('https://wanwuplus.com/agy')
    expect(JSON.parse(atob(params.get('config')!)).gateway.modelOptions['deepseek-chat'].maxTokens).toBe(131072)
    mainSelect(wrapper).vm.$emit('update:modelValue', 'gpt-6-astra')
    await flushPromises()
    expect(wrapper.find('[data-testid="ccs-context-window"]').exists()).toBe(false)
    expect(button('keys.ccsImport.open').attributes('disabled')).toBeUndefined()
    expect(fetchMock).toHaveBeenCalledTimes(1)
    open.mockRestore()
  })

  it('loads the selected key through the panel endpoint without a raw key fetch', async () => {
    fetchMock.mockResolvedValue(response({ data: [{ id: 'gpt-6.1-sol' }, { id: 'gpt-6-astra' }] }))
    const wrapper = createWrapper()
    await flushPromises()
    expect(fetchMock).toHaveBeenCalledWith(1, { signal: expect.any(AbortSignal) })
    expect(fetch).not.toHaveBeenCalled()
    expect(JSON.stringify(fetchMock.mock.calls)).not.toContain('synthetic-key')
    expect(mainSelect(wrapper).props('options')).toEqual([{ value: 'gpt-6.1-sol', label: 'gpt-6.1-sol' }, { value: 'gpt-6-astra', label: 'gpt-6-astra' }])
    expect(mainSelect(wrapper).props('modelValue')).toBe('gpt-6.1-sol')
    expect(mainSelect(wrapper).props('loading')).toBe(false)
  })

  it('loads when a closed modal opens and accepts Codex catalogues', async () => {
    fetchMock.mockResolvedValue(response({ models: [{ slug: 'gpt-6-astra' }] }))
    const wrapper = createWrapper(false)
    expect(fetchMock).not.toHaveBeenCalled()
    await wrapper.setProps({ show: true })
    await flushPromises()
    expect(mainSelect(wrapper).props('options')).toEqual([{ value: 'gpt-6-astra', label: 'gpt-6-astra' }])
  })

  it('reports empty model metadata instead of inventing IDs or making a cross-origin request', async () => {
    fetchMock.mockResolvedValue(response({ data: [] }))
    const wrapper = createWrapper()
    await flushPromises()
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(fetch).not.toHaveBeenCalled()
    expect(mainSelect(wrapper).props('options')).toHaveLength(0)
    expect(wrapper.get('[role="alert"]').text()).toContain('keys.ccsImport.modelsEmpty')
  })

  it('shows an actionable failure and supports retry without disclosing response contents', async () => {
    fetchMock.mockResolvedValue(response({ error: { message: 'must not display upstream secrets' } }, 403))
    const wrapper = createWrapper()
    await flushPromises()
    expect(wrapper.get('[data-testid="ccs-models-error"]').text()).toContain('HTTP 403')
    expect(wrapper.text()).not.toContain('must not display upstream secrets')
    fetchMock.mockResolvedValue(response({ data: [{ id: 'gpt-6-astra' }] }))
    await wrapper.get('[data-testid="ccs-models-retry"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[role="alert"]').exists()).toBe(false)
    expect(mainSelect(wrapper).props('options')).toHaveLength(1)
  })

  it('ignores stale results after the selected key changes', async () => {
    let resolveOld!: (value: ReturnType<typeof response>) => void
    fetchMock.mockReturnValueOnce(new Promise(resolve => { resolveOld = resolve }))
      .mockResolvedValue(response({ data: [{ id: 'new-key-model' }] }))
    const wrapper = createWrapper()
    const oldSignal = fetchMock.mock.calls[0][1].signal as AbortSignal
    await wrapper.setProps({ apiKey: key(2) })
    await flushPromises()
    expect(oldSignal.aborted).toBe(true)
    resolveOld(response({ data: [{ id: 'old-key-model' }] }))
    await flushPromises()
    expect(mainSelect(wrapper).props('options')).toEqual([{ value: 'new-key-model', label: 'new-key-model' }])
  })

  it('keeps a model manually entered while loading', async () => {
    let resolve!: (value: ReturnType<typeof response>) => void
    fetchMock.mockReturnValue(new Promise(done => { resolve = done }))
    const wrapper = createWrapper()
    mainSelect(wrapper).vm.$emit('update:modelValue', 'manually-entered-model')
    resolve(response({ data: [{ id: 'available-model' }] }))
    await flushPromises()
    expect(mainSelect(wrapper).props('modelValue')).toBe('manually-entered-model')
  })

  it('times out a stalled panel lookup and allows a clean retry', async () => {
    vi.useFakeTimers()
    fetchMock.mockImplementationOnce((_url, options: RequestInit) => new Promise((_resolve, reject) => {
      options.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')))
    })).mockResolvedValue(response({ data: [{ id: 'fallback-model' }] }))
    const wrapper = createWrapper()
    await vi.advanceTimersByTimeAsync(8000)
    await flushPromises()
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(mainSelect(wrapper).props('loading')).toBe(false)
    expect(wrapper.find('[role="alert"]').exists()).toBe(true)
    await wrapper.get('[data-testid="ccs-models-retry"]').trigger('click')
    await flushPromises()
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(mainSelect(wrapper).props('options')).toHaveLength(1)
    expect(wrapper.find('[role="alert"]').exists()).toBe(false)
  })

  it('cancels pending requests when the modal closes', async () => {
    fetchMock.mockImplementation((_url, options: RequestInit) => new Promise((_resolve, reject) => {
      options.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')))
    }))
    const wrapper = createWrapper()
    const signal = fetchMock.mock.calls[0][1].signal as AbortSignal
    await wrapper.setProps({ show: false })
    await flushPromises()
    expect(signal.aborted).toBe(true)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(mainSelect(wrapper).props('loading')).toBe(false)
    expect(wrapper.find('[role="alert"]').exists()).toBe(false)
  })
})
