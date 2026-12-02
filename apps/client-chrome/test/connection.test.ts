import { afterEach, describe, expect, it, vi } from 'vitest'
import { connectionLabel, connectWithConnectionString, connectWithLogin, disconnectContextServer } from '../src/connection'
import { loadStoredSettings, normalizeData } from '../src/storage'
import type { AppData, CaptureOutboxItem, PageMemo } from '../src/types'

const DATA_KEY = 'contextShelf:v1'
const TOKEN_KEY = 'contextShelf:api-token:v1'
const BRAIN_TOKEN_KEY = 'contextShelf:brain-api-token:v1'
const SOURCE_KEY = 'contextShelf:api-token-source:v1'
const TOKEN = `ctx_${'A'.repeat(43)}`
const OTHER_TOKEN = `ctx_${'B'.repeat(43)}`

const memo: PageMemo = { id: '00000000-0000-4000-8000-000000000001', url: 'https://example.com/a', note: '남겨 둔 메모', createdAt: '2026-12-01T00:00:00.000Z' }
const queued: CaptureOutboxItem = {
  capture: { id: memo.id, recordedAt: memo.createdAt, data: { kind: 'capture', content: memo.note, source: { client: 'chrome' } } },
  createdAt: memo.createdAt
}

function stubStorage(initial: Record<string, unknown> = {}, options: { failWrites?: boolean } = {}) {
  const values: Record<string, unknown> = { ...initial }
  const writes: Record<string, unknown>[] = []
  let failing = false
  vi.stubGlobal('chrome', {
    runtime: { get lastError() { return failing ? { message: 'quota exceeded' } : undefined } },
    storage: {
      local: {
        get: (keys: string[], callback: (items: Record<string, unknown>) => void) => callback(Object.fromEntries(keys.filter((key) => key in values).map((key) => [key, values[key]]))),
        set: (next: Record<string, unknown>, callback: () => void) => {
          if (options.failWrites) {
            failing = true
            callback()
            failing = false
            return
          }
          writes.push(next)
          Object.assign(values, structuredClone(next))
          callback()
        }
      }
    }
  })
  return { values, writes, data: () => values[DATA_KEY] as AppData }
}

function stubServer(response: () => Response | Promise<Response>) {
  const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => await response())
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

/** An installation that was connected with separate address and token fields. */
function connectedData(): AppData {
  const base = normalizeData(undefined)
  return { ...base, memos: [memo], sync: { ...base.sync, mode: 'cloudflare', endpointUrl: 'https://old.example.workers.dev', outbox: [queued] } }
}

afterEach(() => vi.unstubAllGlobals())

