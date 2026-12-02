import { afterEach, describe, expect, it, vi } from 'vitest'
import { loginWithAccess, revokeLoginToken } from '../src/accessLogin'
import type { AccessLoginDeps } from '../src/accessLogin'

const SERVER = 'https://context.example.com'
const REDIRECT = 'https://abcdefghijklmnopabcdefghijklmnop.chromiumapp.org/connect'
const TOKEN = `ctx_${'A'.repeat(43)}`
const CODE = 'c'.repeat(43)

type Call = { url: string; init?: RequestInit }

function server(options: { info?: () => Response; token?: () => Response } = {}) {
  const calls: Call[] = []
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    calls.push({ url, init })
    if (url === `${SERVER}/v1/connect`) return options.info ? options.info() : new Response(JSON.stringify({ login: { path: '/connect' } }))
    if (url === `${SERVER}/v1/connect/token`) return options.token ? options.token() : new Response(JSON.stringify({ token: TOKEN }), { status: 201 })
    return new Response('{}', { status: 404 })
  }) as typeof fetch
  return { calls, fetchImpl }
}

function deps(fetchImpl: typeof fetch, launchWebAuthFlow: NonNullable<AccessLoginDeps['launchWebAuthFlow']>): AccessLoginDeps {
  return { fetchImpl, getRedirectUrl: (path) => `https://abcdefghijklmnopabcdefghijklmnop.chromiumapp.org/${path}`, launchWebAuthFlow }
}

const stateOf = (url: string) => new URL(url).searchParams.get('state')

async function challengeFor(verifier: string) {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)))
  return btoa(String.fromCharCode(...digest)).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '')
}

afterEach(() => vi.unstubAllGlobals())

