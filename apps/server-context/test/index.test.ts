import { describe, expect, it } from "vitest";
import worker, { type Env } from "../src/index";
import { generateToken, hashToken, type TokenRow } from "../src/auth";

type FakeRecord = { id: string; recorded_at: string; received_at: string; schema_version: number; data: string };

class FakeStatement {
  private args: unknown[] = [];

  constructor(private readonly db: FakeDb, private readonly sql: string) {}

  bind(...args: unknown[]): this {
    this.args = args;
    return this;
  }

  async first<T>(): Promise<T | null> {
    if (this.sql.includes("FROM api_tokens")) {
      const token = this.db.token;
      if (!token || token.token_hash !== this.args[0] || token.revoked_at !== null) return null;
      return token as T;
    }
    if (this.sql.includes("FROM records WHERE id")) {
      return (this.db.records.get(this.args[0] as string) ?? null) as T | null;
    }
    return null;
  }

  async all<T>(): Promise<{ results: T[] }> {
    const hasUrlFilter = this.sql.includes("json_extract(data, '$.context.browser.normalizedUrl') = ?");
    const hasCursor = this.sql.includes("recorded_at < ? OR (recorded_at = ? AND id < ?)");
    const urlFilter = hasUrlFilter ? this.args.slice(0, 3) as [string, string, string] : undefined;
    const cursorIndex = hasUrlFilter ? 3 : 0;
    const cursor = hasCursor ? [this.args[cursorIndex] as string, this.args[cursorIndex + 2] as string] as const : undefined;
    const limit = this.args.at(-1) as number;
    const records = [...this.db.records.values()]
      .filter((record) => {
        if (!urlFilter) return true;
        const browser = JSON.parse(record.data).context?.browser;
        return browser?.normalizedUrl === urlFilter[0] || browser?.url === urlFilter[1] || browser?.url === urlFilter[2];
      })
      .filter((record) => !cursor || record.recorded_at < cursor[0] || (record.recorded_at === cursor[0] && record.id < cursor[1]))
      .sort((left, right) => right.recorded_at.localeCompare(left.recorded_at) || right.id.localeCompare(left.id))
      .slice(0, limit);
    return { results: records as T[] };
  }

  async run(): Promise<{ meta: { changes: number } }> {
    if (this.sql.startsWith("INSERT OR IGNORE INTO records")) {
      const [id, recordedAt, receivedAt, schemaVersion, data] = this.args as [string, string, string, number, string];
      if (this.db.records.has(id)) return { meta: { changes: 0 } };
      this.db.records.set(id, { id, recorded_at: recordedAt, received_at: receivedAt, schema_version: schemaVersion, data });
      return { meta: { changes: 1 } };
    }
    if (this.sql.startsWith("DELETE FROM records")) {
      return { meta: { changes: this.db.records.delete(this.args[0] as string) ? 1 : 0 } };
    }
    return { meta: { changes: 0 } };
  }
}

class FakeDb {
  token: TokenRow | undefined;
  records = new Map<string, FakeRecord>();

  prepare(sql: string): FakeStatement {
    return new FakeStatement(this, sql);
  }
}

const payload = {
  id: "01983f0d-7b32-7b4d-8d5b-8ff24c3b1001",
  recordedAt: "2026-07-25T09:00:00.000+09:00",
  data: { kind: "capture", content: "보안 테스트 기록", source: { client: "desktop" } },
};

async function setupToken(db: FakeDb, scopes: { read?: boolean; write?: boolean; delete?: boolean } = {}) {
  const generated = await generateToken();
  db.token = {
    id: "1f3c7b5d-8b2e-4d1a-9c31-7e5a4f6b8d90",
    name: "test-token",
    token_hash: generated.tokenHash,
    can_read: scopes.read ? 1 : 0,
    can_write: scopes.write ? 1 : 0,
    can_delete: scopes.delete ? 1 : 0,
    created_at: "2026-08-05T00:00:00.000Z",
    revoked_at: null,
  };
  return generated.token;
}

function env(db: FakeDb, extra: Partial<Env> = {}): Env {
  return { DB: db as unknown as D1Database, ALLOWED_ORIGINS: "chrome-extension://test", ...extra };
}

function request(url: string, init: RequestInit = {}) {
  return new Request(`https://context.example${url}`, init) as unknown as Parameters<typeof worker.fetch>[0];
}

