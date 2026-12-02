// Verification of the JWT that Cloudflare Access attaches to a request after
// the user has signed in. The Worker treats this check as the only gate: it
// never assumes that a request reached it through Access.

export type AccessEnv = {
  /** Team domain, e.g. https://<team-name>.cloudflareaccess.com */
  ACCESS_TEAM_DOMAIN?: string;
  /** Application Audience (AUD) tag of the Access application that protects /connect. */
  ACCESS_AUD?: string;
  /** Optional comma-separated allow-list, checked in addition to the Access policy. */
  ACCESS_ALLOWED_EMAILS?: string;
};

export type AccessConfig = {
  /** Origin without a trailing slash; also the expected `iss` claim. */
  teamDomain: string;
  audience: string;
  allowedEmails?: Set<string>;
};

export type AccessIdentity = { email: string; subject?: string };

export type AccessFailure =
  | "missing_token"
  | "malformed_token"
  | "unsupported_algorithm"
  | "unknown_key"
  | "keys_unavailable"
  | "bad_signature"
  | "wrong_issuer"
  | "wrong_audience"
  | "expired"
  | "not_yet_valid"
  | "missing_email"
  | "email_not_allowed";

export class AccessError extends Error {
  constructor(public readonly reason: AccessFailure) {
    super(reason);
    this.name = "AccessError";
  }
}

export const ACCESS_JWT_HEADER = "cf-access-jwt-assertion";
const CLOCK_SKEW_SECONDS = 60;
const JWKS_TTL_MS = 60 * 60 * 1000;
const JWKS_MIN_REFETCH_MS = 30 * 1000;
const JWKS_TIMEOUT_MS = 5000;

function isLoopback(hostname: string): boolean {
  return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "[::1]";
}

/**
 * Reads the Access settings. Anything missing or unusable yields `undefined`,
 * which disables sign-in altogether: a half-configured Worker must not issue
 * tokens.
 */
export function accessConfig(env: AccessEnv): AccessConfig | undefined {
  const rawDomain = env.ACCESS_TEAM_DOMAIN?.trim();
  const audience = env.ACCESS_AUD?.trim();
  if (!rawDomain || !audience) return undefined;
  let url: URL;
  try {
    url = new URL(/^https?:\/\//i.test(rawDomain) ? rawDomain : `https://${rawDomain}`);
  } catch {
    return undefined;
  }
  // Plain http is accepted only for a local test issuer.
  if (url.protocol !== "https:" && !(url.protocol === "http:" && isLoopback(url.hostname))) return undefined;
  if (url.username || url.password || url.search || url.hash || url.pathname.replace(/\/+$/, "") !== "") return undefined;
  const emails = (env.ACCESS_ALLOWED_EMAILS ?? "").split(",").map((email) => email.trim().toLowerCase()).filter(Boolean);
  return { teamDomain: url.origin, audience, ...(emails.length > 0 ? { allowedEmails: new Set(emails) } : {}) };
}

type CachedKeys = { keys: Map<string, CryptoKey>; fetchedAt: number };
const keyCache = new Map<string, CachedKeys>();

/** Test hook: forget fetched signing keys. */
export function clearAccessKeyCache(): void {
  keyCache.clear();
}

function base64UrlToBytes(value: string): Uint8Array {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) throw new AccessError("malformed_token");
  const base64 = value.replaceAll("-", "+").replaceAll("_", "/");
  const binary = atob(base64 + "=".repeat((4 - (base64.length % 4)) % 4));
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

function decodeJson(part: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(new TextDecoder().decode(base64UrlToBytes(part)));
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("not an object");
    return parsed as Record<string, unknown>;
  } catch {
    throw new AccessError("malformed_token");
  }
}