describe('loginWithAccess', () => {
  it('opens the sign-in with state and a PKCE challenge, then exchanges the code with the verifier', async () => {
    const { calls, fetchImpl } = server()
    let loginUrl = ''
    const result = await loginWithAccess(SERVER, deps(fetchImpl, async (url) => {
      loginUrl = url
      return `${REDIRECT}?code=${CODE}&state=${stateOf(url)}`
    }))

    expect(result).toEqual({ ok: true, apiToken: TOKEN })
    const opened = new URL(loginUrl)
    expect(`${opened.origin}${opened.pathname}`).toBe(`${SERVER}/connect`)
    expect(opened.searchParams.get('redirect_uri')).toBe(REDIRECT)
    expect(opened.searchParams.get('code_challenge_method')).toBe('S256')
    expect(opened.searchParams.get('state')).toMatch(/^[A-Za-z0-9_-]{43}$/)

    const exchange = calls.find((call) => call.url.endsWith('/v1/connect/token'))!
    expect(exchange.init?.method).toBe('POST')
    const body = JSON.parse(String(exchange.init?.body)) as { code: string; code_verifier: string; redirect_uri: string }
    expect(body).toMatchObject({ code: CODE, redirect_uri: REDIRECT })
    expect(body.code_verifier).toMatch(/^[A-Za-z0-9_-]{43}$/)
    // The verifier never left the extension before the exchange, and matches the challenge that did.
    expect(loginUrl).not.toContain(body.code_verifier)
    expect(opened.searchParams.get('code_challenge')).toBe(await challengeFor(body.code_verifier))
    // No URL anywhere carries the token.
    expect([loginUrl, ...calls.map((call) => call.url)].join(' ')).not.toContain('ctx_')
  })

  it('uses fresh state and verifier for every attempt', async () => {
    const { fetchImpl } = server()
    const seen: string[] = []
    const launch = async (url: string) => {
      seen.push(`${stateOf(url)} ${new URL(url).searchParams.get('code_challenge')}`)
      return `${REDIRECT}?code=${CODE}&state=${stateOf(url)}`
    }
    await loginWithAccess(SERVER, deps(fetchImpl, launch))
    await loginWithAccess(SERVER, deps(fetchImpl, launch))
    expect(new Set(seen).size).toBe(2)
  })

  it('says so when the server has no sign-in, without opening a window', async () => {
    const launch = vi.fn()
    for (const info of [
      () => new Response(JSON.stringify({ error: 'not found' }), { status: 404 }),
      () => new Response(JSON.stringify({ records: [] })),
      () => new Response('<html>', { headers: { 'content-type': 'text/html' } })
    ]) {
      expect(await loginWithAccess(SERVER, deps(server({ info }).fetchImpl, launch))).toEqual({ ok: false, reason: 'not-configured' })
    }
    expect(launch).not.toHaveBeenCalled()
  })

  it('does not mistake a server error for a server without sign-in', async () => {
    const limited = server({ info: () => new Response('{}', { status: 429 }) })
    expect(await loginWithAccess(SERVER, deps(limited.fetchImpl, vi.fn()))).toEqual({ ok: false, reason: 'unreachable', detail: 'Server returned 429.' })
  })

  it('reports an unreachable server', async () => {
    const fetchImpl = (async () => { throw new TypeError('Failed to fetch') }) as typeof fetch
    expect(await loginWithAccess(SERVER, deps(fetchImpl, vi.fn()))).toEqual({ ok: false, reason: 'unreachable', detail: 'Failed to fetch' })
  })

  it('distinguishes a closed window from a window that could not load', async () => {
    const { calls, fetchImpl } = server()
    expect(await loginWithAccess(SERVER, deps(fetchImpl, async () => { throw new Error('The user did not approve access.') }))).toEqual({ ok: false, reason: 'cancelled' })
    expect(await loginWithAccess(SERVER, deps(fetchImpl, async () => undefined))).toEqual({ ok: false, reason: 'cancelled' })
    expect(await loginWithAccess(SERVER, deps(fetchImpl, async () => { throw new Error('Authorization page could not be loaded.') })))
      .toEqual({ ok: false, reason: 'window-failed', detail: 'Authorization page could not be loaded.' })
    expect(calls.some((call) => call.url.endsWith('/v1/connect/token'))).toBe(false)
  })

  it('discards an answer whose state does not match, before looking at the code', async () => {
    const { calls, fetchImpl } = server()
    expect(await loginWithAccess(SERVER, deps(fetchImpl, async () => `${REDIRECT}?code=${CODE}&state=someone-elses`))).toEqual({ ok: false, reason: 'state-mismatch' })
    expect(await loginWithAccess(SERVER, deps(fetchImpl, async () => `${REDIRECT}?code=${CODE}`))).toEqual({ ok: false, reason: 'state-mismatch' })
    expect(calls.some((call) => call.url.endsWith('/v1/connect/token'))).toBe(false)
  })

  it('rejects an answer that did not come back to this extension', async () => {
    const { fetchImpl } = server()
    expect(await loginWithAccess(SERVER, deps(fetchImpl, async (url) => `https://attacker.example/connect?code=${CODE}&state=${stateOf(url)}`))).toEqual({ ok: false, reason: 'invalid-response' })
    expect(await loginWithAccess(SERVER, deps(fetchImpl, async (url) => `${REDIRECT}?state=${stateOf(url)}`))).toEqual({ ok: false, reason: 'invalid-response' })
  })

  it('reports what the server refused', async () => {
    const { fetchImpl } = server()
    expect(await loginWithAccess(SERVER, deps(fetchImpl, async (url) => `${REDIRECT}?error=access_denied&state=${stateOf(url)}`))).toEqual({ ok: false, reason: 'access-denied' })
    expect(await loginWithAccess(SERVER, deps(fetchImpl, async (url) => `${REDIRECT}?error=email_not_allowed&state=${stateOf(url)}`))).toEqual({ ok: false, reason: 'email-not-allowed' })
    expect(await loginWithAccess(SERVER, deps(fetchImpl, async (url) => `${REDIRECT}?error=invalid_request&state=${stateOf(url)}`))).toEqual({ ok: false, reason: 'invalid-response', detail: 'invalid_request' })
  })

  it('reports a failed exchange and never accepts something that is not a token', async () => {
    const approve = async (url: string) => `${REDIRECT}?code=${CODE}&state=${stateOf(url)}`
    const refused = server({ token: () => new Response(JSON.stringify({ error: 'code is invalid, expired, or already used' }), { status: 400 }) })
    expect(await loginWithAccess(SERVER, deps(refused.fetchImpl, approve))).toEqual({ ok: false, reason: 'exchange-failed', detail: 'code is invalid, expired, or already used' })
    const garbage = server({ token: () => new Response(JSON.stringify({ token: 'hello' }), { status: 201 }) })
    expect(await loginWithAccess(SERVER, deps(garbage.fetchImpl, approve))).toMatchObject({ ok: false, reason: 'exchange-failed' })
  })

  it('needs the identity API', async () => {
    vi.stubGlobal('chrome', {})
    expect(await loginWithAccess(SERVER, { fetchImpl: server().fetchImpl })).toEqual({ ok: false, reason: 'unsupported' })
  })
})

describe('revokeLoginToken', () => {
  it('asks the server to revoke the token it is sent with', async () => {
    const fetchImpl = vi.fn(async () => new Response(null, { status: 204 })) as unknown as typeof fetch
    expect(await revokeLoginToken(SERVER, TOKEN, fetchImpl)).toBe(true)
    const refused = vi.fn(async () => new Response('{}', { status: 403 })) as unknown as typeof fetch
    expect(await revokeLoginToken(SERVER, TOKEN, refused)).toBe(false)
  })
})
