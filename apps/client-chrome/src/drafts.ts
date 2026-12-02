import { normalizeUrl } from './normalizeUrl'

/**
 * Memos that are being written but not saved yet, one per page. They live in
 * their own storage key (see storage.ts) so they never touch the memo and
 * outbox data. Everything here is pure: callers pass `now`.
 */
export type DraftEntry = {
  text: string
  /** Milliseconds since the epoch of the last edit. */
  updatedAt: number
}

/** Keyed by the normalized page URL, so `&t=` or tracking parameters share one draft. */
export type DraftMap = Record<string, DraftEntry>

export const MAX_DRAFTS = 50
export const DRAFT_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000

export function draftKey(url: string): string {
  return normalizeUrl(url)
}

function isEntry(value: unknown): value is DraftEntry {
  const entry = value as Partial<DraftEntry> | null
  return typeof entry?.text === 'string' && entry.text.trim() !== '' && typeof entry.updatedAt === 'number' && Number.isFinite(entry.updatedAt)
}

/** Keeps what stored data can be trusted: drops malformed entries instead of failing. */
export function normalizeDrafts(raw: unknown): DraftMap {
  if (!raw || typeof raw !== 'object') return {}
  const drafts: DraftMap = {}
  for (const [key, entry] of Object.entries(raw as Record<string, unknown>)) {
    if (key && isEntry(entry)) drafts[key] = { text: entry.text, updatedAt: entry.updatedAt }
  }
  return drafts
}

/** Drops drafts older than 30 days, then the oldest ones beyond 50. */
export function pruneDrafts(drafts: DraftMap, now: number): DraftMap {
  const fresh = Object.entries(drafts).filter(([, entry]) => now - entry.updatedAt <= DRAFT_MAX_AGE_MS)
  fresh.sort(([, left], [, right]) => right.updatedAt - left.updatedAt)
  return Object.fromEntries(fresh.slice(0, MAX_DRAFTS))
}

/** A blank text removes the draft: clearing the input clears what was kept. */
export function setDraft(drafts: DraftMap, url: string, text: string, now: number): DraftMap {
  if (text.trim() === '') return removeDraft(drafts, url)
  return pruneDrafts({ ...drafts, [draftKey(url)]: { text, updatedAt: now } }, now)
}

export function removeDraft(drafts: DraftMap, url: string): DraftMap {
  const key = draftKey(url)
  if (!(key in drafts)) return drafts
  const { [key]: _removed, ...rest } = drafts
  return rest
}

/** The draft to restore for a page; an expired one counts as none. */
export function getDraft(drafts: DraftMap, url: string, now: number): string {
  const entry = drafts[draftKey(url)]
  return entry && now - entry.updatedAt <= DRAFT_MAX_AGE_MS ? entry.text : ''
}
