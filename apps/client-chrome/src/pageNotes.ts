import type { RemoteCapture } from './contextCapture'
import { normalizeUrl } from './normalizeUrl'
import type { AppData } from './types'

/**
 * One memo as the UI shows it, whether it lives only on this device, is still
 * waiting to be sent, or came back from the Context Server.
 */
export type PageNote = RemoteCapture & {
  /** `device`: stored here, no server copy known. `pending`: queued in the outbox. */
  local?: 'device' | 'pending'
}

/** Memos stored on this device, shaped like server records so every list can share one renderer. */
export function localPageNotes(data: Pick<AppData, 'memos'> & { sync: Pick<AppData['sync'], 'outbox'> }): PageNote[] {
  const pendingCaptureIds = new Set(data.sync.outbox.map((item) => item.capture.id))
  return data.memos.map((memo) => ({
    id: memo.id,
    recordedAt: memo.createdAt,
    receivedAt: '',
    local: pendingCaptureIds.has(memo.id) ? 'pending' : 'device',
    data: {
      kind: 'capture',
      content: memo.note,
      source: { client: 'chrome' },
      context: {
        browser: {
          url: memo.url,
          ...(memo.title ? { title: memo.title } : {}),
          ...(memo.selectedText ? { selectedText: memo.selectedText } : {}),
          ...(memo.mediaTimeSeconds !== undefined ? { mediaTimeSeconds: memo.mediaTimeSeconds } : {})
        }
      }
    }
  }))
}

function instant(value: string) {
  const time = new Date(value).getTime()
  return Number.isNaN(time) ? value : String(time)
}

/** Memos migrated from schema v1–v3 may not know their capture id; pair those by what they say and when. */
function contentKey(note: RemoteCapture) {
  return `${instant(note.recordedAt)}\n${note.data.content}`
}

/**
 * Combines device memos with server records without showing one memo twice.
 * The server copy wins because it carries the fields the server derived.
 */
export function mergePageNotes(local: PageNote[], remote: RemoteCapture[]): PageNote[] {
  const remoteIds = new Set(remote.map((note) => note.id))
  const remoteContentKeys = new Set(remote.map(contentKey))
  const seen = new Set<string>()
  const merged: PageNote[] = []
  for (const note of [...remote, ...local.filter((note) => !remoteIds.has(note.id) && !remoteContentKeys.has(contentKey(note)))]) {
    if (seen.has(note.id)) continue
    seen.add(note.id)
    merged.push(note)
  }
  return merged.sort((left, right) => new Date(right.recordedAt).getTime() - new Date(left.recordedAt).getTime() || right.id.localeCompare(left.id))
}

/** True when the memo was written on the same page, whatever form its address had at the time. */
export function isNoteForUrl(note: RemoteCapture, url: string) {
  const browser = note.data.context?.browser
  if (!browser?.url) return false
  const target = normalizeUrl(url)
  return browser.normalizedUrl === target || normalizeUrl(browser.url) === target
}

export function pageNotesForUrl<T extends RemoteCapture>(notes: T[], url: string): T[] {
  return notes.filter((note) => isNoteForUrl(note, url))
}

/** 754 → "12:34", 3723 → "1:02:03". */
export function formatMediaTime(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds))
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  const rest = String(total % 60).padStart(2, '0')
  return hours > 0 ? `${hours}:${String(minutes).padStart(2, '0')}:${rest}` : `${minutes}:${rest}`
}

export function formatBadgeCount(count: number): string {
  if (count <= 0) return ''
  return count > 99 ? '99+' : String(count)
}

/**
 * Where to go back to for a memo. A YouTube memo with a playback position
 * reopens the video at that moment.
 */
export function noteOpenUrl(note: RemoteCapture): string | undefined {
  const browser = note.data.context?.browser
  if (!browser?.url) return undefined
  const normalized = browser.normalizedUrl ?? normalizeUrl(browser.url)
  if (browser.mediaTimeSeconds !== undefined && normalized.startsWith('https://www.youtube.com/watch?v=')) {
    return `${normalized}&t=${Math.floor(browser.mediaTimeSeconds)}s`
  }
  return browser.url
}
