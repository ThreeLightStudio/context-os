import { afterEach, describe, expect, it, vi } from 'vitest'
import { isLocalContextServerUrl, loadAppData, loadStoredSettings, normalizeData, saveStoredSettings, StorageAccessError, subscribeToStoredSettingsChanges } from '../src/storage'
import type { AppData } from '../src/types'

type LegacyOutboxItem = { memoryId: string; capture: AppData['sync']['outbox'][number]['capture']; createdAt: string; lastError?: string }

type LegacyMemory = {
  id: string
  projectId: string
  url: string
  domain: string
  note: string
  surface: string
  createdAt: string
  captureId?: string
  title?: string
  selectedText?: string
  mediaTimeSeconds?: number
}

function legacyData(endpointUrl: string) {
  return {
    schemaVersion: 2 as const,
    activeProjectId: 'project-1',
    projects: [],
    sessions: [],
    memories: [] as LegacyMemory[],
    license: { plan: 'free' },
    sync: {
      endpointUrl,
      brainEndpointUrl: 'http://127.0.0.1:17002',
      outbox: [] as LegacyOutboxItem[],
      developerMode: false
    }
  }
}

function versionOneData() {
  return {
    schemaVersion: 1 as const,
    activeProjectId: 'project-1',
    projects: [],
    sessions: [],
    memories: [],
    license: { plan: 'free' }
  }
}

function legacyMemory(id: string, overrides: Partial<LegacyMemory> = {}): LegacyMemory {
  return {
    id,
    projectId: 'project-mapbridge',
    url: 'https://example.com/article',
    domain: 'example.com',
    surface: 'Admin',
    note: `note ${id}`,
    createdAt: '2026-08-14T00:00:00.000Z',
    ...overrides
  }
}

function legacyOutboxItem(memoryId: string, captureId: string, title?: string): LegacyOutboxItem {
  return {
    memoryId,
    capture: {
      id: captureId,
      recordedAt: '2026-08-14T00:00:00.000Z',
      data: { kind: 'capture', content: `note ${memoryId}`, source: { client: 'chrome' }, context: { browser: { url: 'https://example.com/article', ...(title ? { title } : {}) } } }
    },
    createdAt: '2026-08-14T00:00:00.000Z',
    lastError: 'Failed to fetch'
  }
}

