import { postCapture } from './contextCapture'
import type { PostCaptureResult } from './contextCapture'
import { EMPTY_OUTBOX_SYNC_STATE, loadOutboxSyncState, loadStoredSettings, saveOutboxSyncState, updateAppData } from './storage'
import type { OutboxSyncState } from './storage'
import type { CaptureOutboxItem } from './types'

export const OUTBOX_RETRY_BASE_MS = 60_000
export const OUTBOX_RETRY_MAX_MS = 30 * 60_000
const OUTBOX_REQUEST_TIMEOUT_MS = 15_000
const FLUSH_LOCK_NAME = 'contextShelf:outbox-flush'

export type FlushOutboxResult =
  /** No Context Server is configured; memos stay on this device. */
  | { status: 'not-configured'; pending: number }
  | { status: 'empty' }
  /** Another surface is already sending. */
  | { status: 'busy' }
  /** An automatic attempt arrived before the backoff delay elapsed. */
  | { status: 'waiting'; pending: number; nextAttemptAt: number }
  | { status: 'flushed'; sentCaptureIds: string[]; pending: number; lastError?: string; nextAttemptAt: number }

export type FlushOutboxOptions = {
  /** Explicit triggers (a new memo, the retry button, coming back online) skip the backoff delay. */
  force?: boolean
  now?: () => number
  post?: typeof postCapture
}

/** 1 min, 2 min, 4 min … capped at 30 min. */
export function outboxRetryDelayMs(failureCount: number): number {
  if (failureCount <= 0) return 0
  return Math.min(OUTBOX_RETRY_BASE_MS * 2 ** Math.min(failureCount - 1, 10), OUTBOX_RETRY_MAX_MS)
}

let flushingInProcess = false

async function withFlushLock<T>(action: () => Promise<T>, busy: T): Promise<T> {
  if (typeof navigator !== 'undefined' && navigator.locks?.request) {
    return await navigator.locks.request(FLUSH_LOCK_NAME, { ifAvailable: true }, async (lock) => lock ? await action() : busy) as T
  }
  if (flushingInProcess) return busy
  flushingInProcess = true
  try {
    return await action()
  } finally {
    flushingInProcess = false
  }
}

async function postWithTimeout(post: typeof postCapture, config: { endpointUrl: string; apiToken: string }, item: CaptureOutboxItem): Promise<PostCaptureResult> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), OUTBOX_REQUEST_TIMEOUT_MS)
  try {
    return await post(config, item.capture, { signal: controller.signal })
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Sends every pending capture, oldest first, and removes the ones the server
 * accepted. Memos are already stored locally before this runs, so any failure
 * only leaves them queued for the next attempt.
 */
export async function flushOutbox(options: FlushOutboxOptions = {}): Promise<FlushOutboxResult> {
  const now = options.now ?? Date.now
  const post = options.post ?? postCapture
  return await withFlushLock<FlushOutboxResult>(async () => {
    const { data, apiToken } = await loadStoredSettings()
    const pendingItems = data.sync.outbox
    if (!data.sync.endpointUrl || !apiToken) return { status: 'not-configured', pending: pendingItems.length }

    const syncState = await loadOutboxSyncState()
    if (pendingItems.length === 0) {
      if (syncState.failureCount !== 0 || syncState.nextAttemptAt !== 0) await saveOutboxSyncState(EMPTY_OUTBOX_SYNC_STATE)
      return { status: 'empty' }
    }
    if (!options.force && now() < syncState.nextAttemptAt) {
      return { status: 'waiting', pending: pendingItems.length, nextAttemptAt: syncState.nextAttemptAt }
    }

    const config = { endpointUrl: data.sync.endpointUrl, apiToken }
    const sent = new Set<string>()
    const errors = new Map<string, string>()
    let lastError: string | undefined
    // The outbox is newest-first; send in the order the memos were written.
    for (const item of [...pendingItems].reverse()) {
      const result = await postWithTimeout(post, config, item)
      if (result.ok) {
        sent.add(item.capture.id)
        continue
      }
      errors.set(item.capture.id, result.error)
      lastError = result.error
      if (result.retryLater) break
    }

    const updated = await updateAppData((current) => {
      if (sent.size === 0 && errors.size === 0) return current
      return {
        ...current,
        sync: {
          ...current.sync,
          outbox: current.sync.outbox
            .filter((item) => !sent.has(item.capture.id))
            .map((item) => errors.has(item.capture.id) ? { ...item, lastError: errors.get(item.capture.id) } : item)
        }
      }
    })

    const pending = updated.sync.outbox.length
    const nextState: OutboxSyncState = pending === 0 || lastError === undefined
      ? EMPTY_OUTBOX_SYNC_STATE
      : {
          failureCount: syncState.failureCount + 1,
          nextAttemptAt: now() + outboxRetryDelayMs(syncState.failureCount + 1),
          lastError
        }
    await saveOutboxSyncState(nextState)
    return { status: 'flushed', sentCaptureIds: [...sent], pending, ...(lastError ? { lastError } : {}), nextAttemptAt: nextState.nextAttemptAt }
  }, { status: 'busy' })
}
