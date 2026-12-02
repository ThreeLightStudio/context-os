// "Sign in to connect": Cloudflare Access authenticates the browser, this
// Worker verifies the Access JWT itself, and the extension receives a device
// token without the token ever appearing in a URL.
//
//   GET    /v1/connect        outside Access  is sign-in available? (404 when not configured)
//   GET    /connect           behind Access   verify JWT, redirect back with a one-time code
//   POST   /v1/connect/token  outside Access  code + PKCE verifier -> device token
//   DELETE /v1/tokens/current outside Access  a sign-in token revokes itself

import { ACCESS_JWT_HEADER, AccessError, accessConfig, verifyAccessJwt, type AccessEnv, type VerifyOptions } from "./access";
import { authenticate, generateToken } from "./auth";
import { ValidationError } from "./record";

export const CONNECT_CODE_TTL_MS = 2 * 60 * 1000;
/** Tokens issued by this flow are named so that `token:list` shows where they came from. */
export const ACCESS_TOKEN_NAME_PREFIX = "access:";
const MAX_TOKEN_NAME_BYTES = 128;
const MAX_STATE_LENGTH = 256;
const pkcePattern = /^[A-Za-z0-9_-]{43}$/;
const codePattern = /^[A-Za-z0-9_-]{43}$/;
const statePattern = /^[A-Za-z0-9_-]+$/;
const extensionOriginPattern = /^chrome-extension:\/\/([a-p]{32})$/;
const encoder = new TextEncoder();

export type ConnectEnv = AccessEnv & { DB: D1Database; ALLOWED_ORIGINS?: string };

type CodeRow = { code_hash: string; code_challenge: string; redirect_uri: string; email: string; expires_at: string; used_at: string | null };

function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

async function sha256(value: string): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(value)));
}

