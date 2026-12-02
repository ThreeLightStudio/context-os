import { describe, expect, it } from 'vitest'
import { looksLikeConnectionString, parseConnectionString, parseServerAddress } from '../src/connectionString'

// A well-formed placeholder: "ctx_" followed by 43 base64url characters.
const TOKEN = `ctx_${'A'.repeat(43)}`

describe('parseConnectionString', () => {
  it('reads <server address>#<token>', () => {
    expect(parseConnectionString(`https://context.example.com#${TOKEN}`)).toEqual({ ok: true, endpointUrl: 'https://context.example.com', apiToken: TOKEN })
    expect(parseConnectionString(`http://127.0.0.1:17001#${TOKEN}`)).toEqual({ ok: true, endpointUrl: 'http://127.0.0.1:17001', apiToken: TOKEN })
  })

  it('accepts surrounding whitespace, a trailing slash, and a path prefix', () => {
    expect(parseConnectionString(`  https://context.example.com/#${TOKEN}\n`)).toMatchObject({ ok: true, endpointUrl: 'https://context.example.com' })
    expect(parseConnectionString(`https://gateway.example.com/context/#${TOKEN}`)).toMatchObject({ ok: true, endpointUrl: 'https://gateway.example.com/context' })
    expect(parseConnectionString(`HTTPS://Context.Example.com#${TOKEN}`)).toMatchObject({ ok: true, endpointUrl: 'https://context.example.com' })
  })

  it.each([
    ['', 'empty'],
    ['   ', 'empty'],
    [`https://context.example.com #${TOKEN}`, 'whitespace'],
    [`https://context.example.com#${TOKEN}\nhttps://other.example.com#${TOKEN}`, 'whitespace'],
    ['https://context.example.com', 'missing-separator'],
    [TOKEN, 'missing-separator'],
    [`https://context.example.com#${TOKEN}#extra`, 'too-many-separators'],
    [`#${TOKEN}`, 'missing-address'],
    ['https://context.example.com#', 'missing-token'],
    [`context.example.com#${TOKEN}`, 'invalid-address'],
    [`ftp://context.example.com#${TOKEN}`, 'unsupported-protocol'],
    [`chrome-extension://abc#${TOKEN}`, 'unsupported-protocol'],
    [`https://user:secret@context.example.com#${TOKEN}`, 'address-has-credentials'],
    [`https://context.example.com/?token=x#${TOKEN}`, 'address-has-query'],
    [`https://context.example.com?#${TOKEN}`, 'address-has-query'],
    ['https://context.example.com#ctx_tooshort', 'invalid-token'],
    [`https://context.example.com#${TOKEN}A`, 'invalid-token'],
    [`https://context.example.com#${TOKEN.replace('ctx_', 'tok_')}`, 'invalid-token'],
    [`https://context.example.com#Bearer${TOKEN}`, 'invalid-token']
  ])('rejects %j as %s', (input, reason) => {
    expect(parseConnectionString(input)).toEqual({ ok: false, reason })
  })
})

describe('parseServerAddress', () => {
  it('reads a server address on its own', () => {
    expect(parseServerAddress(' https://context.example.com/ ')).toEqual({ ok: true, endpointUrl: 'https://context.example.com' })
    expect(parseServerAddress('http://127.0.0.1:17001')).toEqual({ ok: true, endpointUrl: 'http://127.0.0.1:17001' })
    expect(parseServerAddress('https://gateway.example.com/context/')).toEqual({ ok: true, endpointUrl: 'https://gateway.example.com/context' })
  })

  it.each([
    ['', 'empty'],
    ['context.example.com', 'invalid-address'],
    ['ftp://context.example.com', 'unsupported-protocol'],
    ['https://user:pw@context.example.com', 'address-has-credentials'],
    ['https://context.example.com/?a=1', 'address-has-query'],
    ['https://context.example.com/ extra', 'whitespace'],
    [`https://context.example.com#${TOKEN}`, 'too-many-separators']
  ])('rejects %j as %s', (input, reason) => {
    expect(parseServerAddress(input)).toEqual({ ok: false, reason })
  })

  it('tells an address from a connection string by the #', () => {
    expect(looksLikeConnectionString('https://context.example.com')).toBe(false)
    expect(looksLikeConnectionString(`https://context.example.com#${TOKEN}`)).toBe(true)
  })
})
