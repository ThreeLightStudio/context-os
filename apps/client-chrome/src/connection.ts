import { loginWithAccess, revokeLoginToken } from './accessLogin'
import type { AccessLoginDeps, AccessLoginFailure } from './accessLogin'
import { checkContextServerConnection } from './contextCapture'
import type { ContextServerConnectionResult } from './contextCapture'
import { parseConnectionString, parseServerAddress } from './connectionString'
import type { ConnectionStringError } from './connectionString'
import { inferMode, loadApiTokenSource, loadStoredSettings, saveApiTokenSource, updateStoredSettings } from './storage'
import type { AppData } from './types'

export type ConnectResult =
  /** Nothing was stored. */
  | { status: 'invalid'; reason: ConnectionStringError }
  | { status: 'storage-error' }
  /**
   * The connection is stored. `check` says whether the server answered just
   * now; a server that is down keeps the connection and memos simply wait in
   * the outbox, as they do whenever the server is unreachable.
   */
  | { status: 'saved'; data: AppData; apiToken: string; check: ContextServerConnectionResult }

/**
 * Connects the extension to a Context Server from one pasted line. The stored
 * shape (`sync.endpointUrl`, the token key) is the same one earlier versions
 * wrote, so existing installations keep working untouched.
 */
export async function connectWithConnectionString(input: string): Promise<ConnectResult> {
  const parsed = parseConnectionString(input)
  if (!parsed.ok) return { status: 'invalid', reason: parsed.reason }

  let stored
  try {
    stored = await updateStoredSettings((current) => ({
      ...current,
      sync: { ...current.sync, mode: inferMode(parsed.endpointUrl), endpointUrl: parsed.endpointUrl }
    }), { apiToken: parsed.apiToken })
  } catch {
    return { status: 'storage-error' }
  }
  // A pasted token may also be in use elsewhere; never revoke it on disconnect.
  await saveApiTokenSource('manual').catch(() => {})
  const check = await checkContextServerConnection({ endpointUrl: parsed.endpointUrl, apiToken: parsed.apiToken })
  return { status: 'saved', data: stored.data, apiToken: stored.apiToken, check }
}

export type LoginConnectResult =
  | { status: 'invalid'; reason: ConnectionStringError }
  | { status: 'login-failed'; reason: AccessLoginFailure; detail?: string }
  | { status: 'storage-error' }
  | { status: 'saved'; data: AppData; apiToken: string }

/**
 * Connects by signing in at the server (Cloudflare Access). The token the
 * server issues is stored exactly like a pasted one.
 */
export async function connectWithLogin(input: string, deps: AccessLoginDeps = {}): Promise<LoginConnectResult> {
  const parsed = parseServerAddress(input)
  if (!parsed.ok) return { status: 'invalid', reason: parsed.reason }
  const login = await loginWithAccess(parsed.endpointUrl, deps)
  if (!login.ok) return { status: 'login-failed', reason: login.reason, ...(login.detail ? { detail: login.detail } : {}) }
  try {
    const stored = await updateStoredSettings((current) => ({
      ...current,
      sync: { ...current.sync, mode: inferMode(parsed.endpointUrl), endpointUrl: parsed.endpointUrl }
    }), { apiToken: login.apiToken })
    await saveApiTokenSource('login')
    return { status: 'saved', data: stored.data, apiToken: stored.apiToken }
  } catch {
    // The token could not be kept, so do not leave it valid on the server.
    await revokeLoginToken(parsed.endpointUrl, login.apiToken, deps.fetchImpl)
    return { status: 'storage-error' }
  }
}

export type DisconnectResult = {
  data: AppData
  /** `revoked`: the sign-in token no longer works on the server. `kept`: nothing was asked of the server. */
  serverToken: 'revoked' | 'revoke-failed' | 'kept'
}

/**
 * Forgets the server and its token. Memos and the outbox stay on this device.
 * A token this extension obtained by signing in is also revoked on the
 * server; a pasted token is left alone because other clients may share it.
 */
export async function disconnectContextServer(fetchImpl: typeof fetch = fetch): Promise<DisconnectResult> {
  const before = await loadStoredSettings()
  let serverToken: DisconnectResult['serverToken'] = 'kept'
  if (before.data.sync.endpointUrl && before.apiToken && await loadApiTokenSource() === 'login') {
    serverToken = await revokeLoginToken(before.data.sync.endpointUrl, before.apiToken, fetchImpl) ? 'revoked' : 'revoke-failed'
  }
  const stored = await updateStoredSettings((current) => ({
    ...current,
    sync: { ...current.sync, mode: 'local', endpointUrl: '' }
  }), { apiToken: '' })
  await saveApiTokenSource('manual').catch(() => {})
  return { data: stored.data, serverToken }
}

/** The server's host, safe to show: it never includes the token. */
export function connectionLabel(endpointUrl: string): string {
  try {
    const url = new URL(endpointUrl)
    return `${url.host}${url.pathname.replace(/\/+$/, '')}`
  } catch {
    return endpointUrl
  }
}
