import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { AccessError, accessConfig, clearAccessKeyCache, verifyAccessJwt, type AccessConfig } from "../src/access";
import { hashToken, type TokenRow } from "../src/auth";
import { CONNECT_CODE_TTL_MS, isAllowedRedirectUri } from "../src/connect";
import worker, { type Env } from "../src/index";

// ── A stand-in for Cloudflare Access: a test key pair and its JWKS ───────────
const TEAM = "https://example-team.cloudflareaccess.com";
const AUD = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
const EXTENSION_ID = "abcdefghijklmnopabcdefghijklmnop";
const REDIRECT = `https://${EXTENSION_ID}.chromiumapp.org/connect`;
const NOW = Date.parse("2026-12-02T00:00:00.000Z");

type KeyMaterial = { privateKey: CryptoKey; jwk: JsonWebKey & { kid: string } };
let accessKey: KeyMaterial;
let otherKey: KeyMaterial;

function b64url(value: Uint8Array | string): string {
  const bytes = typeof value === "string" ? new TextEncoder().encode(value) : value;
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

async function generateKey(kid: string): Promise<KeyMaterial> {
  const pair = await crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"]) as CryptoKeyPair;
  const jwk = await crypto.subtle.exportKey("jwk", pair.publicKey) as JsonWebKey;
  return { privateKey: pair.privateKey, jwk: { ...jwk, kid, alg: "RS256", use: "sig" } };
}

async function signJwt(claims: Record<string, unknown>, options: { key?: KeyMaterial; header?: Record<string, unknown> } = {}): Promise<string> {
  const key = options.key ?? accessKey;
  const header = { alg: "RS256", kid: key.jwk.kid, typ: "JWT", ...options.header };
  const unsigned = `${b64url(JSON.stringify(header))}.${b64url(JSON.stringify(claims))}`;
  const signature = await crypto.subtle.sign({ name: "RSASSA-PKCS1-v1_5" }, key.privateKey, new TextEncoder().encode(unsigned));
  return `${unsigned}.${b64url(new Uint8Array(signature))}`;
}

function claims(overrides: Record<string, unknown> = {}) {
  const seconds = Math.floor(NOW / 1000);
  return { aud: [AUD], email: "owner@example.com", exp: seconds + 3600, iat: seconds - 10, nbf: seconds - 10, iss: TEAM, type: "app", sub: "7335d417-61da-459d-899c-0a01c76a2f94", ...overrides };
}

/** Serves the team's public keys the way `/cdn-cgi/access/certs` does. */
function jwksFetch(keys: () => KeyMaterial[] = () => [accessKey]) {
  return vi.fn(async (input: Parameters<typeof fetch>[0]) => {
    if (String(input) !== `${TEAM}/cdn-cgi/access/certs`) return new Response("not found", { status: 404 });
    return new Response(JSON.stringify({ keys: keys().map((key) => key.jwk), public_cert: { kid: keys()[0].jwk.kid, cert: "…" }, public_certs: [] }));
  }) as unknown as typeof fetch & ReturnType<typeof vi.fn>;
}

const config: AccessConfig = { teamDomain: TEAM, audience: AUD };
const at = { now: () => NOW };

beforeAll(async () => {
  accessKey = await generateKey("access-current");
  otherKey = await generateKey("someone-else");
});
beforeEach(() => clearAccessKeyCache());

describe("Access configuration", () => {
  it("is disabled unless both the team domain and the AUD tag are set", () => {
    expect(accessConfig({})).toBeUndefined();
    expect(accessConfig({ ACCESS_TEAM_DOMAIN: TEAM })).toBeUndefined();
    expect(accessConfig({ ACCESS_AUD: AUD })).toBeUndefined();
    expect(accessConfig({ ACCESS_TEAM_DOMAIN: "  ", ACCESS_AUD: AUD })).toBeUndefined();
    expect(accessConfig({ ACCESS_TEAM_DOMAIN: TEAM, ACCESS_AUD: AUD })).toEqual({ teamDomain: TEAM, audience: AUD });
  });

  it("normalizes the team domain and refuses an unusable one", () => {
    expect(accessConfig({ ACCESS_TEAM_DOMAIN: "example-team.cloudflareaccess.com/", ACCESS_AUD: AUD })?.teamDomain).toBe(TEAM);
    expect(accessConfig({ ACCESS_TEAM_DOMAIN: "http://example-team.cloudflareaccess.com", ACCESS_AUD: AUD })).toBeUndefined();
    expect(accessConfig({ ACCESS_TEAM_DOMAIN: `${TEAM}/some/path`, ACCESS_AUD: AUD })).toBeUndefined();
    expect(accessConfig({ ACCESS_TEAM_DOMAIN: "http://127.0.0.1:17903", ACCESS_AUD: AUD })?.teamDomain).toBe("http://127.0.0.1:17903");
    expect(accessConfig({ ACCESS_TEAM_DOMAIN: TEAM, ACCESS_AUD: AUD, ACCESS_ALLOWED_EMAILS: " Owner@Example.com , " })?.allowedEmails).toEqual(new Set(["owner@example.com"]));
  });
});

describe("Access JWT verification", () => {
  const reason = async (token: string | null, overrides: Partial<AccessConfig> = {}, fetchImpl: typeof fetch = jwksFetch()) => {
    try {
      await verifyAccessJwt(token, { ...config, ...overrides }, { fetchImpl, ...at });
      return "accepted";
    } catch (cause) {
      if (cause instanceof AccessError) return cause.reason;
      throw cause;
    }
  };

  it("accepts a token signed by the team's key for this application", async () => {
    const fetchImpl = jwksFetch();
    await expect(verifyAccessJwt(await signJwt(claims({ email: "Owner@Example.com" })), config, { fetchImpl, ...at }))
      .resolves.toEqual({ email: "owner@example.com", subject: "7335d417-61da-459d-899c-0a01c76a2f94" });
    // Keys are cached: a second token does not fetch them again.
    await verifyAccessJwt(await signJwt(claims()), config, { fetchImpl, ...at });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("accepts the previous key while Access rotates keys", async () => {
    const previous = await generateKey("access-previous");
    expect(await reason(await signJwt(claims(), { key: previous }), {}, jwksFetch(() => [accessKey, previous]))).toBe("accepted");
  });

  it("rejects a missing or malformed token", async () => {
    expect(await reason(null)).toBe("missing_token");
    expect(await reason("")).toBe("missing_token");
    expect(await reason("not-a-jwt")).toBe("malformed_token");
    expect(await reason("a.b.c")).toBe("malformed_token");
  });

  it("rejects a signature that does not match", async () => {
    // Signed by another key that claims the real key's id.
    const forged = await signJwt(claims(), { key: otherKey, header: { kid: accessKey.jwk.kid } });
    expect(await reason(forged)).toBe("bad_signature");
    // A valid token whose payload was altered afterwards.
    const [header, , signature] = (await signJwt(claims())).split(".");
    expect(await reason(`${header}.${b64url(JSON.stringify(claims({ email: "attacker@example.com" })))}.${signature}`)).toBe("bad_signature");
    // A key the team never published.
    expect(await reason(await signJwt(claims(), { key: otherKey }))).toBe("unknown_key");
  });

  it("rejects tokens that pick their own algorithm", async () => {
    const [, payload] = (await signJwt(claims())).split(".");
    expect(await reason(`${b64url(JSON.stringify({ alg: "none", kid: accessKey.jwk.kid }))}.${payload}.`)).toBe("unsupported_algorithm");
    expect(await reason(await signJwt(claims(), { header: { alg: "HS256" } }))).toBe("unsupported_algorithm");
  });

  it("rejects an expired or not-yet-valid token", async () => {
    const seconds = Math.floor(NOW / 1000);
    expect(await reason(await signJwt(claims({ exp: seconds - 1 })))).toBe("expired");
    expect(await reason(await signJwt(claims({ exp: undefined })))).toBe("expired");
    expect(await reason(await signJwt(claims({ nbf: seconds + 600 })))).toBe("not_yet_valid");
  });

  it("rejects another application's or another team's token", async () => {
    expect(await reason(await signJwt(claims({ aud: ["ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff"] })))).toBe("wrong_audience");
    expect(await reason(await signJwt(claims({ aud: undefined })))).toBe("wrong_audience");
    expect(await reason(await signJwt(claims({ iss: "https://other-team.cloudflareaccess.com" })))).toBe("wrong_issuer");
    expect(await reason(await signJwt(claims({ iss: `${TEAM}/` })))).toBe("wrong_issuer");
  });

  it("requires a signed-in person, and honors the optional allow-list", async () => {
    // A service token: no email, empty sub.
    expect(await reason(await signJwt(claims({ email: undefined, sub: "", common_name: "client-id.access" })))).toBe("missing_email");
    const allowedEmails = new Set(["owner@example.com"]);
    expect(await reason(await signJwt(claims()), { allowedEmails })).toBe("accepted");
    expect(await reason(await signJwt(claims({ email: "guest@example.com" })), { allowedEmails })).toBe("email_not_allowed");
  });

  it("fails closed when the team's keys cannot be fetched", async () => {
    const down = vi.fn(async () => new Response("unavailable", { status: 503 })) as unknown as typeof fetch;
    expect(await reason(await signJwt(claims()), {}, down)).toBe("keys_unavailable");
    const broken = vi.fn(async () => { throw new TypeError("network"); }) as unknown as typeof fetch;
    expect(await reason(await signJwt(claims()), {}, broken)).toBe("keys_unavailable");
  });
});

// ── The connect flow through the Worker ──────────────────────────────────────
type CodeRow = { code_hash: string; code_challenge: string; redirect_uri: string; email: string; created_at: string; expires_at: string; used_at: string | null };

class Statement {
  private args: unknown[] = [];
  constructor(private readonly db: Db, private readonly sql: string) {}
  bind(...args: unknown[]): this { this.args = args; return this; }

  async first<T>(): Promise<T | null> {
    if (this.sql.includes("FROM api_tokens")) {
      return ([...this.db.tokens.values()].find((token) => token.token_hash === this.args[0] && token.revoked_at === null) ?? null) as T | null;
    }
    if (this.sql.includes("FROM connect_codes")) return (this.db.codes.get(this.args[0] as string) ?? null) as T | null;
    return null;
  }

  async run(): Promise<{ meta: { changes: number } }> {
    if (this.sql.startsWith("DELETE FROM connect_codes")) {
      let changes = 0;
      for (const [hash, row] of this.db.codes) if (row.expires_at <= (this.args[0] as string)) { this.db.codes.delete(hash); changes += 1; }
      return { meta: { changes } };
    }
    if (this.sql.startsWith("INSERT INTO connect_codes")) {
      const [code_hash, code_challenge, redirect_uri, email, created_at, expires_at] = this.args as string[];
      this.db.codes.set(code_hash, { code_hash, code_challenge, redirect_uri, email, created_at, expires_at, used_at: null });
      return { meta: { changes: 1 } };
    }
    if (this.sql.startsWith("UPDATE connect_codes SET used_at")) {
      const [usedAt, hash, now] = this.args as string[];
      const row = this.db.codes.get(hash);
      if (!row || row.used_at !== null || !(row.expires_at > now)) return { meta: { changes: 0 } };
      row.used_at = usedAt;
      return { meta: { changes: 1 } };
    }
    if (this.sql.startsWith("INSERT INTO api_tokens")) {
      const [id, name, token_hash, created_at] = this.args as string[];
      // The scopes are literals in the statement, so read them from it.
      const scopes = /VALUES \(\?, \?, \?, (\d), (\d), (\d), \?, NULL\)/.exec(this.sql)!;
      this.db.tokens.set(id, { id, name, token_hash, can_read: Number(scopes[1]), can_write: Number(scopes[2]), can_delete: Number(scopes[3]), created_at, revoked_at: null });
      return { meta: { changes: 1 } };
    }
    if (this.sql.startsWith("UPDATE api_tokens SET revoked_at")) {
      const row = this.db.tokens.get(this.args[1] as string);
      if (!row || row.revoked_at !== null) return { meta: { changes: 0 } };
      row.revoked_at = this.args[0] as string;
      return { meta: { changes: 1 } };
    }
    throw new Error(`unexpected SQL: ${this.sql}`);
  }

  async all<T>(): Promise<{ results: T[] }> { return { results: [] }; }
}

class Db {
  tokens = new Map<string, TokenRow>();
  codes = new Map<string, CodeRow>();
  prepare(sql: string): Statement { return new Statement(this, sql); }
}

function env(db: Db, extra: Partial<Env> = {}): Env {
  return { DB: db as unknown as D1Database, ALLOWED_ORIGINS: `chrome-extension://${EXTENSION_ID}`, ACCESS_TEAM_DOMAIN: TEAM, ACCESS_AUD: AUD, ...extra };
}

function call(path: string, init: RequestInit = {}, environment: Env) {
  return worker.fetch(new Request(`https://context.example${path}`, init) as unknown as Parameters<typeof worker.fetch>[0], environment);
}

async function pkce() {
  const verifier = b64url(crypto.getRandomValues(new Uint8Array(32)));
  const challenge = b64url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))));
  return { verifier, challenge };
}

