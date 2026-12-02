import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

// The extension matches memos locally and the server matches them in D1, so
// both must compute the same normalized URL; the MCP server uses it to give
// records stored before the server derived the field the same page identity. There is no shared package, so
// the module is duplicated and this test keeps the copies identical.
test("normalizeUrl is identical in the Chrome extension, the Context Server, and the MCP server", () => {
  const client = readFileSync(join(root, "apps/client-chrome/src/normalizeUrl.ts"), "utf8");
  for (const copy of ["apps/server-context/src/normalizeUrl.ts", "apps/server-mcp/src/normalizeUrl.ts"]) {
    assert.equal(readFileSync(join(root, copy), "utf8"), client, `${copy} differs from the Chrome extension copy`);
  }
});