describe('connecting with a connection string', () => {
  it('stores the address and token in the existing storage shape, then asks the server once', async () => {
    const storage = stubStorage({ [BRAIN_TOKEN_KEY]: 'brain_keep' })
    const fetchMock = stubServer(() => new Response(JSON.stringify({ records: [], nextCursor: null })))

    const result = await connectWithConnectionString(`https://context.example.com/#${TOKEN}`)

    expect(result).toMatchObject({ status: 'saved', apiToken: TOKEN, check: { ok: true } })
    expect(storage.data().sync).toMatchObject({ mode: 'cloudflare', endpointUrl: 'https://context.example.com' })
    expect(storage.values[TOKEN_KEY]).toBe(TOKEN)
    expect(storage.values[BRAIN_TOKEN_KEY]).toBe('brain_keep')
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = fetchMock.mock.calls[0]
    expect(String(url)).toBe('https://context.example.com/v1/records?limit=1')
    expect(new Headers(init?.headers).get('authorization')).toBe(`Bearer ${TOKEN}`)
    // The token travels only in the Authorization header, never in the address.
    expect(String(url)).not.toContain(TOKEN)
  })

  it('treats a local address as this-device mode', async () => {
    const storage = stubStorage()
    stubServer(() => new Response('{}'))
    await connectWithConnectionString(`http://127.0.0.1:17001#${TOKEN}`)
    expect(storage.data().sync).toMatchObject({ mode: 'local', endpointUrl: 'http://127.0.0.1:17001' })
  })

  it('rejects a malformed string with its reason, without storing or calling anything', async () => {
    const storage = stubStorage({ [DATA_KEY]: connectedData(), [TOKEN_KEY]: OTHER_TOKEN })
    const fetchMock = stubServer(() => new Response('{}'))

    await expect(connectWithConnectionString('https://context.example.com')).resolves.toEqual({ status: 'invalid', reason: 'missing-separator' })
    await expect(connectWithConnectionString(`https://context.example.com#ctx_short`)).resolves.toEqual({ status: 'invalid', reason: 'invalid-token' })

    expect(storage.writes).toEqual([])
    expect(fetchMock).not.toHaveBeenCalled()
    expect(storage.values[TOKEN_KEY]).toBe(OTHER_TOKEN)
    expect(storage.data().sync.endpointUrl).toBe('https://old.example.workers.dev')
  })

  it.each([
    [401, 'authentication'],
    [403, 'authorization'],
    [500, 'server']
  ])('keeps the connection and reports why the server said %i', async (status, kind) => {
    const storage = stubStorage()
    stubServer(() => new Response('{}', { status }))

    const result = await connectWithConnectionString(`https://context.example.com#${TOKEN}`)

    expect(result).toMatchObject({ status: 'saved', check: { ok: false, kind } })
    expect(storage.values[TOKEN_KEY]).toBe(TOKEN)
  })

  it('keeps the connection when the server is unreachable, so queued memos can be sent later', async () => {
    const storage = stubStorage({ [DATA_KEY]: { ...connectedData(), sync: { ...connectedData().sync, endpointUrl: '', mode: 'local' } } })
    stubServer(() => { throw new TypeError('Failed to fetch') })

    const result = await connectWithConnectionString(`http://127.0.0.1:17001#${TOKEN}`)

    expect(result).toMatchObject({ status: 'saved', check: { ok: false, kind: 'network' } })
    expect(storage.data().sync.endpointUrl).toBe('http://127.0.0.1:17001')
    expect(storage.data().sync.outbox).toEqual([queued])
    expect(storage.data().memos).toEqual([memo])
  })

  it('reports a storage failure without calling the server', async () => {
    stubStorage({}, { failWrites: true })
    const fetchMock = stubServer(() => new Response('{}'))
    await expect(connectWithConnectionString(`https://context.example.com#${TOKEN}`)).resolves.toEqual({ status: 'storage-error' })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('replaces an earlier connection and leaves memos and the outbox alone', async () => {
    const storage = stubStorage({ [DATA_KEY]: connectedData(), [TOKEN_KEY]: OTHER_TOKEN })
    stubServer(() => new Response('{}'))

    await connectWithConnectionString(`https://new.example.com#${TOKEN}`)

    expect(storage.data().sync.endpointUrl).toBe('https://new.example.com')
    expect(storage.values[TOKEN_KEY]).toBe(TOKEN)
    expect(storage.data().memos).toEqual([memo])
    expect(storage.data().sync.outbox).toEqual([queued])
  })
})

describe('an installation connected before connection strings existed', () => {
  it('stays connected without pasting anything', async () => {
    stubStorage({ [DATA_KEY]: connectedData(), [TOKEN_KEY]: OTHER_TOKEN })
    const stored = await loadStoredSettings()
    expect(stored.data.sync.endpointUrl).toBe('https://old.example.workers.dev')
    expect(stored.apiToken).toBe(OTHER_TOKEN)
  })
})

describe('disconnecting', () => {
  it('forgets the server and token but keeps memos, the outbox, and the Brain token', async () => {
    const storage = stubStorage({ [DATA_KEY]: connectedData(), [TOKEN_KEY]: OTHER_TOKEN, [BRAIN_TOKEN_KEY]: 'brain_keep' })
    const fetchMock = stubServer(() => new Response(null, { status: 204 }))

    const result = await disconnectContextServer()

    expect(result.data.sync).toMatchObject({ mode: 'local', endpointUrl: '' })
    expect(storage.values[TOKEN_KEY]).toBe('')
    expect(storage.values[BRAIN_TOKEN_KEY]).toBe('brain_keep')
    expect(storage.data().memos).toEqual([memo])
    expect(storage.data().sync.outbox).toEqual([queued])
    // A pasted (or pre-existing) token may be shared with other clients: the server is not asked to revoke it.
    expect(result.serverToken).toBe('kept')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('revokes a token obtained by signing in, and still disconnects when the server cannot be reached', async () => {
    const storage = stubStorage({ [DATA_KEY]: connectedData(), [TOKEN_KEY]: OTHER_TOKEN, [SOURCE_KEY]: 'login' })
    const fetchMock = stubServer(() => new Response(null, { status: 204 }))

    const result = await disconnectContextServer()

    expect(result.serverToken).toBe('revoked')
    const [url, init] = fetchMock.mock.calls[0]
    expect(String(url)).toBe('https://old.example.workers.dev/v1/tokens/current')
    expect(init?.method).toBe('DELETE')
    expect(new Headers(init?.headers).get('authorization')).toBe(`Bearer ${OTHER_TOKEN}`)
    expect(storage.values[TOKEN_KEY]).toBe('')
    expect(storage.values[SOURCE_KEY]).toBe('manual')

    const offline = stubStorage({ [DATA_KEY]: connectedData(), [TOKEN_KEY]: OTHER_TOKEN, [SOURCE_KEY]: 'login' })
    stubServer(() => { throw new TypeError('Failed to fetch') })
    const failed = await disconnectContextServer()
    expect(failed.serverToken).toBe('revoke-failed')
    expect(offline.values[TOKEN_KEY]).toBe('')
    expect(offline.data().sync.endpointUrl).toBe('')
  })
})

describe('connecting by signing in', () => {
  const REDIRECT = 'https://abcdefghijklmnopabcdefghijklmnop.chromiumapp.org/connect'
  const deps = (launchWebAuthFlow: (url: string) => Promise<string | undefined>) => ({ getRedirectUrl: () => REDIRECT, launchWebAuthFlow })
  const approve = async (url: string) => `${REDIRECT}?code=${'c'.repeat(43)}&state=${new URL(url).searchParams.get('state')}`

  it('stores the issued token like a pasted one and remembers it came from sign-in', async () => {
    const storage = stubStorage({ [DATA_KEY]: { ...connectedData(), sync: { ...connectedData().sync, endpointUrl: '', mode: 'local' } } })
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => String(input).endsWith('/v1/connect')
      ? new Response(JSON.stringify({ login: { path: '/connect' } }))
      : new Response(JSON.stringify({ token: TOKEN, tokenId: 'id', name: 'access:owner@example.com' }), { status: 201 })))

    const result = await connectWithLogin('https://context.example.com/', deps(approve))

    expect(result).toMatchObject({ status: 'saved', apiToken: TOKEN })
    expect(storage.data().sync).toMatchObject({ mode: 'cloudflare', endpointUrl: 'https://context.example.com' })
    expect(storage.values[TOKEN_KEY]).toBe(TOKEN)
    expect(storage.values[SOURCE_KEY]).toBe('login')
    expect(storage.data().sync.outbox).toEqual([queued])
  })

  it('stores nothing when the address is malformed or the sign-in fails', async () => {
    const storage = stubStorage({ [DATA_KEY]: connectedData(), [TOKEN_KEY]: OTHER_TOKEN })
    const fetchMock = stubServer(() => new Response(JSON.stringify({ error: 'not found' }), { status: 404 }))

    await expect(connectWithLogin('context.example.com', deps(approve))).resolves.toEqual({ status: 'invalid', reason: 'invalid-address' })
    expect(fetchMock).not.toHaveBeenCalled()
    await expect(connectWithLogin('https://context.example.com', deps(approve))).resolves.toEqual({ status: 'login-failed', reason: 'not-configured' })

    expect(storage.writes).toEqual([])
    expect(storage.values[TOKEN_KEY]).toBe(OTHER_TOKEN)
  })

  it('a later pasted connection string marks the token as not revocable by this extension', async () => {
    const storage = stubStorage({ [SOURCE_KEY]: 'login' })
    stubServer(() => new Response('{}'))
    await connectWithConnectionString(`https://context.example.com#${TOKEN}`)
    expect(storage.values[SOURCE_KEY]).toBe('manual')
  })
})

describe('connectionLabel', () => {
  it('shows where the extension is connected without anything secret', () => {
    expect(connectionLabel('https://context.example.com')).toBe('context.example.com')
    expect(connectionLabel('http://127.0.0.1:17001')).toBe('127.0.0.1:17001')
    expect(connectionLabel('https://gateway.example.com/context')).toBe('gateway.example.com/context')
  })
})
