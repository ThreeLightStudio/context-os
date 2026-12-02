import { flushOutbox } from './outboxSync'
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