describe("record API security", () => {
  it("requires authentication and advertises Bearer auth", async () => {
    const response = await worker.fetch(request("/v1/records"), env(new FakeDb()));
    expect(response.status).toBe(401);
    expect(response.headers.get("www-authenticate")).toBe("Bearer");
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it("returns 401 for invalid and revoked tokens", async () => {
    const db = new FakeDb();
    const response = await worker.fetch(request("/v1/records", { headers: { authorization: "Bearer ctx_invalid" } }), env(db));
    expect(response.status).toBe(401);

    const token = await setupToken(db, { read: true });
    db.token!.revoked_at = "2026-08-05T01:00:00.000Z";
    const revoked = await worker.fetch(request("/v1/records", { headers: { authorization: `Bearer ${token}` } }), env(db));
    expect(revoked.status).toBe(401);
  });

  it("enforces read, write, and delete scopes independently", async () => {
    const db = new FakeDb();
    const writeToken = await setupToken(db, { write: true });
    const readResponse = await worker.fetch(request("/v1/records", { headers: { authorization: `Bearer ${writeToken}` } }), env(db));
    expect(readResponse.status).toBe(403);

    const deleteResponse = await worker.fetch(request(`/v1/records/${payload.id}`, { method: "DELETE", headers: { authorization: `Bearer ${writeToken}` } }), env(db));
    expect(deleteResponse.status).toBe(403);
  });

  it("allows configured origins and blocks unconfigured origins", async () => {
    const db = new FakeDb();
    const token = await setupToken(db, { read: true });
    const allowed = await worker.fetch(request("/v1/records", { headers: { authorization: `Bearer ${token}`, origin: "chrome-extension://test" } }), env(db));
    expect(allowed.status).toBe(200);
    expect(allowed.headers.get("access-control-allow-origin")).toBe("chrome-extension://test");
    expect(allowed.headers.get("access-control-allow-headers")).toContain("authorization");
    expect(allowed.headers.get("vary")).toBe("Origin");

    const blocked = await worker.fetch(request("/v1/records", { headers: { authorization: `Bearer ${token}`, origin: "https://untrusted.example" } }), env(db));
    expect(blocked.status).toBe(403);
    expect(blocked.headers.get("access-control-allow-origin")).toBeNull();
  });

  it("requires JSON content type before accepting a write", async () => {
    const db = new FakeDb();
    const token = await setupToken(db, { write: true });
    const response = await worker.fetch(request("/v1/records", {
      method: "POST",
      headers: { authorization: `Bearer ${token}` },
      body: JSON.stringify(payload),
    }), env(db));
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "content-type must be application/json" });
  });

  it("accepts a scoped write and marks the response uncacheable", async () => {
    const db = new FakeDb();
    const token = await setupToken(db, { write: true });
    const response = await worker.fetch(request("/v1/records", {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify(payload),
    }), env(db));
    expect(response.status).toBe(201);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(db.records.has(payload.id)).toBe(true);
  });

  it("only allows delete scope to remove records", async () => {
    const db = new FakeDb();
    db.records.set(payload.id, { id: payload.id, recorded_at: "2026-07-25T00:00:00.000Z", received_at: "2026-08-05T00:00:00.000Z", schema_version: 1, data: JSON.stringify(payload.data) });
    const token = await setupToken(db, { delete: true });
    const response = await worker.fetch(request(`/v1/records/${payload.id}`, { method: "DELETE", headers: { authorization: `Bearer ${token}` } }), env(db));
    expect(response.status).toBe(204);
    expect(db.records.has(payload.id)).toBe(false);
  });

  it("reads one record through the canonical id endpoint", async () => {
    const db = new FakeDb();
    db.records.set(payload.id, {
      id: payload.id,
      recorded_at: "2026-07-25T00:00:00.000Z",
      received_at: "2026-08-05T00:00:00.000Z",
      schema_version: 1,
      data: JSON.stringify(payload.data),
    });
    const token = await setupToken(db, { read: true });
    const response = await worker.fetch(request(`/v1/records/${payload.id}`, { headers: { authorization: `Bearer ${token}` } }), env(db));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ record: { id: payload.id, data: payload.data } });
  });

  it("returns 404 when the canonical id endpoint cannot find a record", async () => {
    const db = new FakeDb();
    const token = await setupToken(db, { read: true });
    const response = await worker.fetch(request(`/v1/records/${payload.id}`, { headers: { authorization: `Bearer ${token}` } }), env(db));
    expect(response.status).toBe(404);
  });

  it("filters records by an exact browser URL without changing cursor pagination or full-history reads", async () => {
    const db = new FakeDb();
    const matchingUrl = "https://example.test/project?view=all";
    const stored = (id: string, recordedAt: string, browserUrl?: string): FakeRecord => ({
      id,
      recorded_at: recordedAt,
      received_at: "2026-08-14T00:00:00.000Z",
      schema_version: 1,
      data: JSON.stringify({
        kind: "capture",
        content: id,
        source: { client: "chrome" },
        ...(browserUrl ? { context: { browser: { url: browserUrl } } } : {}),
      }),
    });
    db.records.set("matching-new", stored("matching-new", "2026-08-14T03:00:00.000Z", matchingUrl));
    db.records.set("other", stored("other", "2026-08-14T02:00:00.000Z", "https://example.test/other"));
    db.records.set("matching-old", stored("matching-old", "2026-08-14T01:00:00.000Z", matchingUrl));
    const token = await setupToken(db, { read: true });

    const first = await worker.fetch(request(`/v1/records?limit=1&url=${encodeURIComponent(matchingUrl)}`, {
      headers: { authorization: `Bearer ${token}` },
    }), env(db));
    expect(first.status).toBe(200);
    const firstBody = await first.json() as { records: Array<{ id: string }>; nextCursor: string | null };
    expect(firstBody.records.map((record) => record.id)).toEqual(["matching-new"]);
    expect(firstBody.nextCursor).toEqual(expect.any(String));

    const second = await worker.fetch(request(`/v1/records?limit=1&url=${encodeURIComponent(matchingUrl)}&cursor=${encodeURIComponent(firstBody.nextCursor!)}`, {
      headers: { authorization: `Bearer ${token}` },
    }), env(db));
    const secondBody = await second.json() as { records: Array<{ id: string }>; nextCursor: string | null };
    expect(secondBody.records.map((record) => record.id)).toEqual(["matching-old"]);
    expect(secondBody.nextCursor).toBeNull();

    const fullHistory = await worker.fetch(request("/v1/records?limit=10", {
      headers: { authorization: `Bearer ${token}` },
    }), env(db));
    const fullHistoryBody = await fullHistory.json() as { records: Array<{ id: string }> };
    expect(fullHistoryBody.records.map((record) => record.id)).toEqual(["matching-new", "other", "matching-old"]);
  });

  it("rejects empty and oversized browser URL filters", async () => {
    const db = new FakeDb();
    const token = await setupToken(db, { read: true });

    const empty = await worker.fetch(request("/v1/records?url=", { headers: { authorization: `Bearer ${token}` } }), env(db));
    expect(empty.status).toBe(400);
    const oversized = await worker.fetch(request(`/v1/records?url=${"a".repeat(8 * 1024 + 1)}`, { headers: { authorization: `Bearer ${token}` } }), env(db));
    expect(oversized.status).toBe(400);
  });

  it("finds a page's memos through any address of that page, including records stored before normalizedUrl existed", async () => {
    const db = new FakeDb();
    const token = await setupToken(db, { read: true, write: true });
    const headers = { authorization: `Bearer ${token}`, "content-type": "application/json" };
    const post = (id: string, recordedAt: string, url: string) => worker.fetch(request("/v1/records", {
      method: "POST",
      headers,
      body: JSON.stringify({ id, recordedAt, data: { kind: "capture", content: id, source: { client: "chrome" }, context: { browser: { url, mediaTimeSeconds: 754 } } } }),
    }), env(db));

    const created = await post("01983f0d-7b32-7b4d-8d5b-8ff24c3b2001", "2026-12-01T03:00:00.000Z", "https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=754s");
    expect(created.status).toBe(201);
    const createdBody = await created.json() as { record: { data: { context: { browser: Record<string, unknown> } } } };
    expect(createdBody.record.data.context.browser).toEqual({
      url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=754s",
      normalizedUrl: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
      mediaTimeSeconds: 754,
    });
    await post("01983f0d-7b32-7b4d-8d5b-8ff24c3b2002", "2026-12-01T02:00:00.000Z", "https://youtu.be/dQw4w9WgXcQ?si=share");
    await post("01983f0d-7b32-7b4d-8d5b-8ff24c3b2003", "2026-12-01T01:30:00.000Z", "https://www.youtube.com/watch?v=aaaaaaaaaaa");
    // Stored by an older Worker: no normalizedUrl field.
    const legacy = (id: string, recordedAt: string, url: string) => db.records.set(id, {
      id, recorded_at: recordedAt, received_at: recordedAt, schema_version: 1,
      data: JSON.stringify({ kind: "capture", content: id, source: { client: "chrome" }, context: { browser: { url } } }),
    });
    legacy("legacy-canonical", "2026-08-01T00:00:00.000Z", "https://www.youtube.com/watch?v=dQw4w9WgXcQ");
    legacy("legacy-same-raw", "2026-07-01T00:00:00.000Z", "https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=30s");
    legacy("legacy-other-raw", "2026-06-01T00:00:00.000Z", "https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=99s");

    const lookup = async (url: string) => {
      const response = await worker.fetch(request(`/v1/records?url=${encodeURIComponent(url)}`, { headers }), env(db));
      return ((await response.json()) as { records: Array<{ id: string }> }).records.map((record) => record.id);
    };

    expect(await lookup("https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=30s")).toEqual([
      "01983f0d-7b32-7b4d-8d5b-8ff24c3b2001",
      "01983f0d-7b32-7b4d-8d5b-8ff24c3b2002",
      "legacy-canonical",
      "legacy-same-raw",
    ]);
    // A legacy record whose raw URL differs from both the request and the
    // normalized form needs a backfill before it can be matched.
    expect(await lookup("https://m.youtube.com/watch?v=dQw4w9WgXcQ")).toEqual([
      "01983f0d-7b32-7b4d-8d5b-8ff24c3b2001",
      "01983f0d-7b32-7b4d-8d5b-8ff24c3b2002",
      "legacy-canonical",
    ]);
  });

  it("treats a retry of a record stored before normalizedUrl existed as the same record", async () => {
    const db = new FakeDb();
    const token = await setupToken(db, { write: true });
    const body = {
      id: "01983f0d-7b32-7b4d-8d5b-8ff24c3b3001",
      recordedAt: "2026-08-01T00:00:00.000Z",
      data: { kind: "capture", content: "예전 메모", source: { client: "chrome" }, context: { browser: { url: "https://example.com/a?utm_source=x", title: "A" } } },
    };
    db.records.set(body.id, { id: body.id, recorded_at: body.recordedAt, received_at: body.recordedAt, schema_version: 1, data: JSON.stringify(body.data) });
    const send = (content: string) => worker.fetch(request("/v1/records", {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ ...body, data: { ...body.data, content } }),
    }), env(db));

    const retry = await send("예전 메모");
    expect(retry.status).toBe(200);
    expect(((await retry.json()) as { idempotent: boolean }).idempotent).toBe(true);
    expect((await send("다른 내용")).status).toBe(409);
  });

  it("returns 429 when the Cloudflare rate limit binding rejects a request", async () => {
    const db = new FakeDb();
    const response = await worker.fetch(request("/v1/records", { method: "POST" }), env(db, {
      RATE_LIMIT_POST: { limit: async () => ({ success: false }) },
    }));
    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("60");
  });
});

