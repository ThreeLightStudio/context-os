import { DEFAULT_BRAIN_SERVER_URL } from './config'
import { normalizeDrafts } from './drafts'
import type { DraftMap } from './drafts'
import { normalizeLocalePreference } from './i18n'
import type { LocalePreference } from './i18n'
import type { AppData, CaptureOutboxItem, DeploymentMode, PageMemo, SyncState } from './types'

const STORAGE_KEY = 'contextShelf:v1'
const API_TOKEN_STORAGE_KEY = 'contextShelf:api-token:v1'
const BRAIN_API_TOKEN_STORAGE_KEY = 'contextShelf:brain-api-token:v1'
const LOCALE_PREFERENCE_STORAGE_KEY = 'contextShelf:locale-preference:v1'
const SYNC_STATE_STORAGE_KEY = 'contextShelf:sync-state:v1'
/** Unsaved memos by page: `{ version: 1, drafts: { [normalizedUrl]: { text, updatedAt } } }`. Separate from AppData. */
const DRAFTS_STORAGE_KEY = 'contextShelf:drafts:v1'
/** How the stored API token was obtained; decides whether disconnecting may revoke it on the server. */
const API_TOKEN_SOURCE_STORAGE_KEY = 'contextShelf:api-token-source:v1'
/** The stored value as it was before the v4 migration (projects, sessions, license included). */
const LEGACY_BACKUP_STORAGE_KEY = 'contextShelf:legacy-backup:v3'
const DATA_LOCK_NAME = 'contextShelf:data'

export class StorageAccessError extends Error {
  constructor(operation: 'read' | 'write') {
    super(`Extension storage ${operation} failed.`)
    this.name = 'StorageAccessError'
  }
}

export type StoredSettings = {
  data: AppData
  apiToken: string
  brainApiToken: string
}

export async function loadLocalePreference(): Promise<LocalePreference> {
  const values = hasChromeStorage()
    ? await readChromeStorage([LOCALE_PREFERENCE_STORAGE_KEY])
    : { [LOCALE_PREFERENCE_STORAGE_KEY]: readLocalStorage(LOCALE_PREFERENCE_STORAGE_KEY) }
  return normalizeLocalePreference(values[LOCALE_PREFERENCE_STORAGE_KEY])
}

export async function saveLocalePreference(preference: LocalePreference): Promise<void> {
  const value = normalizeLocalePreference(preference)
  if (hasChromeStorage()) {
    await writeChromeStorage({ [LOCALE_PREFERENCE_STORAGE_KEY]: value })
    return
  }

  writeLocalStorage({ [LOCALE_PREFERENCE_STORAGE_KEY]: value })
}

export function subscribeToLocalePreferenceChanges(listener: () => void): () => void {
  if (typeof chrome !== 'undefined' && chrome.storage?.onChanged) {
    const handleChanges = (changes: Record<string, chrome.storage.StorageChange>, areaName: string) => {
      if (areaName === 'local' && LOCALE_PREFERENCE_STORAGE_KEY in changes) listener()
    }
    chrome.storage.onChanged.addListener(handleChanges)
    return () => chrome.storage.onChanged.removeListener(handleChanges)
  }

  if (typeof window === 'undefined') return () => {}
  const handleStorage = (event: StorageEvent) => {
    if (event.key === LOCALE_PREFERENCE_STORAGE_KEY) listener()
  }
  window.addEventListener('storage', handleStorage)
  return () => window.removeEventListener('storage', handleStorage)
}

function hasChromeStorage() {
  return typeof chrome !== 'undefined' && Boolean(chrome.storage?.local)
}

function storageError(operation: 'read' | 'write') {
  return chrome.runtime?.lastError ? new StorageAccessError(operation) : undefined
}

async function readChromeStorage(keys: string[]): Promise<Record<string, unknown>> {
  return await new Promise<Record<string, unknown>>((resolve, reject) => {
    chrome.storage.local.get(keys, (items) => {
      const error = storageError('read')
      if (error) {
        reject(error)
        return
      }
      resolve(items)
    })
  })
}

async function writeChromeStorage(values: Record<string, unknown>): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    chrome.storage.local.set(values, () => {
      const error = storageError('write')
      if (error) {
        reject(error)
        return
      }
      resolve()
    })
  })
}

