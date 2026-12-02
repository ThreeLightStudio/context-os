export const TOGGLE_SIDE_PANEL_MESSAGE = 'contextShelf:toggle-side-panel'

/** A panel younger than this was opened by the same shortcut press and must stay open. */
const JUST_OPENED_MS = 700

/**
 * Lets the keyboard shortcut close an already open side panel. The service
 * worker cannot ask Chrome whether the panel is open without losing the
 * shortcut's user gesture, so the open panel closes itself instead.
 */
export function closeSidePanelOnToggle(): () => void {
  if (typeof chrome === 'undefined' || !chrome.runtime?.onMessage || !chrome.windows?.getCurrent) return () => {}
  const openedAt = Date.now()
  const listener = (message: unknown) => {
    const toggle = message as { type?: unknown; windowId?: unknown } | null
    if (toggle?.type !== TOGGLE_SIDE_PANEL_MESSAGE || Date.now() - openedAt < JUST_OPENED_MS) return
    void chrome.windows.getCurrent().then((current) => {
      if (current.id === toggle.windowId) window.close()
    }).catch(() => {})
  }
  chrome.runtime.onMessage.addListener(listener)
  return () => chrome.runtime.onMessage.removeListener(listener)
}
