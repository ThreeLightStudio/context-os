import { normalizeUrl } from "./normalizeUrl.js";
import type { NormalizedContextRecord, PageView } from "./types.js";

function text(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() !== "" ? value : undefined;
}

/** 754 → "12:34", 3723 → "1:02:03". */
export function formatMediaTime(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const rest = String(total % 60).padStart(2, "0");
  return hours > 0 ? `${hours}:${String(minutes).padStart(2, "0")}:${rest}` : `${minutes}:${rest}`;
}

/**
 * The page a memo was attached to, lifted out of `context.browser` so agents
 * see it without knowing the storage layout. Records written before the server
 * derived `normalizedUrl` get it computed here, so old and new memos of one
 * page share the same identity.
 */
export function pageViewOf(context: Record<string, unknown> | undefined): PageView | undefined {
  const browser = context?.browser;
  if (typeof browser !== "object" || browser === null || Array.isArray(browser)) return undefined;
  const fields = browser as Record<string, unknown>;
  const url = text(fields.url);
  const title = text(fields.title);
  const selectedText = text(fields.selectedText);
  const mediaTimeSeconds = typeof fields.mediaTimeSeconds === "number" && Number.isFinite(fields.mediaTimeSeconds) && fields.mediaTimeSeconds >= 0
    ? fields.mediaTimeSeconds
    : undefined;
  if (!url && !title && !selectedText && mediaTimeSeconds === undefined) return undefined;
  return {
    ...(url ? { url, normalizedUrl: text(fields.normalizedUrl) ?? normalizeUrl(url) } : {}),
    ...(title ? { title } : {}),
    ...(selectedText ? { selectedText } : {}),
    ...(mediaTimeSeconds !== undefined ? { mediaTimeSeconds, mediaTime: formatMediaTime(mediaTimeSeconds) } : {}),
  };
}

export type PageNote = {
  id: string;
  recordedAt: string;
  type: string;
  content: string;
  selectedText?: string;
  mediaTimeSeconds?: number;
  mediaTime?: string;
  source: NormalizedContextRecord["source"];
};

export type PageNotes = {
  url: string;
  normalizedUrl: string;
  title?: string;
  noteCount: number;
  firstNotedAt: string;
  lastNotedAt: string;
  /** Oldest first, the order the memos were written while viewing the page. */
  notes: PageNote[];
};

function chronological(left: NormalizedContextRecord, right: NormalizedContextRecord): number {
  return left.recordedAt.localeCompare(right.recordedAt) || left.id.localeCompare(right.id);
}

/** Groups memos by the page they were written on; pages with the latest memo come first. */
export function groupByPage(records: NormalizedContextRecord[]): PageNotes[] {
  const groups = new Map<string, NormalizedContextRecord[]>();
  for (const record of records) {
    const key = record.page?.normalizedUrl;
    if (!key) continue;
    groups.set(key, [...(groups.get(key) ?? []), record]);
  }
  return [...groups.entries()]
    .map(([normalizedUrl, group]) => {
      const sorted = [...group].sort(chronological);
      const latest = sorted.at(-1)!;
      const title = [...sorted].reverse().find((record) => record.page?.title)?.page?.title;
      return {
        url: latest.page!.url!,
        normalizedUrl,
        ...(title ? { title } : {}),
        noteCount: sorted.length,
        firstNotedAt: sorted[0].recordedAt,
        lastNotedAt: latest.recordedAt,
        notes: sorted.map((record) => ({
          id: record.id,
          recordedAt: record.recordedAt,
          type: record.type,
          content: record.content,
          ...(record.page?.selectedText ? { selectedText: record.page.selectedText } : {}),
          ...(record.page?.mediaTimeSeconds !== undefined ? { mediaTimeSeconds: record.page.mediaTimeSeconds, mediaTime: record.page.mediaTime } : {}),
          source: record.source,
        })),
      };
    })
    .sort((left, right) => right.lastNotedAt.localeCompare(left.lastNotedAt));
}

export function titleMatches(record: NormalizedContextRecord, query: string): boolean {
  return record.page?.title?.toLocaleLowerCase().includes(query) ?? false;
}
