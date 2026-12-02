import { afterEach, describe, expect, it, vi } from 'vitest'
import type { PostCaptureResult } from '../src/contextCapture'
import { flushOutbox, OUTBOX_RETRY_MAX_MS, outboxRetryDelayMs } from '../src/outboxSync'
import { loadOutboxSyncState, normalizeData, updateAppData } from '../src/storage'
import type { AppData, CaptureOutboxItem } from '../src/types'

const DATA_KEY = 'contextShelf:v1'
const TOKEN_KEY = 'contextShelf:api-token:v1'

function outboxItem(id: string, createdAt: string): CaptureOutboxItem {
  return {
    memoryId: `memory-${id}`,
    createdAt,
    capture: { id, recordedAt: createdAt, data: { kind: 'capture', content: `note ${id}`, source: { client: 'chrome' } } }
  }
}

function stubStorage(options: { endpointUrl?: string; apiToken?: string; outbox?: CaptureOutboxItem[] } = {}) {
  const base = normalizeData(undefined)
  const values: Record<string, unknown> = {
    [DATA_KEY]: {
      ...base,
      sync: { ...base.sync, endpointUrl: options.endpointUrl ?? 'http://127.0.0.1:17001', setupComplete: true, outbox: options.outbox ?? [] }
    },
    [TOKEN_KEY]: options.apiToken ?? 'ctx_test'
  }
  vi.stubGlobal('chrome', {
    storage: {
      local: {
        get: (keys: string[], callback: (items: Record<string, unknown>) => void) => callback(Object.fromEntries(keys.filter((key) => key in values).map((key) => [key, values[key]]))),
        set: (next: Record<string, unknown>, callback: () => void) => {
          Object.assign(values, structuredClone(next))
          callback()
        }
      }
    }
  })
  return { outbox: () => (values[DATA_KEY] as AppData).sync.outbox, memories: () => (values[DATA_KEY] as AppData).memories }
}

const ok: PostCaptureResult = { ok: true }
const serverDown: PostCaptureResult = { ok: false, error: 'Failed to fetch', retryLater: true }

afterEach(() => vi.unstubAllGlobals())

describe('outbox retry delay', () => {
  it('backs off exponentially and stops at the cap', () => {
    expect(outboxRetryDelayMs(0)).toBe(0)
    expect(outboxRetryDelayMs(1)).toBe(60_000)
    expect(outboxRetryDelayMs(2)).toBe(120_000)
    expect(outboxRetryDelayMs(3)).toBe(240_000)
    expect(outboxRetryDelayMs(40)).toBe(OUTBOX_RETRY_MAX_MS)
  })
})

describe('flushOutbox', () => {
  it('keeps memos queued without calling a server when none is configured', async () => {
    const storage = stubStorage({ endpointUrl: '', apiToken: '', outbox: [outboxItem('a', '2026-12-01T00:00:00.000Z')] })
    const post = vi.fn()

    await expect(flushOutbox({ force: true, post })).resolves.toEqual({ status: 'not-configured', pending: 1 })
    expect(post).not.toHaveBeenCalled()
    expect(storage.outbox()).toHaveLength(1)
  })

  it('sends pending captures oldest first and removes the accepted ones', async () => {
    const storage = stubStorage({ outbox: [outboxItem('newer', '2026-12-01T00:02:00.000Z'), outboxItem('older', '2026-12-01T00:01:00.000Z')] })
    const sentOrder: string[] = []
    const post = vi.fn(async (_config, capture) => {
      sentOrder.push(capture.id)
      return ok
    })

    const result = await flushOutbox({ force: true, post })

    expect(sentOrder).toEqual(['older', 'newer'])
    expect(result).toMatchObject({ status: 'flushed', sentCaptureIds: ['older', 'newer'], pending: 0 })
    expect(storage.outbox()).toEqual([])
    expect(await loadOutboxSyncState()).toEqual({ failureCount: 0, nextAttemptAt: 0 })
  })

  it('stops at an unreachable server, keeps every memo, and schedules a backed-off retry', async () => {
    const storage = stubStorage({ outbox: [outboxItem('b', '2026-12-01T00:02:00.000Z'), outboxItem('a', '2026-12-01T00:01:00.000Z')] })
    const post = vi.fn(async () => serverDown)

    const first = await flushOutbox({ force: true, post, now: () => 1_000 })
    expect(post).toHaveBeenCalledTimes(1)
    expect(first).toMatchObject({ status: 'flushed', sentCaptureIds: [], pending: 2, lastError: 'Failed to fetch', nextAttemptAt: 61_000 })
    expect(storage.outbox().map((item) => item.capture.id)).toEqual(['b', 'a'])
    expect(storage.outbox()[1].lastError).toBe('Failed to fetch')

    // An automatic attempt before the delay elapses does not hit the server.
    await expect(flushOutbox({ post, now: () => 30_000 })).resolves.toMatchObject({ status: 'waiting', pending: 2, nextAttemptAt: 61_000 })
    expect(post).toHaveBeenCalledTimes(1)

    const second = await flushOutbox({ post, now: () => 61_000 })
    expect(second).toMatchObject({ status: 'flushed', nextAttemptAt: 61_000 + 120_000 })
  })

  it('recovers automatically once the server is reachable again', async () => {
    const storage = stubStorage({ outbox: [outboxItem('a', '2026-12-01T00:01:00.000Z')] })
    await flushOutbox({ force: true, post: async () => serverDown, now: () => 0 })
    expect(storage.outbox()).toHaveLength(1)

    const result = await flushOutbox({ post: async () => ok, now: () => 60_000 })
    expect(result).toMatchObject({ status: 'flushed', sentCaptureIds: ['a'], pending: 0 })
    expect(storage.outbox()).toEqual([])
    expect((await loadOutboxSyncState()).failureCount).toBe(0)
  })

  it('keeps a rejected capture queued but still sends the ones after it', async () => {
    const storage = stubStorage({ outbox: [outboxItem('good', '2026-12-01T00:02:00.000Z'), outboxItem('bad', '2026-12-01T00:01:00.000Z')] })
    const post = vi.fn(async (_config, capture): Promise<PostCaptureResult> => capture.id === 'bad'
      ? { ok: false, error: 'data.context.browser.mediaTimeSeconds is not allowed', status: 400, retryLater: false }
      : ok)

    const result = await flushOutbox({ force: true, post })

    expect(result).toMatchObject({ status: 'flushed', sentCaptureIds: ['good'], pending: 1 })
    expect(storage.outbox().map((item) => item.capture.id)).toEqual(['bad'])
  })

  it('does not drop a memo saved while a flush is in flight', async () => {
    const storage = stubStorage({ outbox: [outboxItem('a', '2026-12-01T00:01:00.000Z')] })
    const post = vi.fn(async () => {
      await updateAppData((current) => ({
        ...current,
        sync: { ...current.sync, outbox: [outboxItem('late', '2026-12-01T00:03:00.000Z'), ...current.sync.outbox] }
      }))
      return ok
    })

    const result = await flushOutbox({ force: true, post })

    expect(result).toMatchObject({ sentCaptureIds: ['a'], pending: 1 })
    expect(storage.outbox().map((item) => item.capture.id)).toEqual(['late'])
  })
})
