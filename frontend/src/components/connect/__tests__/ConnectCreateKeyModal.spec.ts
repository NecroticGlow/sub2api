import { flushPromises, mount } from '@vue/test-utils'
import { expect, it, vi } from 'vitest'
import ConnectCreateKeyModal from '../ConnectCreateKeyModal.vue'
import { apiClient } from '@/api/client'

vi.mock('vue-i18n', () => ({ useI18n: () => ({ t: (key: string) => key }) }))
vi.mock('@/api/client', () => ({ apiClient: { post: vi.fn() } }))
vi.mock('@/api/groups', () => ({
  userGroupsAPI: {
    getAvailable: async () => [{ id: 42, name: 'OpenCode Go', platform: 'opencode_go', rate_multiplier: 1 }],
    getUserGroupRates: async () => ({})
  }
}))
vi.mock('@/stores/app', () => ({ useAppStore: () => ({ showSuccess: vi.fn(), showError: vi.fn() }) }))

it('keeps the real primary group, daily limit and concurrency in their own fields on inline creation', async () => {
  const created = { id: 123, name: 'fixture', group_id: 42 }
  vi.mocked(apiClient.post).mockResolvedValue({ data: created })
  const wrapper = mount(ConnectCreateKeyModal, {
    props: { show: true, multiGroupEnabled: true, initialProvider: 'domestic' },
    global: {
      stubs: {
        BaseDialog: { template: '<div><slot /></div>' },
        Select: {
          name: 'Select', props: ['modelValue', 'options'], emits: ['update:modelValue'],
          template: '<button type="button" @click="$emit(\'update:modelValue\', options[0].value)">{{ options[0]?.label }}</button>'
        },
        PlatformIcon: true, Icon: true, KeyAdditionalGroups: true
      }
    }
  })
  await flushPromises()
  const group = wrapper.get('#connect-key-form-group')
  expect(group.text()).toBe('DeepSeek')
  await group.trigger('click')
  await wrapper.get('#connect-key-name').setValue('fixture')
  await wrapper.get('#connect-key-concurrency').setValue('3')
  await wrapper.get('#connect-key-daily-quota').setValue('10.25')
  await wrapper.get('#connect-create-key-form').trigger('submit')
  await flushPromises()
  expect(apiClient.post).toHaveBeenCalledWith('/keys', {
    name: 'fixture', group_id: 42, group_ids: [42], concurrency_limit: 3, rate_limit_1d: 10.25
  })
  expect(wrapper.emitted('created')).toEqual([[created]])
  wrapper.unmount()
})