function readLocalStorage(key: string) {
  try {
    return window.localStorage.getItem(key)
  } catch {
    throw new StorageAccessError('read')
  }
}

function writeLocalStorage(values: Record<string, string>) {
  try {
    for (const [key, value] of Object.entries(values)) window.localStorage.setItem(key, value)
  } catch {
    throw new StorageAccessError('write')
  }
}

async function readStoredValues(): Promise<Record<string, unknown>> {
  const keys = [STORAGE_KEY, API_TOKEN_STORAGE_KEY, BRAIN_API_TOKEN_STORAGE_KEY]
  if (hasChromeStorage()) return await readChromeStorage(keys)

  return Object.fromEntries(keys.map((key) => [key, readLocalStorage(key)]))
}

function parseStoredAppData(value: unknown): StoredAppData | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value === 'string') {
    try {
      return JSON.parse(value) as StoredAppData
    } catch {
      throw new StorageAccessError('read')
    }
  }
  if (typeof value !== 'object') throw new StorageAccessError('read')
  return value as StoredAppData
}

export async function loadStoredSettings(): Promise<StoredSettings> {
  const values = await readStoredValues()
  return {
    data: await migrateStoredData(parseStoredAppData(values[STORAGE_KEY])),
    apiToken: typeof values[API_TOKEN_STORAGE_KEY] === 'string' ? values[API_TOKEN_STORAGE_KEY].trim() : '',
    brainApiToken: typeof values[BRAIN_API_TOKEN_STORAGE_KEY] === 'string' ? values[BRAIN_API_TOKEN_STORAGE_KEY].trim() : ''
  }
}

export async function loadAppData(): Promise<AppData> {
  return (await loadStoredSettings()).data
}

export async function saveAppData(data: AppData): Promise<void> {
  if (hasChromeStorage()) {
    await writeChromeStorage({ [STORAGE_KEY]: data })
    return
  }

  writeLocalStorage({ [STORAGE_KEY]: JSON.stringify(data) })
}

export async function saveStoredSettings(settings: StoredSettings): Promise<void> {
  const values = {
    [STORAGE_KEY]: settings.data,
    [API_TOKEN_STORAGE_KEY]: settings.apiToken.trim(),
    [BRAIN_API_TOKEN_STORAGE_KEY]: settings.brainApiToken.trim()
  }
  if (hasChromeStorage()) {
    await writeChromeStorage(values)
    return
  }

  writeLocalStorage({
    [STORAGE_KEY]: JSON.stringify(settings.data),
    [API_TOKEN_STORAGE_KEY]: values[API_TOKEN_STORAGE_KEY],
    [BRAIN_API_TOKEN_STORAGE_KEY]: values[BRAIN_API_TOKEN_STORAGE_KEY]
  })
}

let inProcessDataQueue: Promise<unknown> = Promise.resolve()

/**
 * Serializes read-modify-write cycles on the stored app data. The side panel,
 * options page and service worker share one origin, so a Web Lock keeps one
 * surface from overwriting a memo or outbox change another surface just made.
 */
async function withDataLock<T>(action: () => Promise<T>): Promise<T> {
  if (typeof navigator !== 'undefined' && navigator.locks?.request) {
    return await navigator.locks.request(DATA_LOCK_NAME, action) as T
  }
  const run = inProcessDataQueue.then(action, action)
  inProcessDataQueue = run.catch(() => {})
  return await run
}

/** Applies a change to the freshly loaded app data instead of a stale in-memory copy. */
export async function updateAppData(mutate: (current: AppData) => AppData): Promise<AppData> {
  return await withDataLock(async () => {
    const current = (await loadStoredSettings()).data
    const next = mutate(current)
    if (next !== current) await saveAppData(next)
    return next
  })
}

export async function loadDrafts(): Promise<DraftMap> {
  const raw = hasChromeStorage()
    ? (await readChromeStorage([DRAFTS_STORAGE_KEY]))[DRAFTS_STORAGE_KEY]
    : parseJson(readLocalStorage(DRAFTS_STORAGE_KEY))
  return normalizeDrafts((raw as { drafts?: unknown } | null | undefined)?.drafts)
}

