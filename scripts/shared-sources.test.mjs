import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

// The extension matches memos locally and the server matches them in D1, so
// both must compute the same normalized URL. There is no shared package, so
// the module is duplicated and this test keeps the copies identical.
test("normalizeUrl is identical in the Chrome extension and the Context Server", () => {
  const client = readFileSync(join(root, "apps/client-chrome/src/normalizeUrl.ts"), "utf8");
  const server = readFileSync(join(root, "apps/server-context/src/normalizeUrl.ts"), "utf8");
  assert.equal(client, server);
});