async function fetchKeys(config: AccessConfig, fetchImpl: typeof fetch): Promise<Map<string, CryptoKey>> {
  let body: unknown;
  try {
    const response = await fetchImpl(`${config.teamDomain}/cdn-cgi/access/certs`, { signal: AbortSignal.timeout(JWKS_TIMEOUT_MS) });
    if (!response.ok) throw new Error(`status ${response.status}`);
    body = await response.json();
  } catch {
    throw new AccessError("keys_unavailable");
  }
  const list = (body as { keys?: unknown } | null)?.keys;
  if (!Array.isArray(list)) throw new AccessError("keys_unavailable");
  const keys = new Map<string, CryptoKey>();
  for (const jwk of list as Array<Record<string, unknown>>) {
    if (typeof jwk?.kid !== "string" || jwk.kty !== "RSA") continue;
    try {
      keys.set(jwk.kid, await crypto.subtle.importKey("jwk", { kty: "RSA", n: jwk.n as string, e: jwk.e as string, alg: "RS256", ext: true }, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]));
    } catch {
      // Skip a key this runtime cannot import; the others may still match.
    }
  }
  return keys;
}

async function signingKey(kid: string, config: AccessConfig, fetchImpl: typeof fetch, now: number): Promise<CryptoKey> {
  const cached = keyCache.get(config.teamDomain);
  const fresh = cached && now - cached.fetchedAt < JWKS_TTL_MS;
  if (fresh && cached.keys.has(kid)) return cached.keys.get(kid)!;
  // Access rotates its keys, so an unknown key id triggers one refetch, but
  // not more often than every 30 seconds however many bad tokens arrive.
  if (!cached || !fresh || now - cached.fetchedAt >= JWKS_MIN_REFETCH_MS) {
    const keys = await fetchKeys(config, fetchImpl);
    keyCache.set(config.teamDomain, { keys, fetchedAt: now });
    const key = keys.get(kid);
    if (key) return key;
  }
  throw new AccessError("unknown_key");
}

export type VerifyOptions = { fetchImpl?: typeof fetch; now?: () => number };

/**
 * Verifies an Access application token: RS256 signature against the team's
 * published keys, issuer, audience, validity window, and the signed-in email.
 * Throws AccessError for anything else; there is no partially valid result.
 */
export async function verifyAccessJwt(token: string | null | undefined, config: AccessConfig, options: VerifyOptions = {}): Promise<AccessIdentity> {
  if (!token) throw new AccessError("missing_token");
  const now = (options.now ?? Date.now)();
  const parts = token.split(".");
  if (parts.length !== 3) throw new AccessError("malformed_token");
  const header = decodeJson(parts[0]);
  const claims = decodeJson(parts[1]);
  // Never let the token choose its own algorithm ("none", HS256 with the public key, …).
  if (header.alg !== "RS256") throw new AccessError("unsupported_algorithm");
  if (typeof header.kid !== "string" || header.kid === "") throw new AccessError("malformed_token");

  const key = await signingKey(header.kid, config, options.fetchImpl ?? fetch, now);
  const signed = new TextEncoder().encode(`${parts[0]}.${parts[1]}`);
  const valid = await crypto.subtle.verify({ name: "RSASSA-PKCS1-v1_5" }, key, base64UrlToBytes(parts[2]), signed);
  if (!valid) throw new AccessError("bad_signature");

  if (claims.iss !== config.teamDomain) throw new AccessError("wrong_issuer");
  const audiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (!audiences.includes(config.audience)) throw new AccessError("wrong_audience");
  const seconds = now / 1000;
  if (typeof claims.exp !== "number" || claims.exp <= seconds) throw new AccessError("expired");
  if (typeof claims.nbf === "number" && claims.nbf > seconds + CLOCK_SKEW_SECONDS) throw new AccessError("not_yet_valid");
  if (typeof claims.iat === "number" && claims.iat > seconds + CLOCK_SKEW_SECONDS) throw new AccessError("not_yet_valid");

  // Service tokens carry no email. Connecting is for a signed-in person only.
  const email = typeof claims.email === "string" ? claims.email.trim().toLowerCase() : "";
  if (!email) throw new AccessError("missing_email");
  if (config.allowedEmails && !config.allowedEmails.has(email)) throw new AccessError("email_not_allowed");
  return { email, ...(typeof claims.sub === "string" && claims.sub ? { subject: claims.sub } : {}) };
}
