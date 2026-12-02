# Context Server

The Context OS server: a Cloudflare Worker and D1 database for immutable, small text captures. It is the optional sync target of the Context Shelf Chrome extension, which saves every memo on the device first, and the source the MCP adapter reads from. Records are attached to the page that was in view and can be looked up by that page's normalized URL.

This package lives at `apps/server-context` in the Context OS monorepo. Run
commands from this directory or use the equivalent root-level
`pnpm --filter server-context ...` command.

For the local Worker/D1 setup, the Cloudflare D1 deployment walkthrough, and
the steps for upgrading an existing deployment, see [`docs/setup-modes.md`](../../docs/setup-modes.md).

## Read this first

This repository is the server only. The Worker owns the API and D1 is the source of truth for records; GitHub stores code and migrations, not captured data or raw tokens.

For a returning agent, inspect these files first:

- `src/index.ts`: routes, authentication, CORS, security headers, and rate-limit bindings
- `src/auth.ts`: token format, hashing, and scope checks
- `src/access.ts`, `src/connect.ts`: Cloudflare Access JWT verification and the sign-in-to-connect flow
- `src/record.ts`: capture validation and size limits
- `src/normalizeUrl.ts`: the page identity used to attach memos to what was being viewed
- `migrations/`: D1 schema changes, applied in filename order
- `scripts/manage-tokens.mjs`: local-only token creation, listing, and revocation

Local commands use `--local` or no target flag. Commands that use `--remote`, `db:migrate:remote`, or `run deploy` affect Cloudflare and require an explicit deployment decision. Never commit `.dev.vars`, `.env`, raw tokens, or captured data.

## Data model

`records` is append-only during normal capture. An authorized token with the `delete` scope can permanently remove a record. The table deliberately has only five fixed columns: `id`, `recorded_at`, `received_at`, `schema_version`, and `data` (JSON text). The JSON document stores client-specific metadata, while the columns support identity, ordering, and schema interpretation.

The initial API accepts only `capture` records. Empty optional values are removed before storage. Attachments, HTML, DOM/page content, screenshots, and arbitrary metadata are rejected. A JSON request is limited to 128KB; capture text is limited to 32KB.

## Setup

```sh
cp wrangler.jsonc.example wrangler.jsonc
pnpm install
pnpm db:migrate:local
pnpm token:create -- --local --name local --read --write
pnpm dev
```

This runs the Worker at the address Wrangler prints and creates a local D1 database under `.wrangler`.

The token command prints the raw token and a connection string once. Keep both outside the repository. Run it once per local database; repeated runs create additional tokens.

### Connection string

Clients connect with one line that joins the server address and a token:

```text
<server address>#<token>        e.g. https://context.example.com#ctx_<token>
```