async function sha256Hex(value: string): Promise<string> {
  return [...await sha256(value)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function sameString(left: string, right: string): boolean {
  if (left.length !== right.length) return false;
  let difference = 0;
  for (let index = 0; index < left.length; index += 1) difference |= left.charCodeAt(index) ^ right.charCodeAt(index);
  return difference === 0;
}

/** Extension IDs this Worker already trusts for API calls. */
function allowedExtensionIds(env: ConnectEnv): Set<string> {
  const ids = new Set<string>();
  for (const origin of (env.ALLOWED_ORIGINS ?? "").split(",")) {
    const id = extensionOriginPattern.exec(origin.trim())?.[1];
    if (id) ids.add(id);
  }
  return ids;
}

/**
 * The only place a browser may be sent back to: the identity-API callback
 * address of an allowed extension, `https://<extension id>.chromiumapp.org/…`.
 * Chrome intercepts that address inside launchWebAuthFlow; it is never loaded
 * from the network, and nothing else is accepted, so this is not an open redirect.
 */
export function isAllowedRedirectUri(value: string | null, env: ConnectEnv): value is string {
  if (!value || value.length > 512) return false;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.protocol !== "https:" || url.port || url.username || url.password || url.search || url.hash) return false;
  const id = /^([a-p]{32})\.chromiumapp\.org$/.exec(url.hostname)?.[1];
  // Compare the re-serialized form too, so odd encodings cannot smuggle a second host.
  return id !== undefined && allowedExtensionIds(env).has(id) && url.toString() === value;
}

function redirect(redirectUri: string, params: Record<string, string>): Response {
  const location = new URL(redirectUri);
  for (const [key, value] of Object.entries(params)) location.searchParams.set(key, value);
  return new Response(null, { status: 302, headers: { location: location.toString(), "cache-control": "no-store", "referrer-policy": "no-referrer" } });
}

function plain(status: number, message: string): Response {
  return new Response(message, { status, headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff", "referrer-policy": "no-referrer" } });
}

function tokenName(email: string, createdAt: string): string {
  const suffix = ` ${createdAt}`;
  let name = `${ACCESS_TOKEN_NAME_PREFIX}${email}`;
  while (encoder.encode(name + suffix).byteLength > MAX_TOKEN_NAME_BYTES) name = name.slice(0, -1);
  return name + suffix;
}

/** GET /v1/connect — lets a client ask, before opening a sign-in window, whether sign-in exists here. */
export function describeConnect(env: ConnectEnv): { login: { path: string } } | undefined {
  return accessConfig(env) ? { login: { path: "/connect" } } : undefined;
}

/**
 * GET /connect. Returns `undefined` when sign-in is not configured so the
 * caller answers exactly as it does for a path that does not exist.
 */
export async function startConnect(request: Request, url: URL, env: ConnectEnv, options: VerifyOptions = {}): Promise<Response | undefined> {
  const config = accessConfig(env);
  if (!config) return undefined;

  // Until the return address is known to be ours, nothing is redirected anywhere.
  const redirectUri = url.searchParams.get("redirect_uri");
  if (!isAllowedRedirectUri(redirectUri, env)) return plain(400, "redirect_uri is not an allowed extension callback address");
  const state = url.searchParams.get("state") ?? "";
  if (!state || state.length > MAX_STATE_LENGTH || !statePattern.test(state)) return plain(400, "state is missing or malformed");

  const challenge = url.searchParams.get("code_challenge") ?? "";
  if (url.searchParams.get("code_challenge_method") !== "S256" || !pkcePattern.test(challenge)) {
    return redirect(redirectUri, { error: "invalid_request", state });
  }

  let email: string;
  try {
    ({ email } = await verifyAccessJwt(request.headers.get(ACCESS_JWT_HEADER), config, options));
  } catch (cause) {
    if (!(cause instanceof AccessError)) throw cause;
    // The reason is logged for the operator; the browser only learns the category.
    console.warn(JSON.stringify({ event: "connect_denied", reason: cause.reason }));
    return redirect(redirectUri, { error: cause.reason === "email_not_allowed" ? "email_not_allowed" : "access_denied", state });
  }

  const now = (options.now ?? Date.now)();
  const code = toBase64Url(crypto.getRandomValues(new Uint8Array(32)));
  await env.DB.prepare("DELETE FROM connect_codes WHERE expires_at <= ?").bind(new Date(now).toISOString()).run();
  await env.DB.prepare("INSERT INTO connect_codes (code_hash, code_challenge, redirect_uri, email, created_at, expires_at, used_at) VALUES (?, ?, ?, ?, ?, ?, NULL)")
    .bind(await sha256Hex(code), challenge, redirectUri, email, new Date(now).toISOString(), new Date(now + CONNECT_CODE_TTL_MS).toISOString()).run();
  return redirect(redirectUri, { code, state });
}

export type ExchangeResult = { token: string; tokenId: string; name: string };

/**
 * POST /v1/connect/token. A code works once: it is marked used before
 * anything else is checked, so a wrong verifier or a replay cannot be retried.
 */
export async function exchangeConnectCode(input: unknown, env: ConnectEnv, options: { now?: () => number } = {}): Promise<ExchangeResult | undefined> {
  if (!accessConfig(env)) return undefined;
  const body = input as { code?: unknown; code_verifier?: unknown; redirect_uri?: unknown } | null;
  if (body === null || typeof body !== "object" || Array.isArray(body)) throw new ValidationError("payload must be an object");
  const { code, code_verifier: verifier, redirect_uri: redirectUri } = body;
  if (typeof code !== "string" || !codePattern.test(code)) throw new ValidationError("code is malformed");
  if (typeof verifier !== "string" || !pkcePattern.test(verifier)) throw new ValidationError("code_verifier is malformed");
  if (typeof redirectUri !== "string") throw new ValidationError("redirect_uri is required");

  const now = new Date((options.now ?? Date.now)()).toISOString();
  const codeHash = await sha256Hex(code);
  const claimed = await env.DB.prepare("UPDATE connect_codes SET used_at = ? WHERE code_hash = ? AND used_at IS NULL AND expires_at > ?").bind(now, codeHash, now).run();
  if ((claimed.meta.changes ?? 0) !== 1) throw new ConnectError("code is invalid, expired, or already used");
  const row = await env.DB.prepare("SELECT code_hash, code_challenge, redirect_uri, email, expires_at, used_at FROM connect_codes WHERE code_hash = ?").bind(codeHash).first<CodeRow>();
  if (!row) throw new ConnectError("code is invalid, expired, or already used");
  if (!sameString(row.redirect_uri, redirectUri) || !isAllowedRedirectUri(redirectUri, env)) throw new ConnectError("redirect_uri does not match the sign-in request");
  if (!sameString(toBase64Url(await sha256(verifier)), row.code_challenge)) throw new ConnectError("code_verifier does not match the sign-in request");

  const { token, tokenHash } = await generateToken();
  const tokenId = crypto.randomUUID();
  const name = tokenName(row.email, now);
  // Read and write only: what the extension uses. Deleting records stays a CLI-issued capability.
  await env.DB.prepare("INSERT INTO api_tokens (id, name, token_hash, can_read, can_write, can_delete, created_at, revoked_at) VALUES (?, ?, ?, 1, 1, 0, ?, NULL)")
    .bind(tokenId, name, tokenHash, now).run();
  return { token, tokenId, name };
}

export class ConnectError extends Error {}

/**
 * DELETE /v1/tokens/current. Only tokens this flow issued may revoke
 * themselves; a CLI-issued token may be shared with other clients and is
 * revoked with `token:revoke`.
 */
export async function revokeCurrentToken(request: Request, env: ConnectEnv): Promise<"revoked" | "unauthenticated" | "not_allowed"> {
  const token = await authenticate(request, env.DB);
  if (!token) return "unauthenticated";
  if (!token.name.startsWith(ACCESS_TOKEN_NAME_PREFIX)) return "not_allowed";
  await env.DB.prepare("UPDATE api_tokens SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL").bind(new Date().toISOString(), token.id).run();
  return "revoked";
}