describe("token hashing", () => {
  it("generates a 32-byte opaque token and stores only its hash", async () => {
    const generated = await generateToken();
    expect(generated.token).toMatch(/^ctx_[A-Za-z0-9_-]{43}$/);
    expect(generated.tokenHash).toMatch(/^[0-9a-f]{64}$/);
    expect(generated.tokenHash).not.toContain(generated.token);
    expect(await hashToken(generated.token)).toBe(generated.tokenHash);
  });
});
describe("record creation idempotency edge cases", () => {
  it("returns 409 when same id and data but different recordedAt", async () => {
    const db = new FakeDb();
    const token = await setupToken(db, { write: true });

    const payload1 = {
      ...payload,
      recordedAt: "2026-07-25T09:00:00.000+09:00", // original
    };
    const payload2 = {
      ...payload,
      recordedAt: "2026-07-25T10:00:00.000+09:00", // different hour
      data: payload.data, // same data
    };

    // First insert
    const firstResponse = await worker.fetch(
      request("/v1/records", {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify(payload1),
      }),
      env(db)
    );
    expect(firstResponse.status).toBe(201);
    const firstBody = await firstResponse.json() as { idempotent: boolean };
    expect(firstBody.idempotent).toBe(false);

    // Second insert with same id and data but different recordedAt
    const secondResponse = await worker.fetch(
      request("/v1/records", {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify(payload2),
      }),
      env(db)
    );
    expect(secondResponse.status).toBe(409);
    const secondBody = await secondResponse.json();
    expect(secondBody).toHaveProperty("error");
    // Ensure database still has only the first record
    expect(db.records.size).toBe(1);
    const stored = db.records.get(payload.id);
    expect(stored).toBeDefined();
    expect(stored?.recorded_at).toBe("2026-07-25T00:00:00.000Z"); // normalized UTC of payload1.recordedAt
  });
});
