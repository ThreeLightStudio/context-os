import type { ActiveTab } from './types'

function hasChromeTabs() {
  return typeof chrome !== 'undefined' && Boolean(chrome.tabs)
}

/** Outside the extension (the Vite dev server) the page itself stands in for the tab. */
function fallbackTab(): ActiveTab {
  return { title: document.title, url: window.location.href }
}

function toActiveTab(tab: chrome.tabs.Tab): ActiveTab {
  const url = tab.url || 'chrome://newtab/'
  return { ...(tab.id != null ? { tabId: tab.id } : {}), title: tab.title || url, url }
}

export async function getActiveTab(): Promise<ActiveTab> {
  if (!hasChromeTabs()) return fallbackTab()
  const tabs = await chrome.tabs.query({ active: true, currentWindow: true })
  return tabs[0] ? toActiveTab(tabs[0]) : fallbackTab()
}

/** Follows the tab in view: switching tabs, navigating, and moving between windows. */
export function subscribeToActiveTab(onChange: (tab: ActiveTab) => void): () => void {
  if (!hasChromeTabs()) return () => {}

  const refresh = () => { void getActiveTab().then(onChange).catch(() => {}) }
  const onUpdated = (_tabId: number, changeInfo: chrome.tabs.TabChangeInfo) => {
    if (changeInfo.url !== undefined || changeInfo.title !== undefined || changeInfo.status === 'complete') refresh()
  }
  const onFocusChanged = () => refresh()

  chrome.tabs.onActivated.addListener(refresh)
  chrome.tabs.onUpdated.addListener(onUpdated)
  chrome.windows?.onFocusChanged.addListener(onFocusChanged)
  return () => {
    chrome.tabs.onActivated.removeListener(refresh)
    chrome.tabs.onUpdated.removeListener(onUpdated)
    chrome.windows?.onFocusChanged.removeListener(onFocusChanged)
  }
}

export type PageContext = {
  selectedText?: string
  mediaTimeSeconds?: number
}

export const MAX_SELECTED_TEXT_CHARS = 8000
const PAGE_CONTEXT_TIMEOUT_MS = 1500

/**
 * Runs inside the page, so it must not reference anything outside its body.
 * Returns the selected text and the position of the video being watched.
 */
function collectPageContext(maxSelectedChars: number): { selectedText: string; mediaTimeSeconds: number | null } {
  const selectedText = (window.getSelection()?.toString() ?? '').trim().slice(0, maxSelectedChars)
  // While YouTube plays an ad the same <video> element reports the ad's position.
  const adPlaying = document.querySelector('.html5-video-player.ad-showing') !== null
  const videos = adPlaying ? [] : Array.from(document.querySelectorAll('video'))
    .filter((video) => Number.isFinite(video.currentTime) && video.currentTime > 0 && !video.ended)
  const playing = videos.filter((video) => !video.paused)
  // Prefer what is playing; a video paused to write the memo still counts.
  const candidates = playing.length > 0 ? playing : videos
  const area = (video: HTMLVideoElement) => video.clientWidth * video.clientHeight
  const video = candidates.sort((left, right) => area(right) - area(left))[0]
  return { selectedText, mediaTimeSeconds: video ? Math.floor(video.currentTime) : null }
}

/**
 * Reads the selection and video position from the tab being annotated. Pages
 * that refuse script injection (chrome://, the Web Store, PDFs, …) simply yield
 * no extra context: saving a memo must never depend on this.
 */
export async function readPageContext(tabId: number | undefined): Promise<PageContext> {
  if (tabId == null || typeof chrome === 'undefined' || !chrome.scripting?.executeScript) return {}
  try {
    const injection = chrome.scripting.executeScript({ target: { tabId }, func: collectPageContext, args: [MAX_SELECTED_TEXT_CHARS] })
    const timeout = new Promise<undefined>((resolve) => { setTimeout(() => resolve(undefined), PAGE_CONTEXT_TIMEOUT_MS) })
    const results = await Promise.race([injection, timeout])
    const result = results?.[0]?.result
    if (!result) return {}
    return {
      ...(typeof result.selectedText === 'string' && result.selectedText ? { selectedText: result.selectedText } : {}),
      ...(typeof result.mediaTimeSeconds === 'number' && Number.isFinite(result.mediaTimeSeconds) && result.mediaTimeSeconds >= 0
        ? { mediaTimeSeconds: result.mediaTimeSeconds }
        : {})
    }
  } catch {
    return {}
  }
}