/** Read-modify-write on the drafts under the same lock as the app data, so surfaces do not overwrite each other. */
export async function updateDrafts(mutate: (current: DraftMap) => DraftMap): Promise<DraftMap> {
  return await withDataLock(async () => {
    const current = await loadDrafts()
    const next = mutate(current)
    if (next === current) return current
    const value = { version: 1, drafts: next }
    if (hasChromeStorage()) await writeChromeStorage({ [DRAFTS_STORAGE_KEY]: value })
    else writeLocalStorage({ [DRAFTS_STORAGE_KEY]: JSON.stringify(value) })
    return next
  })
}

export type StoredTokenUpdate = { apiToken?: string; brainApiToken?: string }

/** `login`: issued to this extension by signing in. `manual`: pasted, possibly shared with other clients. */
export type ApiTokenSource = 'login' | 'manual'

export async function loadApiTokenSource(): Promise<ApiTokenSource> {
  const value = hasChromeStorage()
    ? (await readChromeStorage([API_TOKEN_SOURCE_STORAGE_KEY]))[API_TOKEN_SOURCE_STORAGE_KEY]
    : readLocalStorage(API_TOKEN_SOURCE_STORAGE_KEY)
  // Unknown means the token was entered by hand in an earlier version.
  return value === 'login' ? 'login' : 'manual'
}

export async function saveApiTokenSource(source: ApiTokenSource): Promise<void> {
  if (hasChromeStorage()) {
    await writeChromeStorage({ [API_TOKEN_SOURCE_STORAGE_KEY]: source })
    return
  }
  writeLocalStorage({ [API_TOKEN_SOURCE_STORAGE_KEY]: source })
}

/** Like updateAppData, but writes changed tokens in the same storage write. */
export async function updateStoredSettings(mutate: (current: AppData) => AppData, tokens: StoredTokenUpdate = {}): Promise<StoredSettings> {
  return await withDataLock(async () => {
    const current = await loadStoredSettings()
    const next: StoredSettings = {
      data: mutate(current.data),
      apiToken: (tokens.apiToken ?? current.apiToken).trim(),
      brainApiToken: (tokens.brainApiToken ?? current.brainApiToken).trim()
    }
    await saveStoredSettings(next)
    return next
  })
}

export type OutboxSyncState = {
  failureCount: number
  nextAttemptAt: number
  lastError?: string
}

export const EMPTY_OUTBOX_SYNC_STATE: OutboxSyncState = { failureCount: 0, nextAttemptAt: 0 }

export async function loadOutboxSyncState(): Promise<OutboxSyncState> {
  const raw = hasChromeStorage()
    ? (await readChromeStorage([SYNC_STATE_STORAGE_KEY]))[SYNC_STATE_STORAGE_KEY]
    : parseJson(readLocalStorage(SYNC_STATE_STORAGE_KEY))
  if (!raw || typeof raw !== 'object') return EMPTY_OUTBOX_SYNC_STATE
  const value = raw as Partial<OutboxSyncState>
  return {
    failureCount: Number.isInteger(value.failureCount) && Number(value.failureCount) > 0 ? Number(value.failureCount) : 0,
    nextAttemptAt: typeof value.nextAttemptAt === 'number' && Number.isFinite(value.nextAttemptAt) ? value.nextAttemptAt : 0,
    ...(typeof value.lastError === 'string' ? { lastError: value.lastError } : {})
  }
}

export async function saveOutboxSyncState(state: OutboxSyncState): Promise<void> {
  if (hasChromeStorage()) {
    await writeChromeStorage({ [SYNC_STATE_STORAGE_KEY]: state })
    return
  }
  writeLocalStorage({ [SYNC_STATE_STORAGE_KEY]: JSON.stringify(state) })
}

function parseJson(value: string | null): unknown {
  if (!value) return undefined
  try {
    return JSON.parse(value)
  } catch {
    return undefined
  }
}

export const STORED_DATA_KEYS = {
  data: STORAGE_KEY,
  apiToken: API_TOKEN_STORAGE_KEY,
  syncState: SYNC_STATE_STORAGE_KEY
} as const