Paste it into the server address field of the Context Shelf settings; a line containing `#` connects immediately. This is the way to connect to a local server or one without [sign-in](#sign-in-to-connect-cloudflare-access). The extension has no separate address and token fields.

- The address is the `http`/`https` URL clients use to reach the Worker (a path prefix is allowed; credentials, a query, and a trailing slash are not). The token is exactly what `token:create` printed: `ctx_` followed by 43 URL-safe characters. Clients reject anything else instead of guessing.
- The format carries nothing else, so a line can be written by hand from an address and a token you already hold. Existing tokens stay valid; nothing about tokens, the `api_tokens` table, or authentication changed.
- `token:create` prints the line when it knows the address: `--url <server address>`, else the `CONTEXT_SERVER_URL` environment variable, else `http://127.0.0.1:17001` for a `--local` token. A deployed Worker's address is not recorded anywhere the script can read, so a `--remote` token without `--url` prints the token alone and how to build the line.
- A connection string contains the token. Treat it exactly like one: it is printed once, never logged or written to a file by the script, and must not be committed or pasted into documentation.

The token goes after `#` because a URL fragment is never sent to a server, should the line ever be opened as a link by mistake.

For local Chrome extension testing, copy `.dev.vars.example` to `.dev.vars`. It allows the Context Shelf origin `chrome-extension://khnemlddgmpikkldkjnicigkfgpfmakb`; the extension ID is pinned by the public `key` in `apps/client-chrome/public/manifest.json`, so it is the same for every unpacked install. `.dev.vars` is ignored by Git. Native clients and command-line requests do not send an `Origin` header and do not need this setting.

## API

### Create a capture

```sh
curl -X POST http://localhost:17001/v1/records \
  -H 'content-type: application/json' \
  -H 'authorization: Bearer ctx_<token>' \
  --data '{
    "id":"01983f0d-7b32-7b4d-8d5b-8ff24c3b1001",
    "recordedAt":"2026-07-25T09:00:00.000+09:00",
    "data":{"kind":"capture","content":"서버 구조를 시작한다.","source":{"client":"desktop"}}
  }'
```

The client creates the UUID. Repeating the exact same request returns `200` with `idempotent: true`; reusing the ID with different content returns `409`.

`GET /v1/records?limit=50&cursor=<cursor>` lists newest records first by the actual instant represented by `recordedAt`. `limit` is 1–100; the opaque cursor is returned as `nextCursor`. `GET /v1/records/:id` returns `{ "record": ... }` for one record and requires `read` scope. Add an encoded `url` query parameter to return only the captures attached to that page. The Worker normalizes the parameter (see below) and returns records whose `context.browser.normalizedUrl` equals it, so `…/watch?v=ID&t=30s`, `youtu.be/ID`, and the same article with `utm_*` parameters all return the same memos. Records stored before `normalizedUrl` existed are still returned when their raw `context.browser.url` equals the requested URL or its normalized form; other address variants of such records need a backfill. The filter never matches by domain or origin.

#### URL normalization

`src/normalizeUrl.ts` defines the page identity (the Chrome extension carries a byte-identical copy, enforced by `pnpm test:repo`):

- any address of one YouTube video (`watch`, `youtu.be`, `shorts`, `embed`, `live`; `t`, `si`, `list`, `feature` …) → `https://www.youtube.com/watch?v=<id>`
- tracking parameters (`utm_*`, `fbclid`, `gclid`, `msclkid`, `igshid`, …) are removed and the remaining parameters sorted
- the fragment is removed, except hash routes (`#/…`, `#!…`)
- a leading `www.`, a trailing slash, and credentials are removed

The value is computed once, when the record is stored. Changing a rule does not rewrite existing records.

`DELETE /v1/records/:id` permanently removes one record and returns `204`; it returns `404` if the record does not exist. It requires a token with the `delete` scope.

The API allows cross-origin `GET`, `POST`, and preflight `OPTIONS` for configured browser origins so a Chrome extension can use the same endpoint.

Every API request except an allowed CORS preflight requires a device token:

```http
Authorization: Bearer ctx_<token>
```

Tokens are stored only as SHA-256 hashes in D1. `POST` requires the `write` scope, `GET` requires `read`, and `DELETE` requires `delete`. A `401` means the token is missing, invalid, or revoked; `403` means the token does not have the required scope. Record responses are marked `Cache-Control: no-store`.

The browser allow-list is configured with the comma-separated `ALLOWED_ORIGINS` variable. Register exact Chrome extension origins; Context Shelf's pinned origin is `chrome-extension://khnemlddgmpikkldkjnicigkfgpfmakb`; native clients do not need a CORS origin.

## Sign in to connect (Cloudflare Access)

Instead of creating a token with the CLI and pasting it, the extension can sign in: the user enters the server address, a Cloudflare Access sign-in window opens, and the Worker issues a device token to the extension. It is optional and **disabled until configured**; the connection string keeps working either way.

### Flow

| Step | Request | Behind Access? |
| --- | --- | --- |
| 1 | `GET /v1/connect` → `200 {"login":{"path":"/connect"}}`, or `404` when sign-in is not configured | No |
| 2 | Browser window: `GET /connect?redirect_uri=…&state=…&code_challenge=…&code_challenge_method=S256` | **Yes** |
| 3 | `302` to `redirect_uri?code=…&state=…` (or `?error=access_denied\|email_not_allowed\|invalid_request&state=…`) | — |
| 4 | `POST /v1/connect/token` with `{"code","code_verifier","redirect_uri"}` → `201 {"token","tokenId","name"}` | No |
| — | `DELETE /v1/tokens/current` (Bearer token) → `204`; a sign-in token revokes itself | No |

- **The Worker is the gate, not Access.** `/connect` verifies the `Cf-Access-Jwt-Assertion` header itself: RS256 signature against `https://<team-name>.cloudflareaccess.com/cdn-cgi/access/certs`, `iss` equal to the team domain, `aud` containing the application's AUD tag, `exp`/`nbf`, and a non-empty `email` (service tokens are refused). A missing header, a failed check, or keys that cannot be fetched never produce a code.
- **Fail closed.** Without both `ACCESS_TEAM_DOMAIN` and `ACCESS_AUD`, steps 1, 2 and 4 answer exactly like a path that does not exist.
- **The token never appears in a URL.** The redirect carries only a one-time code. The code is stored as a SHA-256 hash (`connect_codes`, migration `0005`), lives two minutes, and is marked used before anything else is checked, so a replay or a wrong `code_verifier` cannot be retried. The exchange requires the PKCE verifier that only the extension holds.
- **No open redirect.** `redirect_uri` must be `https://<extension id>.chromiumapp.org/…` for an extension ID listed in `ALLOWED_ORIGINS` (no port, query, fragment, or credentials). Anything else gets a `400` and no redirect.
- **Issued tokens** are ordinary rows in `api_tokens` with `read` and `write` only — never `delete`, which stays a CLI-issued capability. The name is `access:<email> <issued-at>`, so `pnpm token:list` shows where a token came from and `pnpm token:revoke` revokes it like any other. Every sign-in issues a new token.
- **Self-revocation** is limited to tokens whose name starts with `access:`. A CLI-issued token gets `403`, because it may be shared with other clients.
- The exchange and self-revocation use the same origin allow-list, CORS headers, and rate-limit bindings as the record API.

### Variables

| Variable | Value |
| --- | --- |
| `ACCESS_TEAM_DOMAIN` | `https://<team-name>.cloudflareaccess.com` (the `iss` of Access tokens; no trailing slash needed) |
| `ACCESS_AUD` | The application's **Application Audience (AUD) Tag** |
| `ACCESS_ALLOWED_EMAILS` | Optional. Comma-separated emails checked in addition to the Access policy |

Set them as Worker variables (in your private `wrangler.jsonc` or the dashboard). Do not commit real values.

### Cloudflare dashboard setup

The Access application must cover **only** the `/connect` path. `/v1/*` — the record API, the code exchange, and self-revocation — must stay outside Access, because the extension, the MCP adapter and other clients call it with a Bearer token and cannot complete an interactive sign-in.

1. **Use a custom domain for the Worker** (Workers & Pages → your Worker → Settings → Domains & Routes). Cloudflare's documentation describes Access on a `workers.dev` address only as protecting the whole URL, which would also put `/v1/*` behind the sign-in; it does not document a path-scoped application on `workers.dev`. Do not turn on the Worker's `workers.dev` Access option for this. If you declare the domain in `wrangler.jsonc` (`"routes": [{ "pattern": "<your-domain>", "custom_domain": true }]`), also set `"workers_dev": true` when clients still use the `workers.dev` address: a deploy with `routes` turns that address off by default.
2. In **Zero Trust → Access controls → Applications**, choose **Create new application → Self-hosted and private → Add public hostname**, pick the Worker's domain, and set **Path** to `connect`. Leave the path empty only if you intend to protect the whole hostname — you do not.
3. Add an **Access policy** with action **Allow**, rule type **Include**, selector **Emails**, value your own email address. Access applications are deny-by-default, so nobody else passes. Choose a **Session Duration**.
4. Open the application again (**Edit → Additional settings**) and copy the **Application Audience (AUD) Tag**.
5. Put the team domain and the AUD tag into the Worker variables above (in `wrangler.jsonc`; variables set only in the dashboard are replaced by the file's values on the next deploy), apply migration `0005` (`pnpm db:migrate:remote`), and deploy (`pnpm run deploy`).
6. Check from a terminal, without signing in: `curl -i https://<your-domain>/v1/connect` must return `200`, `curl -i https://<your-domain>/v1/records` must return `401` from the Worker (not an Access redirect), and `curl -i 'https://<your-domain>/connect'` must be answered by Access, not by the Worker.
7. In the extension settings, enter `https://<your-domain>` and choose **Sign in to connect**.

Verified against Cloudflare's documentation (December 2026): the header and cookie names, the certs URL and its two rotating keys (rotated every 6 weeks by default), RS256, the `iss`/`aud`/`email` claims, and the dashboard labels above. Confirmed on a real deployment (December 2026, custom domain, one-time PIN sign-in): Access returns the browser to `/connect` with its original query string, and sign-in to connect completes end to end. Sign in through the custom domain; the same Worker's `workers.dev` address is not behind Access, so `/connect` there is refused. Not stated in the pages consulted and not tested: whether a path-scoped application's rule also covers sub-paths, which is why the exchange lives under `/v1/` and not under `/connect/`.

## Manage device tokens

Token management is intentionally local-CLI-only; the public Worker does not expose an admin token API. The default target is the local D1 database. Use `--remote` only after authenticating Wrangler and applying migrations.

```sh
pnpm token:create -- --remote --name desktop --read --write --url https://<worker address>
pnpm token:create -- --remote --name admin --read --write --delete
pnpm token:list -- --remote
pnpm token:revoke -- --remote --id <token-id>
```

The create command prints the raw token once, with its connection string when `--url` (or `CONTEXT_SERVER_URL`) gives the Worker address. Store it in the client or a password manager; it cannot be recovered from D1 after the command exits. Token lifetime is manual: revoke and replace a token when a device is lost or replaced.

Allowed browser metadata is `context.browser.url`, `title`, `selectedText` (the text selected on the page, up to 64KB), and `mediaTimeSeconds` (playback position of the page's video, a number of seconds from 0 to 1,000,000). The Worker adds `context.browser.normalizedUrl` itself whenever `url` is present; a client may send the field but its value is ignored and replaced. Desktop metadata is `activeApplication` and `windowTitle`; mobile metadata is `sharedUrl`, `sharedTitle`, and `captureSurface`.

MCP-created records may also include `contextId`, `revision`, and `previousRecordId`; these fields describe append-only revisions and do not permit in-place mutation. The repository does not implement file or screenshot upload. Attachments, HTML, DOM/page content, and arbitrary metadata are rejected by the record validator.

## Deploy

The production resources are named `server-context` (Worker) and `db-context`
(D1). The package name is also `server-context` for workspace commands.

1. Authenticate once: `pnpm exec wrangler login`.
2. Create the D1 database: `pnpm exec wrangler d1 create db-context`.
3. Copy the returned `database_id` into `wrangler.jsonc` (replace the all-zero placeholder) and set its Worker name to `server-context`.
4. Set `ALLOWED_ORIGINS` to the exact production browser origins (`chrome-extension://khnemlddgmpikkldkjnicigkfgpfmakb` for Context Shelf; `wrangler.jsonc.example` already carries it).
5. Confirm the three Rate Limit namespace IDs in `wrangler.jsonc` are available in the account.
6. Apply production migrations: `pnpm db:migrate:remote`.
7. Deploy: `pnpm run deploy`, and note the Worker address it prints.
8. Create at least one remote token with `pnpm token:create -- --remote ... --url <worker address>` and paste the printed connection string into the extension.
9. Only then publish or reload the Chrome extension version that depends on the deployed API. An extension that sends `mediaTimeSeconds` to a Worker without migration `0004` and this validator gets `400` for those memos; they stay in its outbox and are sent automatically after the Worker is deployed.

Do not run steps 6–8 against an unknown account or database. Before the first remote deployment, verify the account with `pnpm exec wrangler whoami`, review the `database_id`, and confirm that the migration target is `db-context`. A placeholder `database_id`, an empty production `ALLOWED_ORIGINS`, or an unconfirmed Rate Limit namespace is a stop condition.

Cloudflare account MFA should be enabled, and CI or automation should use a narrowly scoped API token rather than a Global API Key. The configured Rate Limit bindings are 120 POSTs/minute/IP, 60 GETs/minute/IP, and 10 DELETEs/minute/IP. The Worker returns `429` with `Retry-After: 60` when a binding rejects a request.

## Verification

```sh
pnpm verify
```

## Import a Context Export

The importer accepts the Markdown created by the legacy **Context Export** action. It uses each `## YYYY-MM-DD HH:mm` heading as a capture boundary, preserves the body verbatim (including Context-OS event headers), and assumes Korea Standard Time by default. IDs are deterministically derived from the export, so repeating an interrupted import is safe.

First inspect the export without writing records:

```sh
pnpm import:context-export -- --file /path/to/context-export.md
```

Then import into a running Worker. Set `CONTEXT_SERVER_TOKEN` in the process environment from a password manager or secret store; do not pass it as a command-line option or commit it:

```sh
export CONTEXT_SERVER_TOKEN='store-the-token-outside-shell-history-when-possible'
pnpm import:context-export -- --file /path/to/context-export.md --url http://127.0.0.1:17001
```

The import stops before writing anything if any capture exceeds the current 32KB content limit. Use `--timezone +09:00` to override the default timestamp offset when needed.

This typechecks the Worker and runs the Worker security, token CLI, importer, and record-contract tests.
