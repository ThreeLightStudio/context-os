// "Sign in to connect": the server's /connect page sits behind Cloudflare
// Access. After the sign-in, the server sends back a one-time code, which is
// exchanged (with the PKCE verifier only this extension knows) for a device
// token. The token itself never appears in a URL.

import { isApiToken } from './connectionString'

export type AccessLoginFailure =
  /** The server answered, but has no sign-in set up (or is too old to know it). */
  | 'not-configured'
  | 'unreachable'
  /** This browser has no identity API (not running as an extension). */
  | 'unsupported'
  /** The sign-in window was closed before the server sent anything back. */
  | 'cancelled'
  /** The sign-in window could not be opened or loaded. */
  | 'window-failed'
  /** The server could not confirm the Access sign-in. */
  | 'access-denied'
  | 'email-not-allowed'
  /** The answer does not belong to the request this extension started. */
  | 'state-mismatch'
  | 'invalid-response'
  | 'exchange-failed'

export type AccessLoginResult =
  | { ok: true; apiToken: string }
  | { ok: false; reason: AccessLoginFailure; detail?: string }

export type AccessLoginDeps = {
  fetchImpl?: typeof fetch
  /** Chrome's callback address for this extension, `https://<id>.chromiumapp.org/<path>`. */
  getRedirectUrl?: (path: string) => string
  launchWebAuthFlow?: (url: string) => Promise<string | undefined>
  randomBytes?: (length: number) => Uint8Array
}

const REQUEST_TIMEOUT_MS = 15_000

function base64Url(bytes: Uint8Array): string {
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '')
}

async function sha256(value: string): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)))
}

function fail(reason: AccessLoginFailure, detail?: string): AccessLoginResult {
  return { ok: false, reason, ...(detail ? { detail } : {}) }
}

function chromeIdentity() {
  return typeof chrome !== 'undefined' ? chrome.identity : undefined
}

async function errorDetail(response: Response): Promise<string> {
  try {
    const body = await response.json() as { error?: unknown }
    if (typeof body.error === 'string') return body.error
  } catch {
    // Keep the status when the body is not JSON.
  }
  return `Server returned ${response.status}.`
}

/** Runs the whole sign-in and returns a device token, or exactly why there is none. */
export async function loginWithAccess(endpointUrl: string, deps: AccessLoginDeps = {}): Promise<AccessLoginResult> {
  const fetchImpl = deps.fetchImpl ?? fetch
  const identity = chromeIdentity()
  const getRedirectUrl = deps.getRedirectUrl ?? (identity?.getRedirectURL ? (path: string) => identity.getRedirectURL(path) : undefined)
  const launch = deps.launchWebAuthFlow ?? (identity?.launchWebAuthFlow ? (url: string) => identity.launchWebAuthFlow({ url, interactive: true }) : undefined)
  if (!getRedirectUrl || !launch) return fail('unsupported')
  const randomBytes = deps.randomBytes ?? ((length: number) => crypto.getRandomValues(new Uint8Array(length)))

  // Ask first, so a server without sign-in gets a clear message instead of a
  // browser window showing "not found".
  try {
    const info = await fetchImpl(`${endpointUrl}/v1/connect`, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) })
    // Only "not found" means sign-in is absent; a rate limit or server error is a different problem.
    if (info.status === 404) return fail('not-configured')
    if (!info.ok) return fail('unreachable', `Server returned ${info.status}.`)
    const body = await info.json().catch(() => null) as { login?: { path?: unknown } } | null
    if (body?.login?.path !== '/connect') return fail('not-configured')
  } catch (error) {
    return fail('unreachable', error instanceof Error ? error.message : undefined)
  }

  const state = base64Url(randomBytes(32))
  const verifier = base64Url(randomBytes(32))
  const challenge = base64Url(await sha256(verifier))
  const redirectUri = getRedirectUrl('connect')
  const loginUrl = new URL(`${endpointUrl}/connect`)
  loginUrl.searchParams.set('redirect_uri', redirectUri)
  loginUrl.searchParams.set('state', state)
  loginUrl.searchParams.set('code_challenge', challenge)
  loginUrl.searchParams.set('code_challenge_method', 'S256')

  let answer: string | undefined
  try {
    answer = await launch(loginUrl.toString())
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    // Chrome reports a closed window as "The user did not approve access."
    return /did not approve|cancel|closed/i.test(message) ? fail('cancelled') : fail('window-failed', message)
  }
  if (!answer) return fail('cancelled')

  let returned: URL
  try {
    returned = new URL(answer)
  } catch {
    return fail('invalid-response')
  }
  if (`${returned.origin}${returned.pathname}` !== redirectUri) return fail('invalid-response')
  // Check state before reading anything else out of the answer.
  if (returned.searchParams.get('state') !== state) return fail('state-mismatch')
  const error = returned.searchParams.get('error')
  if (error === 'email_not_allowed') return fail('email-not-allowed')
  if (error === 'access_denied') return fail('access-denied')
  if (error) return fail('invalid-response', error)
  const code = returned.searchParams.get('code')
  if (!code) return fail('invalid-response')

  try {
    const response = await fetchImpl(`${endpointUrl}/v1/connect/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ code, code_verifier: verifier, redirect_uri: redirectUri }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
    })
    if (!response.ok) return fail('exchange-failed', await errorDetail(response))
    const body = await response.json().catch(() => null) as { token?: unknown } | null
    if (!isApiToken(body?.token)) return fail('exchange-failed', 'The server did not return a token.')
    return { ok: true, apiToken: body.token }
  } catch (error) {
    return fail('exchange-failed', error instanceof Error ? error.message : undefined)
  }
}

/**
 * Asks the server to revoke a token that was issued by signing in. Best
 * effort: disconnecting must work even when the server is unreachable.
 */
export async function revokeLoginToken(endpointUrl: string, apiToken: string, fetchImpl: typeof fetch = fetch): Promise<boolean> {
  try {
    const response = await fetchImpl(`${endpointUrl}/v1/tokens/current`, {
      method: 'DELETE',
      headers: { authorization: `Bearer ${apiToken}` },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
    })
    return response.status === 204
  } catch {
    return false
  }
}
