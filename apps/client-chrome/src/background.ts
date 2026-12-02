import { listRemoteCaptures } from './contextCapture'
import { filterLinkedThoughtsForUrl, LinkedThoughtsLoader } from './linkedThoughts'
import { normalizeUrl } from './normalizeUrl'
import { flushOutbox } from './outboxSync'
import { formatBadgeCount, localPageNotes, mergePageNotes, pageNotesForUrl } from './pageNotes'
import { TOGGLE_SIDE_PANEL_MESSAGE } from './sidePanelToggle'
import { loadOutboxSyncState, loadStoredSettings, STORED_DATA_KEYS } from './storage'
import type { AppData } from './types'

const TOGGLE_PANEL_COMMAND = 'toggle-side-panel'
const OUTBOX_RETRY_ALARM = 'contextShelf:outbox-retry'
// Chrome does not fire alarms sooner than 30 seconds after they are created.
const MIN_ALARM_DELAY_MS = 30_000

// ── Side panel ──────────────────────────────────────────────────────────────

function openPanelOnActionClick() {
  chrome.sidePanel?.setPanelBehavior?.({ openPanelOnActionClick: true }).catch(() => {})
}

// The manifest has no popup, so the toolbar icon always opens the side panel.
// Set this on every worker start so an updated or reloaded extension keeps it.
openPanelOnActionClick()

chrome.commands.onCommand.addListener((command, tab) => {
  if (command !== TOGGLE_PANEL_COMMAND || !chrome.sidePanel || tab?.windowId == null) return
  const windowId = tab.windowId
  // sidePanel.open() only works inside the shortcut's user gesture, so it must
  // not wait on anything. It is a no-op when the panel is already open; in that
  // case the open panel receives the message below and closes itself. A panel
  // this call just created is not listening yet and stays open.
  chrome.sidePanel.open({ windowId }).catch(() => {})
  chrome.runtime.sendMessage({ type: TOGGLE_SIDE_PANEL_MESSAGE, windowId }).catch(() => {})
})

// ── Outbox sync ─────────────────────────────────────────────────────────────

async function scheduleOutboxRetry() {
  try {
    const { data, apiToken } = await loadStoredSettings()
    if (!data.sync.endpointUrl || !apiToken || data.sync.outbox.length === 0) {
      await chrome.alarms.clear(OUTBOX_RETRY_ALARM)
      return
    }
    const { nextAttemptAt } = await loadOutboxSyncState()
    await chrome.alarms.create(OUTBOX_RETRY_ALARM, { when: Math.max(nextAttemptAt, Date.now() + MIN_ALARM_DELAY_MS) })
  } catch {
    // Storage is unavailable; the next worker start schedules again.
  }
}

async function syncOutbox(force: boolean) {
  try {
    await flushOutbox({ force })
  } catch {
    // Local memos are untouched; keep the retry schedule alive below.
  }
  await scheduleOutboxRetry()
}

chrome.runtime.onInstalled.addListener(() => {
  openPanelOnActionClick()
  void syncOutbox(true)
})
chrome.runtime.onStartup.addListener(() => { void syncOutbox(true) })

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === OUTBOX_RETRY_ALARM) void syncOutbox(false)
})

self.addEventListener('online', () => { void syncOutbox(true) })

function endpointOf(value: unknown) {
  return (value as AppData | undefined)?.sync?.endpointUrl ?? ''
}

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName !== 'local') return
  const dataChange = changes[STORED_DATA_KEYS.data]
  const connectionChanged = STORED_DATA_KEYS.apiToken in changes ||
    (dataChange !== undefined && endpointOf(dataChange.oldValue) !== endpointOf(dataChange.newValue))
  if (connectionChanged) {
    // A server was just connected or replaced: send what has been waiting.
    void syncOutbox(true)
    return
  }
  if (dataChange !== undefined || STORED_DATA_KEYS.syncState in changes) void scheduleOutboxRetry()
})

// ── Toolbar badge: how many memos are attached to the page in view ──────────

const BADGE_REMOTE_CACHE_TTL_MS = 5 * 60_000
const badgeLoader = new LinkedThoughtsLoader({ cacheTtlMs: BADGE_REMOTE_CACHE_TTL_MS })

function setBadge(tabId: number, count: number) {
  // The tab may have closed in the meantime; that is not an error worth surfacing.
  chrome.action.setBadgeText({ tabId, text: formatBadgeCount(count) }).catch(() => {})
}

function isWebUrl(url: string) {
  return url.startsWith('http://') || url.startsWith('https://')
}

async function refreshBadge(tab: chrome.tabs.Tab | undefined, options: { lookUpServer: boolean }) {
  const tabId = tab?.id
  const url = tab?.url
  if (tabId == null) return
  if (!url) {
    setBadge(tabId, 0)
    return
  }
  let settings
  try {
    settings = await loadStoredSettings()
  } catch {
    return
  }
  const localNotes = pageNotesForUrl(localPageNotes(settings.data), url)
  // Show what this device knows right away; the server answer refines it.
  setBadge(tabId, localNotes.length)

  const { endpointUrl } = settings.data.sync
  if (!options.lookUpServer || !endpointUrl || !settings.apiToken || !isWebUrl(url)) return
  const config = { endpointUrl, apiToken: settings.apiToken }
  badgeLoader.load(
    normalizeUrl(url),
    async (_key, signal) => {
      const result = await listRemoteCaptures(config, { url, signal })
      return result.ok ? { ok: true, captures: filterLinkedThoughtsForUrl(result.captures, url) } : { ok: false }
    },
    (captures) => setBadge(tabId, mergePageNotes(localNotes, captures).length)
  )
}

async function refreshFocusedTabBadge() {
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true }).catch(() => [])
  await refreshBadge(tab, { lookUpServer: true })
}

/** After memos change, every visible tab's count may be stale. */
async function refreshVisibleTabBadges() {
  const tabs = await chrome.tabs.query({ active: true }).catch(() => [])
  await Promise.all(tabs.map((tab) => refreshBadge(tab, { lookUpServer: false })))
  await refreshFocusedTabBadge()
}

chrome.action.setBadgeBackgroundColor({ color: '#3d5a80' }).catch(() => {})
chrome.action.setBadgeTextColor?.({ color: '#ffffff' }).catch(() => {})

chrome.tabs.onActivated.addListener(({ tabId }) => {
  void chrome.tabs.get(tabId).then((tab) => refreshBadge(tab, { lookUpServer: true })).catch(() => {})
})
chrome.tabs.onUpdated.addListener((_tabId, changeInfo, tab) => {
  // Chrome clears a tab's badge when it navigates, so set it again once the
  // new address is known and once more when the page finished loading.
  if (changeInfo.url === undefined && changeInfo.status !== 'complete') return
  void refreshBadge(tab, { lookUpServer: tab.active })
})
chrome.windows.onFocusChanged.addListener((windowId) => {
  if (windowId !== chrome.windows.WINDOW_ID_NONE) void refreshFocusedTabBadge()
})
chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName !== 'local') return
  if (STORED_DATA_KEYS.apiToken in changes) badgeLoader.reset()
  if (STORED_DATA_KEYS.data in changes || STORED_DATA_KEYS.apiToken in changes) void refreshVisibleTabBadges()
})
void refreshVisibleTabBadges()
