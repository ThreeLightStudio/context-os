import { checkContextServerConnection } from './contextCapture'
import type { ContextServerConnectionResult } from './contextCapture'
import { parseConnectionString } from './connectionString'
import type { ConnectionStringError } from './connectionString'
import { inferMode, updateStoredSettings } from './storage'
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
  const check = await checkContextServerConnection({ endpointUrl: parsed.endpointUrl, apiToken: parsed.apiToken })
  return { status: 'saved', data: stored.data, apiToken: stored.apiToken, check }
}

/** Forgets the server and its token. Memos and the outbox stay on this device. */
export async function disconnectContextServer(): Promise<AppData> {
  const stored = await updateStoredSettings((current) => ({
    ...current,
    sync: { ...current.sync, mode: 'local', endpointUrl: '' }
  }), { apiToken: '' })
  return stored.data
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