function connectPath(params: Record<string, string>) {
  return `/connect?${new URLSearchParams(params)}`;
}

async function signIn(db: Db, environment = env(db), jwt?: string | null) {
  const { verifier, challenge } = await pkce();
  const token = jwt === undefined ? await signJwt(claims({ exp: Math.floor(Date.now() / 1000) + 600, iat: undefined, nbf: undefined })) : jwt;
  const response = await call(connectPath({ redirect_uri: REDIRECT, state: "state-123", code_challenge: challenge, code_challenge_method: "S256" }), {
    headers: token ? { "cf-access-jwt-assertion": token } : {},
  }, environment);
  const location = response.headers.get("location");
  return { response, verifier, location: location ? new URL(location) : undefined };
}

function exchange(db: Db, body: unknown, environment = env(db), origin = `chrome-extension://${EXTENSION_ID}`) {
  return call("/v1/connect/token", { method: "POST", headers: { "content-type": "application/json", origin }, body: JSON.stringify(body) }, environment);
}

describe("sign in to connect", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", jwksFetch());
    return () => vi.unstubAllGlobals();
  });

  it("does not exist while Access is not configured", async () => {
    const db = new Db();
    for (const unset of [{ ACCESS_TEAM_DOMAIN: undefined }, { ACCESS_AUD: undefined }, { ACCESS_TEAM_DOMAIN: "", ACCESS_AUD: "" }]) {
      const environment = env(db, unset);
      const notFound = await call("/no/such/path", {}, environment);
      for (const response of [
        (await signIn(db, environment)).response,
        await call("/v1/connect", {}, environment),
        await exchange(db, { code: "x".repeat(43), code_verifier: "y".repeat(43), redirect_uri: REDIRECT }, environment),
      ]) {
        expect(response.status).toBe(404);
        expect(await response.text()).toBe(await notFound.clone().text());
      }
    }
    expect(db.codes.size).toBe(0);
    expect(db.tokens.size).toBe(0);
  });

  it("tells a client that sign-in is available", async () => {
    const response = await call("/v1/connect", { headers: { origin: `chrome-extension://${EXTENSION_ID}` } }, env(new Db()));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ login: { path: "/connect" } });
    expect(response.headers.get("access-control-allow-origin")).toBe(`chrome-extension://${EXTENSION_ID}`);
  });

  it("issues a read/write token through code + PKCE, with the token never in a URL", async () => {
    const db = new Db();
    const { response, verifier, location } = await signIn(db);

    expect(response.status).toBe(302);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(`${location!.origin}${location!.pathname}`).toBe(REDIRECT);
    expect([...location!.searchParams.keys()].sort()).toEqual(["code", "state"]);
    expect(location!.searchParams.get("state")).toBe("state-123");
    const code = location!.searchParams.get("code")!;
    expect(location!.toString()).not.toContain("ctx_");
    // Only a hash of the code is stored.
    expect([...db.codes.keys()]).not.toContain(code);
    expect(db.tokens.size).toBe(0);

    const issued = await exchange(db, { code, code_verifier: verifier, redirect_uri: REDIRECT });
    expect(issued.status).toBe(201);
    expect(issued.headers.get("cache-control")).toBe("no-store");
    const body = await issued.json() as { token: string; tokenId: string; name: string };
    expect(body.token).toMatch(/^ctx_[A-Za-z0-9_-]{43}$/);

    const [row] = [...db.tokens.values()];
    expect(row).toMatchObject({ id: body.tokenId, token_hash: await hashToken(body.token), can_read: 1, can_write: 1, can_delete: 0, revoked_at: null });
    expect(row.name).toMatch(/^access:owner@example\.com \d{4}-\d{2}-\d{2}T/);
    expect(JSON.stringify([...db.tokens.values()])).not.toContain(body.token);

    // The token works like any other device token, and cannot delete.
    const read = await call("/v1/records?limit=1", { headers: { authorization: `Bearer ${body.token}` } }, env(db));
    expect(read.status).toBe(200);
    const remove = await call("/v1/records/01983f0d-7b32-7b4d-8d5b-8ff24c3b1001", { method: "DELETE", headers: { authorization: `Bearer ${body.token}` } }, env(db));
    expect(remove.status).toBe(403);
  });

  it("never issues a code without a valid Access token", async () => {
    const db = new Db();
    const seconds = Math.floor(Date.now() / 1000);
    const cases: Array<[string, string | null]> = [
      ["no header", null],
      ["wrong signature", await signJwt(claims({ exp: seconds + 600 }), { key: otherKey, header: { kid: accessKey.jwk.kid } })],
      ["expired", await signJwt(claims({ exp: seconds - 5 }))],
      ["wrong audience", await signJwt(claims({ exp: seconds + 600, aud: ["another-application"] }))],
      ["wrong issuer", await signJwt(claims({ exp: seconds + 600, iss: "https://other-team.cloudflareaccess.com" }))],
    ];
    for (const [name, jwt] of cases) {
      const { response, location } = await signIn(db, env(db), jwt);
      expect(response.status, name).toBe(302);
      expect(location!.searchParams.get("error"), name).toBe("access_denied");
      expect(location!.searchParams.get("state"), name).toBe("state-123");
      expect(location!.searchParams.has("code"), name).toBe(false);
    }
    expect(db.codes.size).toBe(0);
  });

  it("applies the optional email allow-list on top of the Access policy", async () => {
    const db = new Db();
    const denied = await signIn(db, env(db, { ACCESS_ALLOWED_EMAILS: "someone-else@example.com" }));
    expect(denied.location!.searchParams.get("error")).toBe("email_not_allowed");
    expect(db.codes.size).toBe(0);
    const allowed = await signIn(db, env(db, { ACCESS_ALLOWED_EMAILS: "someone-else@example.com, owner@example.com" }));
    expect(allowed.location!.searchParams.has("code")).toBe(true);
  });

  it("only ever redirects to an allowed extension's callback address", async () => {
    const db = new Db();
    const environment = env(db);
    for (const value of [
      REDIRECT,
      `https://${EXTENSION_ID}.chromiumapp.org/`,
    ]) expect(isAllowedRedirectUri(value, environment), value).toBe(true);
    for (const value of [
      null,
      "",
      "https://attacker.example/connect",
      "https://ponmlkjihgfedcbaponmlkjihgfedcba.chromiumapp.org/connect", // an extension that is not allowed
      `http://${EXTENSION_ID}.chromiumapp.org/connect`,
      `https://${EXTENSION_ID}.chromiumapp.org.attacker.example/connect`,
      `https://${EXTENSION_ID}.chromiumapp.org@attacker.example/connect`,
      `https://attacker.example/${EXTENSION_ID}.chromiumapp.org`,
      `https://${EXTENSION_ID}.chromiumapp.org:8443/connect`,
      `https://${EXTENSION_ID}.chromiumapp.org/connect?next=https://attacker.example`,
      `https://${EXTENSION_ID}.chromiumapp.org/connect#fragment`,
      `chrome-extension://${EXTENSION_ID}/connect`,
      "javascript:alert(1)",
    ]) {
      expect(isAllowedRedirectUri(value, environment), String(value)).toBe(false);
      if (value === null) continue;
      const { challenge } = await pkce();
      const jwt = await signJwt(claims({ exp: Math.floor(Date.now() / 1000) + 600 }));
      const response = await call(connectPath({ redirect_uri: value, state: "s", code_challenge: challenge, code_challenge_method: "S256" }), { headers: { "cf-access-jwt-assertion": jwt } }, environment);
      expect(response.status, value).toBe(400);
      expect(response.headers.get("location"), value).toBeNull();
    }
    // With no extension origin configured, nothing is allowed.
    expect(isAllowedRedirectUri(REDIRECT, env(db, { ALLOWED_ORIGINS: "" }))).toBe(false);
    expect(isAllowedRedirectUri(REDIRECT, env(db, { ALLOWED_ORIGINS: "https://app.example.com" }))).toBe(false);
    expect(db.codes.size).toBe(0);
  });

  it("requires state and an S256 challenge", async () => {
    const db = new Db();
    const jwt = await signJwt(claims({ exp: Math.floor(Date.now() / 1000) + 600 }));
    const headers = { "cf-access-jwt-assertion": jwt };
    const { challenge } = await pkce();
    const noState = await call(connectPath({ redirect_uri: REDIRECT, code_challenge: challenge, code_challenge_method: "S256" }), { headers }, env(db));
    expect(noState.status).toBe(400);
    const badChallenges: Array<Record<string, string>> = [{ code_challenge_method: "S256" }, { code_challenge: challenge, code_challenge_method: "plain" }, { code_challenge: "short", code_challenge_method: "S256" }];
    for (const params of badChallenges) {
      const response = await call(connectPath({ redirect_uri: REDIRECT, state: "s", ...params }), { headers }, env(db));
      expect(new URL(response.headers.get("location")!).searchParams.get("error")).toBe("invalid_request");
    }
    expect(db.codes.size).toBe(0);
  });

  it("accepts a code exactly once", async () => {
    const db = new Db();
    const { verifier, location } = await signIn(db);
    const body = { code: location!.searchParams.get("code")!, code_verifier: verifier, redirect_uri: REDIRECT };

    expect((await exchange(db, body)).status).toBe(201);
    const replay = await exchange(db, body);
    expect(replay.status).toBe(400);
    expect(await replay.json()).toEqual({ error: "code is invalid, expired, or already used" });
    expect(db.tokens.size).toBe(1);
  });

  it("rejects a wrong verifier and burns the code", async () => {
    const db = new Db();
    const { verifier, location } = await signIn(db);
    const code = location!.searchParams.get("code")!;
    const wrong = await exchange(db, { code, code_verifier: (await pkce()).verifier, redirect_uri: REDIRECT });
    expect(wrong.status).toBe(400);
    expect(await wrong.json()).toEqual({ error: "code_verifier does not match the sign-in request" });
    // Even the right verifier is too late now.
    expect((await exchange(db, { code, code_verifier: verifier, redirect_uri: REDIRECT })).status).toBe(400);
    expect(db.tokens.size).toBe(0);
  });

  it("rejects an expired code, an unknown code, and a different redirect_uri", async () => {
    const db = new Db();
    const first = await signIn(db);
    for (const row of db.codes.values()) row.expires_at = new Date(Date.now() - 1000).toISOString();
    expect((await exchange(db, { code: first.location!.searchParams.get("code")!, code_verifier: first.verifier, redirect_uri: REDIRECT })).status).toBe(400);

    expect((await exchange(db, { code: b64url(crypto.getRandomValues(new Uint8Array(32))), code_verifier: first.verifier, redirect_uri: REDIRECT })).status).toBe(400);

    const second = await signIn(db);
    const other = await exchange(db, { code: second.location!.searchParams.get("code")!, code_verifier: second.verifier, redirect_uri: `https://${EXTENSION_ID}.chromiumapp.org/other` });
    expect(await other.json()).toEqual({ error: "redirect_uri does not match the sign-in request" });
    expect(db.tokens.size).toBe(0);
  });

  it("keeps codes short-lived and clears expired ones", async () => {
    const db = new Db();
    await signIn(db);
    const [row] = [...db.codes.values()];
    expect(Date.parse(row.expires_at) - Date.parse(row.created_at)).toBe(CONNECT_CODE_TTL_MS);
    expect(CONNECT_CODE_TTL_MS).toBeLessThanOrEqual(5 * 60 * 1000);
    row.expires_at = new Date(Date.now() - 1000).toISOString();
    await signIn(db);
    expect(db.codes.size).toBe(1);
    expect(db.codes.has(row.code_hash)).toBe(false);
  });

  it("applies the origin allow-list, CORS and rate limit to the exchange", async () => {
    const db = new Db();
    const { verifier, location } = await signIn(db);
    const body = { code: location!.searchParams.get("code")!, code_verifier: verifier, redirect_uri: REDIRECT };

    const foreign = await exchange(db, body, env(db), "https://attacker.example");
    expect(foreign.status).toBe(403);
    const limited = await exchange(db, body, env(db, { RATE_LIMIT_POST: { limit: async () => ({ success: false }) } }));
    expect(limited.status).toBe(429);
    const preflight = await call("/v1/connect/token", { method: "OPTIONS", headers: { origin: `chrome-extension://${EXTENSION_ID}` } }, env(db));
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get("access-control-allow-methods")).toContain("POST");
    const malformed = await exchange(db, { code: "nope", code_verifier: verifier, redirect_uri: REDIRECT });
    expect(malformed.status).toBe(400);

    // None of the rejected attempts consumed the code.
    expect((await exchange(db, body)).status).toBe(201);
  });
});

