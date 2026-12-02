/** The browser tab a memo is being attached to. */
export type ActiveTab = {
  /** Chrome's tab id, when the tab came from the browser. */
  tabId?: number
  title: string
  url: string
}

/**
 * One memo attached to the page that was in view. The unit is the page (its
 * URL), not a project or session: memos of the same page line up by time.
 */
export type PageMemo = {
  /** Also the id of the capture record sent to the Context Server. */
  id: string
  url: string
  title?: string
  note: string
  /** Text that was selected on the page when the memo was written. */
  selectedText?: string
  /** Playback position, in seconds, of the page's video when the memo was written. */
  mediaTimeSeconds?: number
  createdAt: string
}

export type BrowserContext = {
  url?: string
  title?: string
  selectedText?: string
  mediaTimeSeconds?: number
}

export type ContextCapture = {
  id: string
  recordedAt: string
  data: {
    kind: 'capture'
    content: string
    source: { client: 'chrome' }
    context?: { browser?: BrowserContext }
  }
}

/** A capture that still has to reach the Context Server. */
export type CaptureOutboxItem = {
  capture: ContextCapture
  createdAt: string
  lastError?: string
}

export type DeploymentMode = 'local' | 'cloudflare'

export type SyncState = {
  mode: DeploymentMode
  /** Empty means memos stay on this device only. */
  endpointUrl: string
  brainEndpointUrl: string
  outbox: CaptureOutboxItem[]
  developerMode: boolean
}

export type AppData = {
  schemaVersion: 4
  memos: PageMemo[]
  sync: SyncState
}

export type ChromeSurface = 'sidepanel' | 'options'
