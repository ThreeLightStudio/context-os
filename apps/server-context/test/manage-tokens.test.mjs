import { describe, expect, it } from "vitest";
import {
  LOCAL_SERVER_URL,
  createTokenOutput,
  formatConnectionString,
  normalizeServerUrl,
  resolveServerUrl,
  buildCreateSql,
  buildListSql,
  buildRevokeSql,
  generateRawToken,
  hashRawToken,
  parseCreateArgs,
  parseRevokeArgs,
} from "../scripts/manage-tokens.mjs";

describe("token management CLI", () => {
  it("parses scoped remote token creation", () => {
    expect(parseCreateArgs(["--remote", "--name", "desktop", "--read", "--write"])).toEqual({
      target: "remote",
      name: "desktop",
      canRead: true,
      canWrite: true,
      canDelete: false,
    });
  });

  it("rejects conflicting targets and missing scopes", () => {
    expect(() => parseCreateArgs(["--remote", "--local", "--name", "desktop", "--write"])).toThrow("only one");
    expect(() => parseCreateArgs(["--name", "desktop"])).toThrow("At least one");
  });

  it("creates SQL that contains only the hash, never the raw token", () => {
    const token = generateRawToken();
    const sql = buildCreateSql({
      id: "1f3c7b5d-8b2e-4d1a-9c31-7e5a4f6b8d90",
      name: "desktop",
      tokenHash: hashRawToken(token),
      canRead: true,
      canWrite: true,
      canDelete: false,
      createdAt: "2026-08-05T00:00:00.000Z",
    });
    expect(sql).toContain(hashRawToken(token));
    expect(sql).not.toContain(token);
    expect(sql).toContain("can_read");
  });

  it("revokes only the selected token and lists metadata without hashes", () => {
    const id = "1f3c7b5d-8b2e-4d1a-9c31-7e5a4f6b8d90";
    expect(parseRevokeArgs(["--remote", "--id", id])).toEqual({ target: "remote", id });
    expect(buildRevokeSql({ id, revokedAt: "2026-08-05T00:00:00.000Z" })).toContain(`WHERE id = '${id}'`);
    expect(buildListSql()).not.toContain("token_hash");
  });

  it("accepts the server address for the connection string and rejects an unusable one before creating a token", () => {
    expect(parseCreateArgs(["--remote", "--name", "desktop", "--read", "--url", "https://context.example.com/"])).toMatchObject({ target: "remote", url: "https://context.example.com" });
    expect(() => parseCreateArgs(["--name", "desktop", "--read", "--url"])).toThrow("--url requires");
    expect(() => parseCreateArgs(["--name", "desktop", "--read", "--url", "ftp://context.example.com"])).toThrow("http or https");
    expect(() => parseCreateArgs(["--name", "desktop", "--read", "--url", "https://user:pw@context.example.com"])).toThrow("credentials");
    expect(() => parseCreateArgs(["--name", "desktop", "--read", "--url", "https://context.example.com/?a=1"])).toThrow("query or fragment");
  });

  it("formats the connection string as <server address>#<token>", () => {
    const token = generateRawToken();
    expect(formatConnectionString("https://context.example.com/", token)).toBe(`https://context.example.com#${token}`);
    expect(formatConnectionString("http://127.0.0.1:17001", token)).toBe(`http://127.0.0.1:17001#${token}`);
    expect(formatConnectionString("https://gateway.example.com/context/", token)).toBe(`https://gateway.example.com/context#${token}`);
    expect(normalizeServerUrl("  HTTPS://Context.Example.com  ")).toBe("https://context.example.com");
    expect(() => formatConnectionString("https://context.example.com", "not-a-token")).toThrow("not a Context Server token");
  });

  it("finds the server address from --url, then the environment, then the local default", () => {
    expect(resolveServerUrl({ target: "remote", url: "https://flag.example.com" }, { CONTEXT_SERVER_URL: "https://env.example.com" })).toBe("https://flag.example.com");
    expect(resolveServerUrl({ target: "remote" }, { CONTEXT_SERVER_URL: "https://env.example.com/" })).toBe("https://env.example.com");
    expect(resolveServerUrl({ target: "local" }, {})).toBe(LOCAL_SERVER_URL);
    expect(resolveServerUrl({ target: "remote" }, {})).toBeUndefined();
  });

  it("prints the token once with its connection string, or how to build one when the address is unknown", () => {
    const token = generateRawToken();
    const id = "1f3c7b5d-8b2e-4d1a-9c31-7e5a4f6b8d90";

    const known = createTokenOutput({ id, token, serverUrl: LOCAL_SERVER_URL });
    expect(known.split("\n")).toContain(token);
    expect(known.split("\n")).toContain(`http://127.0.0.1:17001#${token}`);

    const unknown = createTokenOutput({ id, token, serverUrl: undefined });
    expect(unknown.split("\n").filter((line) => line.includes(token))).toEqual([token]);
    expect(unknown).toContain("<server address>#<token>");
    expect(unknown).toContain("--url");
  });
});
