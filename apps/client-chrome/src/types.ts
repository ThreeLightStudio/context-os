export type SurfaceKind =
  | 'Store'
  | 'Money'
  | 'Code'
  | 'SNS'
  | 'Docs'
  | 'Support'
  | 'Analytics'
  | 'Admin'

export type LicensePlan = 'free' | 'pro' | 'beta'

export type SavedTab = {
  id: string
  /** Chrome's tab id, when the tab came from the browser. */
  tabId?: number
  title: string
  url: string
  domain: string
  surface: SurfaceKind
  favIconUrl?: string
}

export type Project = {
  id: string
  name: string
  color: string
  pinned?: boolean
  createdAt: string
}

export type ContextSession = {
  id: string
  projectId: string
  name: string
  note: string
  nextAction: string
  createdAt: string
  tabs: SavedTab[]
}

export type UrlMemory = {
  id: string
  projectId: string
  url: string
  domain: string
  note: string
  surface: SurfaceKind
  createdAt: string
  /** Id of the capture record created for this memo (the server record id once synced). */
  captureId?: string
  title?: string
  selectedText?: string
  mediaTimeSeconds?: number
}

export type BrowserContext = {
  url?: string
  title?: string
  selectedText?: string
  /** Playback position, in seconds, of the page's video when the memo was written. */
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

export type CaptureOutboxItem = {
  memoryId: string
  capture: ContextCapture
  createdAt: string
  lastError?: string
}

export type DeploymentMode = 'local' | 'cloudflare'

export type SyncState = {
  mode: DeploymentMode
  setupComplete: boolean
  endpointUrl: string
  brainEndpointUrl: string
  outbox: CaptureOutboxItem[]
  developerMode: boolean
}

export type LicenseState = {
  plan: LicensePlan
  key?: string
  activatedAt?: string
}

export type AppData = {
  schemaVersion: 3
  activeProjectId: string
  projects: Project[]
  sessions: ContextSession[]
  memories: UrlMemory[]
  license: LicenseState
  sync: SyncState
}

export type ChromeSurface = 'sidepanel' | 'options'

export type AppView = 'side' | 'save' | 'resume' | 'memory' | 'library' | 'license'