/** What a real v3 installation holds: demo seed rows plus the user's own memos and queue. */
function versionThreeData() {
  return {
    schemaVersion: 3 as const,
    activeProjectId: 'project-mapbridge',
    projects: [{ id: 'project-mapbridge', name: 'MapBridge', color: '#3a7d5c', createdAt: '2026-08-01T00:00:00.000Z' }],
    sessions: [{ id: 'session-1', projectId: 'project-mapbridge', name: 'Pricing QA', note: '', nextAction: '', createdAt: '2026-08-01T00:00:00.000Z', tabs: [] }],
    memories: [
      legacyMemory('memory-new', { captureId: '01983f0d-7b32-7b4d-8d5b-8ff24c3b1003', title: 'Video', selectedText: '인용', mediaTimeSeconds: 754, url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=754s' }),
      legacyMemory('memory-queued'),
      legacyMemory('memory-sent', { createdAt: '2026-08-10T00:00:00.000Z' }),
      legacyMemory('memory-stripe-beta', { note: 'Use one-time beta license wording.' }),
      legacyMemory('memory-stripe-launch', { note: 'Checkout URL goes in launch checklist.' })
    ],
    license: { plan: 'free' },
    sync: {
      mode: 'cloudflare' as const,
      setupComplete: true,
      endpointUrl: 'https://configured.example.workers.dev',
      brainEndpointUrl: 'http://127.0.0.1:17002',
      outbox: [legacyOutboxItem('memory-queued', '01983f0d-7b32-7b4d-8d5b-8ff24c3b1002', 'Article title')],
      developerMode: true
    }
  }
}

describe('storage schema migration', () => {
  it('starts new data empty and on this device, without sample content', () => {
    const data = normalizeData(undefined)
    expect(data).toEqual({
      schemaVersion: 4,
      memos: [],
      sync: { mode: 'local', endpointUrl: '', brainEndpointUrl: 'http://127.0.0.1:17002', outbox: [], developerMode: false }
    })
  })

  it('migrates v1 data to this device without a server address', () => {
    const data = normalizeData(versionOneData())
    expect(data.schemaVersion).toBe(4)
    expect(data.sync).toMatchObject({ mode: 'local', endpointUrl: '' })
    expect(data.sync.brainEndpointUrl).toBe('http://127.0.0.1:17002')
  })

  it('keeps every v3 memo and queued capture, and drops only the project scaffolding and demo rows', () => {
    const data = normalizeData(versionThreeData())

    expect(data.schemaVersion).toBe(4)
    expect(Object.keys(data).sort()).toEqual(['memos', 'schemaVersion', 'sync'])
    expect(data.memos).toEqual([
      {
        id: '01983f0d-7b32-7b4d-8d5b-8ff24c3b1003',
        url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=754s',
        title: 'Video',
        note: 'note memory-new',
        selectedText: '인용',
        mediaTimeSeconds: 754,
        createdAt: '2026-08-14T00:00:00.000Z'
      },
      // Still queued: the memo takes the id of its pending capture.
      { id: '01983f0d-7b32-7b4d-8d5b-8ff24c3b1002', url: 'https://example.com/article', title: 'Article title', note: 'note memory-queued', createdAt: '2026-08-14T00:00:00.000Z' },
      // Sent long ago: the capture id is no longer known, so the old id stays.
      { id: 'memory-sent', url: 'https://example.com/article', note: 'note memory-sent', createdAt: '2026-08-10T00:00:00.000Z' }
    ])
    expect(data.sync).toEqual({
      mode: 'cloudflare',
      endpointUrl: 'https://configured.example.workers.dev',
      brainEndpointUrl: 'http://127.0.0.1:17002',
      outbox: [{
        capture: versionThreeData().sync.outbox[0].capture,
        createdAt: '2026-08-14T00:00:00.000Z',
        lastError: 'Failed to fetch'
      }],
      developerMode: true
    })
  })

  it('persists the migration once, keeps a backup of the original, and leaves tokens alone', async () => {
    const original = versionThreeData()
    const values: Record<string, unknown> = {
      'contextShelf:v1': structuredClone(original),
      'contextShelf:api-token:v1': 'ctx_preserved'
    }
    const writes: Record<string, unknown>[] = []
    vi.stubGlobal('chrome', {
      storage: {
        local: {
          get: (_keys: string[], callback: (items: Record<string, unknown>) => void) => callback(values),
          set: (next: Record<string, unknown>, callback: () => void) => {
            writes.push(next)
            Object.assign(values, next)
            callback()
          }
        }
      }
    })

    const firstLoad = await loadStoredSettings()
    const secondLoad = await loadStoredSettings()

    expect(writes).toHaveLength(1)
    expect(Object.keys(writes[0]).sort()).toEqual(['contextShelf:legacy-backup:v3', 'contextShelf:v1'])
    expect(values['contextShelf:legacy-backup:v3']).toEqual(original)
    expect(firstLoad.data.memos).toHaveLength(3)
    expect(firstLoad.data.sync.outbox).toHaveLength(1)
    expect(secondLoad.data).toEqual(firstLoad.data)
    expect(firstLoad.apiToken).toBe('ctx_preserved')
    expect(values['contextShelf:api-token:v1']).toBe('ctx_preserved')
  })

  it('keeps a stored workers.dev endpoint and API token across repeated loads', async () => {
    const endpointUrl = 'https://preserved.example.workers.dev'
    const values: Record<string, unknown> = {
      'contextShelf:v1': normalizeData(legacyData(endpointUrl)),
      'contextShelf:api-token:v1': 'ctx_preserved'
    }
    vi.stubGlobal('chrome', {
      storage: {
        local: {
          get: (_keys: string[], callback: (items: Record<string, unknown>) => void) => callback(values),
          set: (next: Record<string, unknown>, callback: () => void) => {
            Object.assign(values, next)
            callback()
          }
        }
      }
    })

    const firstLoad = await loadAppData()
    const secondLoad = await loadAppData()

    expect(firstLoad.sync).toMatchObject({ mode: 'cloudflare', endpointUrl })
    expect(secondLoad.sync).toMatchObject({ mode: 'cloudflare', endpointUrl })
    expect(values['contextShelf:api-token:v1']).toBe('ctx_preserved')
  })

  it('keeps a user-configured Cloudflare endpoint and queued records from v2', () => {
    const stored = legacyData('https://configured.example.workers.dev')
    stored.sync.outbox.push(legacyOutboxItem('memory-1', '01983f0d-7b32-7b4d-8d5b-8ff24c3b1001'))

    const data = normalizeData(stored)
    expect(data.sync).toMatchObject({ mode: 'cloudflare', endpointUrl: 'https://configured.example.workers.dev' })
    expect(data.sync.outbox.map((item) => item.capture.id)).toEqual(['01983f0d-7b32-7b4d-8d5b-8ff24c3b1001'])
  })

  it('leaves v4 data untouched', () => {
    const current = normalizeData(versionThreeData())
    expect(normalizeData(structuredClone(current))).toEqual(current)
  })
})

afterEach(() => vi.unstubAllGlobals())

describe('local Context Server detection', () => {
  it.each(['http://localhost:17001', 'http://127.0.0.1:17001', 'http://[::1]:17001'])('recognizes %s', (url) => {
    expect(isLocalContextServerUrl(url)).toBe(true)
  })

  it('does not classify a Cloudflare URL as local', () => {
    expect(isLocalContextServerUrl('https://context.example.com')).toBe(false)
  })
})

describe('Chrome storage safety', () => {
  it('returns a storage error instead of treating a failed read as a new installation', async () => {
    vi.stubGlobal('chrome', {
      runtime: {
        get lastError() {
          return { message: 'storage unavailable' }
        }
      },
      storage: {
        local: {
          get: (_keys: string[], callback: (items: Record<string, unknown>) => void) => callback({})
        }
      }
    })

    await expect(loadStoredSettings()).rejects.toBeInstanceOf(StorageAccessError)
  })

  it('writes app data and both tokens together', async () => {
    const values: Record<string, unknown> = {}
    const writes: Record<string, unknown>[] = []
    vi.stubGlobal('chrome', {
      storage: {
        local: {
          set: (next: Record<string, unknown>, callback: () => void) => {
            writes.push(next)
            Object.assign(values, next)
            callback()
          }
        }
      }
    })

    const data = normalizeData(legacyData('https://saved.example.workers.dev'))
    await saveStoredSettings({ data, apiToken: 'ctx_saved', brainApiToken: 'brain_saved' })

    expect(writes).toHaveLength(1)
    expect(writes[0]).toMatchObject({
      'contextShelf:v1': data,
      'contextShelf:api-token:v1': 'ctx_saved',
      'contextShelf:brain-api-token:v1': 'brain_saved'
    })
    expect(values).toMatchObject(writes[0])
  })

  it('reports a failed bundled write without changing the stored values', async () => {
    const values: Record<string, unknown> = { 'contextShelf:api-token:v1': 'ctx_existing' }
    vi.stubGlobal('chrome', {
      runtime: {
        get lastError() {
          return { message: 'quota exceeded' }
        }
      },
      storage: {
        local: {
          set: (_next: Record<string, unknown>, callback: () => void) => callback()
        }
      }
    })

    await expect(saveStoredSettings({
      data: normalizeData(legacyData('https://saved.example.workers.dev')),
      apiToken: 'ctx_new',
      brainApiToken: 'brain_new'
    })).rejects.toBeInstanceOf(StorageAccessError)
    expect(values['contextShelf:api-token:v1']).toBe('ctx_existing')
  })

  it('notifies surfaces only for relevant local storage changes', () => {
    let changeHandler: ((changes: Record<string, chrome.storage.StorageChange>, areaName: string) => void) | undefined
    const listener = vi.fn()
    vi.stubGlobal('chrome', {
      storage: {
        local: {},
        onChanged: {
          addListener: (handler: typeof changeHandler) => { changeHandler = handler },
          removeListener: vi.fn()
        }
      }
    })

    const unsubscribe = subscribeToStoredSettingsChanges(listener)
    changeHandler?.({ unrelated: { newValue: true } }, 'local')
    changeHandler?.({ 'contextShelf:v1': { newValue: normalizeData(undefined) } }, 'local')
    changeHandler?.({ 'contextShelf:v1': { newValue: normalizeData(undefined) } }, 'sync')

    expect(listener).toHaveBeenCalledTimes(1)
    unsubscribe()
  })
})
