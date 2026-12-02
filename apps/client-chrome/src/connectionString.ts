/**
 * A Context Server connection in one line, as printed by `pnpm token:create`:
 *
 *   <server address>#<token>      e.g. https://context.example.com#ctx_…
 *
 * The format is plain enough to write by hand from an address and a token.
 * Parsing is strict: anything that is not exactly an http(s) address, one `#`,
 * and a well-formed token is rejected with a reason, never guessed at.
 */

export const CONNECTION_STRING_EXAMPLE = 'https://context.example.com#ctx_…'

const TOKEN_PATTERN = /^ctx_[A-Za-z0-9_-]{43}$/

export type ConnectionStringError =
  | 'empty'
  /** Line breaks or spaces inside: usually a partial or double paste. */
  | 'whitespace'
  /** No `#`: only an address or only a token was pasted. */
  | 'missing-separator'
  | 'too-many-separators'
  | 'missing-address'
  | 'invalid-address'
  | 'unsupported-protocol'
  | 'address-has-credentials'
  | 'address-has-query'
  | 'missing-token'
  | 'invalid-token'

export type ParsedConnectionString =
  | { ok: true; endpointUrl: string; apiToken: string }
  | { ok: false; reason: ConnectionStringError }

function fail(reason: ConnectionStringError): ParsedConnectionString {
  return { ok: false, reason }
}

export function parseConnectionString(input: string): ParsedConnectionString {
  const value = input.trim()
  if (!value) return fail('empty')
  if (/\s/.test(value)) return fail('whitespace')

  const parts = value.split('#')
  if (parts.length === 1) return fail('missing-separator')
  if (parts.length > 2) return fail('too-many-separators')
  const [address, token] = parts
  if (!address) return fail('missing-address')
  if (!token) return fail('missing-token')

  const parsedAddress = parseServerAddress(address)
  if (!parsedAddress.ok) return parsedAddress
  if (!TOKEN_PATTERN.test(token)) return fail('invalid-token')

  return { ok: true, endpointUrl: parsedAddress.endpointUrl, apiToken: token }
}

export type ParsedServerAddress =
  | { ok: true; endpointUrl: string }
  | { ok: false; reason: ConnectionStringError }

/** The address part on its own: what "sign in to connect" starts from. */
export function parseServerAddress(input: string): ParsedServerAddress {
  const address = input.trim()
  if (!address) return { ok: false, reason: 'empty' }
  if (/\s/.test(address)) return { ok: false, reason: 'whitespace' }
  let url: URL
  try {
    url = new URL(address)
  } catch {
    return { ok: false, reason: 'invalid-address' }
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return { ok: false, reason: 'unsupported-protocol' }
  if (url.username || url.password) return { ok: false, reason: 'address-has-credentials' }
  if (url.search || address.includes('?')) return { ok: false, reason: 'address-has-query' }
  if (url.hash || address.includes('#')) return { ok: false, reason: 'too-many-separators' }
  return { ok: true, endpointUrl: `${url.origin}${url.pathname.replace(/\/+$/, '')}` }
}

export function isApiToken(value: unknown): value is string {
  return typeof value === 'string' && TOKEN_PATTERN.test(value)
}

/**
 * One input field serves both ways of connecting: a line with `#` is a
 * connection string, anything else is a server address to sign in at.
 */
export function looksLikeConnectionString(input: string): boolean {
  return input.includes('#')
}