export function subscribeToStoredSettingsChanges(listener: () => void): () => void {
  if (typeof chrome === 'undefined' || !chrome.storage?.onChanged) return () => {}

  const handleChanges = (changes: Record<string, chrome.storage.StorageChange>, areaName: string) => {
    if (areaName !== 'local') return
    if ([STORAGE_KEY, API_TOKEN_STORAGE_KEY, BRAIN_API_TOKEN_STORAGE_KEY].some((key) => key in changes)) listener()
  }
  chrome.storage.onChanged.addListener(handleChanges)
  return () => chrome.storage.onChanged.removeListener(handleChanges)
}

// ── Stored data schema ─────────────────────────────────────────────────────
//
// v1–v3 organized memos under projects and sessions. v4 keeps only what the
// extension is about: memos attached to pages, and the outbox of captures that
// still have to reach the Context Server.

type LegacyUrlMemory = {
  id?: unknown
  url?: unknown
  note?: unknown
  createdAt?: unknown
  captureId?: unknown
  title?: unknown
  selectedText?: unknown
  mediaTimeSeconds?: unknown
}

type LegacyOutboxItem = CaptureOutboxItem & { memoryId?: unknown }

type LegacyAppData = {
  schemaVersion: 1 | 2 | 3
  memories?: LegacyUrlMemory[]
  sync?: Partial<Omit<SyncState, 'outbox'>> & { outbox?: LegacyOutboxItem[]; setupComplete?: boolean }
}

type StoredAppData = AppData | LegacyAppData

type NormalizedData = {
  data: AppData
  shouldPersist: boolean
  /** The pre-migration value, kept once so nothing an older version stored is lost. */
  legacyBackup?: LegacyAppData
}

/** Demo memos that v1–v3 wrote into every installation; they were never the user's. */
const LEGACY_SEED_MEMORY_IDS = new Set(['memory-stripe-beta', 'memory-stripe-launch'])

export function createEmptyData(): AppData {
  return {
    schemaVersion: 4,
    memos: [],
    sync: { mode: 'local', endpointUrl: '', brainEndpointUrl: DEFAULT_BRAIN_SERVER_URL, outbox: [], developerMode: false }
  }
}

function normalizeEndpoint(value: string | undefined): string {
  return value?.trim().replace(/\/+$/, '') ?? ''
}

export function isLocalContextServerUrl(endpointUrl: string): boolean {
  try {
    const hostname = new URL(endpointUrl).hostname.toLocaleLowerCase()
    return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]' || hostname === '::1'
  } catch {
    return false
  }
}

export function inferMode(endpointUrl: string): DeploymentMode {
  return endpointUrl === '' || isLocalContextServerUrl(endpointUrl) ? 'local' : 'cloudflare'
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value : undefined
}

function mediaTime(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined
}

function isOutboxItem(value: unknown): value is CaptureOutboxItem {
  const item = value as Partial<CaptureOutboxItem> | null
  return typeof item?.capture?.id === 'string' && typeof item.capture.recordedAt === 'string' && typeof item.capture.data?.content === 'string'
}

function normalizeOutbox(outbox: unknown): CaptureOutboxItem[] {
  if (!Array.isArray(outbox)) return []
  return outbox.filter(isOutboxItem).map((item) => ({
    capture: item.capture,
    createdAt: text(item.createdAt) ?? item.capture.recordedAt,
    ...(text(item.lastError) ? { lastError: item.lastError } : {})
  }))
}

function normalizeMemo(value: unknown): PageMemo | undefined {
  const memo = value as Partial<PageMemo> | null
  const id = text(memo?.id)
  const url = text(memo?.url)
  const note = text(memo?.note)
  const createdAt = text(memo?.createdAt)
  if (!id || !url || !note || !createdAt) return undefined
  const title = text(memo?.title)
  const selectedText = text(memo?.selectedText)
  const mediaTimeSeconds = mediaTime(memo?.mediaTimeSeconds)
  return {
    id,
    url,
    ...(title ? { title } : {}),
    note,
    ...(selectedText ? { selectedText } : {}),
    ...(mediaTimeSeconds !== undefined ? { mediaTimeSeconds } : {}),
    createdAt
  }
}

/**
 * A v1–v3 memo becomes a page memo. Its id becomes the id of the capture that
 * was created for it, when that is still known (kept on the memo or in the
 * outbox), so the device copy and the server copy are recognized as one memo.
 */
