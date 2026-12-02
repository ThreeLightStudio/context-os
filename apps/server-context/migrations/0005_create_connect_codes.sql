-- One-time codes for the "sign in to connect" flow. After Cloudflare Access
-- has authenticated the browser, GET /connect stores a code here and sends
-- only that code back to the extension; POST /v1/connect/token exchanges it,
-- together with the PKCE verifier, for a device token. Only a SHA-256 hash of
-- the code is stored, a code lives for a couple of minutes, and `used_at`
-- makes a second exchange impossible. Existing tables are not touched.
CREATE TABLE IF NOT EXISTS connect_codes (
  code_hash TEXT PRIMARY KEY NOT NULL,
  code_challenge TEXT NOT NULL,
  redirect_uri TEXT NOT NULL,
  email TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  used_at TEXT
);
