# Context OS MCP Server

`server-mcp` exposes Context OS through stdio and Streamable HTTP MCP
transports. It connects to the existing `server-context` `/v1/records` API and
does not access D1 directly.

## Local setup

Keep the existing `server-context` API running on its configured port (the
example uses `17001`). To expose the MCP endpoint for a client that provides a
URI, start `server-mcp` on the reserved port `17003`:

```sh
cp apps/server-mcp/.env.example apps/server-mcp/.env
# Set CONTEXT_MCP_TRANSPORT=streamable-http
# Set CONTEXT_MCP_HTTP_TOKEN to a separate bearer token.
pnpm --filter server-mcp start:http
```

The Streamable HTTP endpoint is:

```text
http://127.0.0.1:17003/mcp
```

The bearer token in `CONTEXT_MCP_HTTP_TOKEN` protects the MCP endpoint. The
separate `CONTEXT_SERVER_TOKEN` is used by the MCP server when calling
`server-context` and should have only the Context API scopes it needs.

For stdio clients, keep `CONTEXT_MCP_TRANSPORT=stdio`:

```sh
cp apps/server-mcp/.env.example apps/server-mcp/.env
pnpm --filter server-mcp build
pnpm --filter server-mcp start
```

## Tools

Context OS memos are attached to the page or video the user was looking at.
Every record returned by a tool carries a `page` object:

| Field | Meaning |
| --- | --- |
| `url` | Address as it was when the memo was written |
| `normalizedUrl` | One identity for every address of the same page (tracking parameters, fragments, YouTube timestamp/short-link variants removed) |
| `title` | Page title |
| `selectedText` | Text that was selected on the page |
| `mediaTimeSeconds`, `mediaTime` | Video playback position (`754`, `"12:34"`) |

The default `CONTEXT_MCP_MODE=read` registers these read tools, in this order:

| Tool | Use |
| --- | --- |
| `get_page_notes` | **Start here.** All memos of one page, oldest first. Pass `url` (any form of the address; resolved by `server-context`'s indexed `GET /v1/records?url=` lookup, no full scan) or `title` (case-insensitive substring; scans the history and may return several pages). `limit` defaults to 200 and keeps the most recent memos. |
| `search_context` | Text search over memo content, page title, page URL, selected text, and — for older records — type, Work name, and source client. |
| `get_recent_contexts` | Most recent memos, newest first, optionally `since` a duration (`2h`) or timestamp. |
| `get_context` | One record by ID. |
| `get_active_context` | Legacy. The active Work and resume note from older Work-based records. |

Set `CONTEXT_MCP_MODE=read-write` to add `create_context` and
`update_context`. `update_context` appends a new revision and never modifies
an existing Context record.

Work grouping predates page-attached memos. Records that carry a
`<!-- context-os:event:v1 … -->` header are still parsed (the header is removed
from `content` and its type and Work are reported), and the deprecated aliases
`get_active_work`, `get_recent_context`, `get_work_context`, and
`append_context` remain registered for existing clients.

`get_page_notes` by URL relies on `server-context` normalizing the URL. Records
stored before the server derived `normalizedUrl` are returned only when their
stored address equals the requested URL or its normalized form, until they are
backfilled.

The Streamable HTTP path is `/mcp` both locally and behind the external-entry
point contract. `server-mcp` continues to call `server-context` over its HTTP
API and has no D1 dependency.

For all-local, hybrid, and public-gateway operating modes, see
[`docs/external-entrypoint.md`](../../docs/external-entrypoint.md).

## Verification

Run the package tests and verification from the repository root:

```sh
pnpm --filter server-mcp verify
pnpm verify
```

The stdio integration test starts a mock Context API, connects with an MCP
client, checks the tool list, reads page memos by URL and title, performs read/write calls, and verifies that
stdout contains only MCP JSON-RPC traffic.

## Client configuration

Codex uses a trusted `~/.codex/config.toml` or project `.codex/config.toml`:

```toml
[mcp_servers.context_os]
command = "node"
args = ["/absolute/path/to/apps/server-mcp/dist/index.js"]
env_vars = ["CONTEXT_SERVER_URL", "CONTEXT_SERVER_TOKEN", "CONTEXT_MCP_MODE"]
default_tools_approval_mode = "writes"
```

Claude Desktop uses the same `command` and `args` in its `mcpServers`
configuration and passes the values through `env`.

For the Streamable HTTP connection form shown in ChatGPT, choose
`Streamable HTTP`, use `http://127.0.0.1:17003/mcp` as the URI, and configure the
bearer token environment variable to the value used for
`CONTEXT_MCP_HTTP_TOKEN`.
