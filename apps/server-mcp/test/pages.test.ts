import { describe, expect, it } from "vitest";
import { ContextApiClient } from "../src/context-client.js";
import { buildWorkState } from "../src/events.js";
import { normalizeRecord } from "../src/normalize.js";
import { formatMediaTime, pageViewOf } from "../src/pages.js";
import { McpInputError, pageNotesResult } from "../src/tools.js";
import type { ContextRecord } from "../src/types.js";

const VIDEO = "https://www.youtube.com/watch?v=dQw4w9WgXcQ";

function record(id: string, recordedAt: string, content: string, browser?: Record<string, unknown>, client = "chrome"): ContextRecord {
  return {
    id,
    recordedAt,
    receivedAt: recordedAt,
    schemaVersion: 1,
    data: { kind: "capture", content, source: { client }, ...(browser ? { context: { browser } } : {}) },
  };
}

const mcpEvent = '<!-- context-os:event:v1\n{"type":"mcp-context","contextType":"decision","source":"mcp"}\n-->\n정리는 3장 방식으로';

const history: ContextRecord[] = [
  record("r5", "2026-12-01T05:00:00.000Z", "다른 글 메모", { url: "https://example.com/post?utm_source=x", normalizedUrl: "https://example.com/post", title: "Local-first software" }),
  record("r4", "2026-12-01T04:00:00.000Z", "여기서 결론", { url: `${VIDEO}&t=1290s`, normalizedUrl: VIDEO, title: "CRDT 강의 - YouTube", mediaTimeSeconds: 1290 }),
  record("r3", "2026-12-01T03:00:00.000Z", mcpEvent, { url: "https://youtu.be/dQw4w9WgXcQ", normalizedUrl: VIDEO }, "desktop"),
  record("r2", "2026-12-01T02:00:00.000Z", "용어 정의", { url: `${VIDEO}&t=754s`, normalizedUrl: VIDEO, title: "CRDT 강의 - YouTube", selectedText: "state-based CRDT", mediaTimeSeconds: 754 }),
  // Stored before the server derived normalizedUrl.
  record("r1", "2026-08-01T01:00:00.000Z", "예전 메모", { url: VIDEO, title: "CRDT 강의" }),
  record("r0", "2026-07-01T00:00:00.000Z", "페이지 없는 메모", undefined, "raycast"),
];

/** Mimics server-context: `url` returns only that page's records. */
function fakeClient(requests: string[] = []) {
  const fetchImpl = (async (input: Parameters<typeof fetch>[0]) => {
    const url = new URL(String(input));
    requests.push(url.search);
    const pageUrl = url.searchParams.get("url");
    const records = pageUrl
      ? history.filter((item) => {
          const browser = item.data.context?.browser as { url?: string; normalizedUrl?: string } | undefined;
          return browser?.normalizedUrl === VIDEO || browser?.url === VIDEO;
        })
      : history;
    return new Response(JSON.stringify({ records, nextCursor: null }));
  }) as typeof fetch;
  return new ContextApiClient({ serverUrl: "http://context.test", apiToken: "ctx_test", fetchImpl });
}

describe("page view", () => {
  it("lifts the page a memo was attached to out of context.browser", () => {
    expect(pageViewOf({ browser: { url: `${VIDEO}&t=754s`, normalizedUrl: VIDEO, title: "강의", selectedText: "인용", mediaTimeSeconds: 754 } })).toEqual({
      url: `${VIDEO}&t=754s`,
      normalizedUrl: VIDEO,
      title: "강의",
      selectedText: "인용",
      mediaTimeSeconds: 754,
      mediaTime: "12:34",
    });
  });

  it("computes the page identity for records stored before the server derived it", () => {
    expect(pageViewOf({ browser: { url: "https://youtu.be/dQw4w9WgXcQ?t=30" } })?.normalizedUrl).toBe(VIDEO);
    expect(pageViewOf({ desktop: { activeApplication: "Notes" } })).toBeUndefined();
    expect(pageViewOf(undefined)).toBeUndefined();
  });

  it("formats playback positions", () => {
    expect(formatMediaTime(59)).toBe("0:59");
    expect(formatMediaTime(3723)).toBe("1:02:03");
  });

  it("adds the page to every normalized record and still strips legacy event headers", () => {
    const state = buildWorkState(history);
    const normalized = normalizeRecord(history[2], state);
    expect(normalized.type).toBe("decision");
    expect(normalized.content).toBe("정리는 3장 방식으로");
    expect(normalized.page).toEqual({ url: "https://youtu.be/dQw4w9WgXcQ", normalizedUrl: VIDEO });
    expect(normalizeRecord(history[5], state).page).toBeUndefined();
  });
});

describe("get_page_notes", () => {
  it("returns a page's memos oldest first through the server URL lookup", async () => {
    const requests: string[] = [];
    const result = await pageNotesResult(fakeClient(requests), { url: "https://m.youtube.com/watch?v=dQw4w9WgXcQ&t=5s" });

    expect(requests).toHaveLength(1);
    expect(new URLSearchParams(requests[0]).get("url")).toBe("https://m.youtube.com/watch?v=dQw4w9WgXcQ&t=5s");
    expect(result.query).toEqual({ url: "https://m.youtube.com/watch?v=dQw4w9WgXcQ&t=5s", normalizedUrl: VIDEO });
    expect(result).toMatchObject({ pageCount: 1, noteCount: 4, truncated: false });
    const [page] = result.pages;
    expect(page).toMatchObject({ normalizedUrl: VIDEO, title: "CRDT 강의 - YouTube", noteCount: 4, firstNotedAt: "2026-08-01T01:00:00.000Z", lastNotedAt: "2026-12-01T04:00:00.000Z" });
    expect(page.notes.map((note) => note.id)).toEqual(["r1", "r2", "r3", "r4"]);
    expect(page.notes[1]).toMatchObject({ content: "용어 정의", selectedText: "state-based CRDT", mediaTimeSeconds: 754, mediaTime: "12:34" });
    expect(page.notes[2]).toMatchObject({ type: "decision", content: "정리는 3장 방식으로" });
  });

  it("finds pages by part of the title and returns all of each page's memos", async () => {
    const result = await pageNotesResult(fakeClient(), { title: "crdt" });

    expect(result.pages).toHaveLength(1);
    // r3 has no title of its own but belongs to the same page.
    expect(result.pages[0].notes.map((note) => note.id)).toEqual(["r1", "r2", "r3", "r4"]);

    const other = await pageNotesResult(fakeClient(), { title: "local-first" });
    expect(other.pages.map((page) => page.normalizedUrl)).toEqual(["https://example.com/post"]);
    expect((await pageNotesResult(fakeClient(), { title: "없는 제목" })).pages).toEqual([]);
  });

  it("keeps the most recent memos when a limit truncates the page", async () => {
    const result = await pageNotesResult(fakeClient(), { url: VIDEO, limit: 2 });
    expect(result).toMatchObject({ noteCount: 2, truncated: true });
    expect(result.pages[0].notes.map((note) => note.id)).toEqual(["r3", "r4"]);
  });

  it("requires a url or a title", async () => {
    await expect(pageNotesResult(fakeClient(), {})).rejects.toBeInstanceOf(McpInputError);
  });
});
