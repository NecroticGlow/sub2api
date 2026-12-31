import type { ApiKey } from '@/types'

export type GuidedConnectClient = 'codex' | 'claude' | 'agy'
export type ConnectClient = GuidedConnectClient | 'dsh' | 'workbuddy' | 'codebuddy' | 'zcode' | 'ccswitch'
export type ConnectImportMethod = 'magpie' | 'ccswitch'

export const CONNECT_CLIENTS: ConnectClient[] = ['codex', 'claude', 'dsh', 'agy', 'workbuddy', 'codebuddy', 'zcode', 'ccswitch']

export function isCcSwitchConnectClient(client: ConnectClient): client is Exclude<ConnectClient, 'codex' | 'claude'> {
  return client !== 'codex' && client !== 'claude'
}

export function supportsConnectClient(key: ApiKey, client: ConnectClient): boolean {
  const platform = key.group?.platform
  if (!platform || platform === 'typesafe') return false
  if (isCcSwitchConnectClient(client)) {
    return ['anthropic', 'openai', 'gemini', 'antigravity', 'grok', 'deepseek', 'opencode_go', 'composite'].includes(platform)
  }
  return true
}

export function isConnectKeyUsable(key: ApiKey, now = Date.now()): boolean {
  return key.status === 'active' && !!key.key?.trim() && !!key.group &&
    key.group.status === 'active' &&
    (!key.expires_at || Date.parse(key.expires_at) > now) &&
    (!key.quota || key.quota_used < key.quota)
}

export function resolveManualInitialClient(
  key: ApiKey,
  selectedClient: ConnectClient
): 'claude' | 'codex' | 'gemini' {
  const platform = key.group?.platform
  if (platform === 'openai') return 'codex'
  if (platform === 'gemini' || selectedClient === 'agy') return 'gemini'
  if (platform === 'antigravity' || platform === 'anthropic') return 'claude'
  return selectedClient === 'codex' ? 'codex' : 'claude'
}
