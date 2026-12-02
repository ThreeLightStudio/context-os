export type ContextSource = {
  client: string;
  [key: string]: unknown;
};

export type ContextRecord = {
  id: string;
  recordedAt: string;
  receivedAt: string;
  schemaVersion: 1;
  data: {
    kind: "capture";
    content: string;
    contextId?: string;
    revision?: number;
    previousRecordId?: string;
    source: ContextSource;
    context?: Record<string, unknown>;
    [key: string]: unknown;
  };
};

export type ContextRecordsPage = {
  records: ContextRecord[];
  nextCursor: string | null;
};

export type CreateRecordResponse = {
  record: ContextRecord;
  idempotent: boolean;
};

export type GetRecordResponse = {
  record: ContextRecord;
};

export type McpContextType = "capture" | "decision" | "insight" | "next";

export type Work = {
  id: string;
  name: string;
  createdAt: string;
};

export type WorkAssociation = "explicit" | "timeline-derived";

/** The page a memo was attached to, taken from `context.browser`. */
export type PageView = {
  url?: string;
  /** One identity for every address of the same page (present whenever `url` is). */
  normalizedUrl?: string;
  title?: string;
  /** Text that was selected on the page when the memo was written. */
  selectedText?: string;
  /** Playback position of the page's video when the memo was written. */
  mediaTimeSeconds?: number;
  /** `mediaTimeSeconds` as m:ss or h:mm:ss. */
  mediaTime?: string;
};

export type NormalizedContextRecord = {
  id: string;
  contextId: string;
  revision: number;
  previousRecordId?: string;
  recordedAt: string;
  receivedAt: string;
  type: string;
  content: string;
  page?: PageView;
  work?: Work & { association: WorkAssociation };
  source: ContextSource;
  context?: Record<string, unknown>;
};