function migrateLegacyMemories(memories: LegacyUrlMemory[] | undefined, outbox: LegacyOutboxItem[]): PageMemo[] {
  if (!Array.isArray(memories)) return []
  const browserTitleByCapture = new Map(outbox.map((item) => [item.capture.id, item.capture.data.context?.browser?.title]))
  const captureByMemory = new Map(outbox.filter((item) => typeof item.memoryId === 'string').map((item) => [item.memoryId as string, item.capture.id]))
  return memories.flatMap((memory) => {
    if (typeof memory?.id !== 'string' || LEGACY_SEED_MEMORY_IDS.has(memory.id)) return []
    const id = text(memory.captureId) ?? captureByMemory.get(memory.id) ?? memory.id
    const memo = normalizeMemo({ ...memory, id, title: text(memory.title) ?? browserTitleByCapture.get(id) })
    return memo ? [memo] : []
  })
}

function migrateLegacyData(stored: LegacyAppData): AppData {
  const rawEndpoint = normalizeEndpoint(stored.sync?.endpointUrl)
  // Schema v1 did not carry an explicit connection choice, so start it locally.
  // Later schemas retain the user's saved endpoint without inspecting its host.
  const endpointUrl = stored.schemaVersion === 1 ? '' : rawEndpoint
  const legacyOutbox = Array.isArray(stored.sync?.outbox) ? stored.sync.outbox.filter(isOutboxItem) as LegacyOutboxItem[] : []
  return {
    schemaVersion: 4,
    memos: migrateLegacyMemories(stored.memories, legacyOutbox),
    sync: {
      mode: stored.schemaVersion === 3 && stored.sync?.mode ? stored.sync.mode : inferMode(endpointUrl),
      endpointUrl,
      brainEndpointUrl: normalizeStoredBrainEndpoint(stored.sync?.brainEndpointUrl),
      outbox: normalizeOutbox(legacyOutbox),
      developerMode: stored.sync?.developerMode ?? false
    }
  }
}

function normalizeStoredData(stored: StoredAppData | undefined): NormalizedData {
  if (!stored) return { data: createEmptyData(), shouldPersist: false }
  if (stored.schemaVersion !== 4) return { data: migrateLegacyData(stored), shouldPersist: true, legacyBackup: stored }

  const endpointUrl = normalizeEndpoint(stored.sync?.endpointUrl)
  const data: AppData = {
    schemaVersion: 4,
    memos: Array.isArray(stored.memos) ? stored.memos.flatMap((memo) => normalizeMemo(memo) ?? []) : [],
    sync: {
      mode: stored.sync?.mode === 'cloudflare' || stored.sync?.mode === 'local' ? stored.sync.mode : inferMode(endpointUrl),
      endpointUrl,
      brainEndpointUrl: normalizeStoredBrainEndpoint(stored.sync?.brainEndpointUrl),
      outbox: normalizeOutbox(stored.sync?.outbox),
      developerMode: stored.sync?.developerMode === true
    }
  }
  return { data, shouldPersist: JSON.stringify(data) !== JSON.stringify(stored) }
}

async function migrateStoredData(stored: StoredAppData | undefined): Promise<AppData> {
  const normalized = normalizeStoredData(stored)
  if (!normalized.shouldPersist) return normalized.data
  if (normalized.legacyBackup && hasChromeStorage()) {
    // One write: the migrated data and the untouched original land together.
    await writeChromeStorage({ [STORAGE_KEY]: normalized.data, [LEGACY_BACKUP_STORAGE_KEY]: normalized.legacyBackup })
  } else if (normalized.legacyBackup) {
    writeLocalStorage({ [STORAGE_KEY]: JSON.stringify(normalized.data), [LEGACY_BACKUP_STORAGE_KEY]: JSON.stringify(normalized.legacyBackup) })
  } else {
    await saveAppData(normalized.data)
  }
  return normalized.data
}

export function normalizeData(data: StoredAppData | undefined): AppData {
  return normalizeStoredData(data).data
}

function normalizeStoredBrainEndpoint(endpointUrl: string | undefined) {
  const value = endpointUrl?.trim().replace(/\/+$/, '') ?? ''
  return value || DEFAULT_BRAIN_SERVER_URL
}