describe("a sign-in token revoking itself", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", jwksFetch());
    return () => vi.unstubAllGlobals();
  });

  it("revokes only itself", async () => {
    const db = new Db();
    const { verifier, location } = await signIn(db);
    const { token } = await (await exchange(db, { code: location!.searchParams.get("code")!, code_verifier: verifier, redirect_uri: REDIRECT })).json() as { token: string };
    const headers = { authorization: `Bearer ${token}` };

    const revoked = await call("/v1/tokens/current", { method: "DELETE", headers }, env(db));
    expect(revoked.status).toBe(204);
    expect([...db.tokens.values()][0].revoked_at).not.toBeNull();
    expect((await call("/v1/records?limit=1", { headers }, env(db))).status).toBe(401);
    expect((await call("/v1/tokens/current", { method: "DELETE", headers }, env(db))).status).toBe(401);
  });

  it("does not let a CLI-issued token revoke itself, and needs a token at all", async () => {
    const db = new Db();
    const cliToken = `ctx_${"C".repeat(43)}`;
    db.tokens.set("cli", { id: "cli", name: "desktop", token_hash: await hashToken(cliToken), can_read: 1, can_write: 1, can_delete: 1, created_at: "2026-08-05T00:00:00.000Z", revoked_at: null });

    const refused = await call("/v1/tokens/current", { method: "DELETE", headers: { authorization: `Bearer ${cliToken}` } }, env(db));
    expect(refused.status).toBe(403);
    expect(db.tokens.get("cli")!.revoked_at).toBeNull();
    expect((await call("/v1/tokens/current", { method: "DELETE" }, env(db))).status).toBe(401);
  });
});
