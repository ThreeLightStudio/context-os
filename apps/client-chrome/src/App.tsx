import { ArrowLeft, CalendarDays, Check, Cloud, CloudOff, Copy, Link2, LogIn, Play, RefreshCw, Search, Send, Settings, Sparkles, Trash2, X } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { getActiveTab, readPageContext, subscribeToActiveTab } from './chromeApi'
import { getBrowserTimeZone, getLocalDate, normalizeBrainEndpointUrl, runDailySummary } from './brainCapture'
import type { DailySummaryResult } from './brainCapture'
import { DEFAULT_BRAIN_SERVER_URL } from './config'
import { connectionLabel, connectWithConnectionString, connectWithLogin, disconnectContextServer } from './connection'
import { looksLikeConnectionString, parseServerAddress } from './connectionString'
import { createMemoCapture, deleteRemoteCapture, listRemoteCaptures } from './contextCapture'
import type { RemoteCapture } from './contextCapture'
import { getDraft, removeDraft, setDraft } from './drafts'
import { filterLinkedThoughtsForUrl, LinkedThoughtsLoader } from './linkedThoughts'
import { createI18n, resolveLocale } from './i18n'
import { normalizeUrl } from './normalizeUrl'
import { formatMediaTime, isNoteForUrl, localPageNotes, mergePageNotes, noteOpenUrl, pageNotesForUrl } from './pageNotes'
import type { PageNote } from './pageNotes'
import type { LocalePreference } from './i18n'
import { flushOutbox } from './outboxSync'
import { quoteAfterDismiss, quoteAfterRead, selectedTextForSave, UNREAD_QUOTE } from './quotePreview'
import type { QuotePreviewState } from './quotePreview'
import { closeSidePanelOnToggle } from './sidePanelToggle'
import { loadDrafts, loadLocalePreference, loadStoredSettings, saveLocalePreference, subscribeToLocalePreferenceChanges, subscribeToStoredSettingsChanges, updateAppData, updateDrafts, updateStoredSettings } from './storage'
import { copyTextToClipboard, filterThoughtsForCopy, formatPageNotesForClipboard, formatThoughtsForClipboard, getThoughtCopyRange } from './thoughtExport'
import type { ActiveTab, AppData, CaptureOutboxItem, ChromeSurface, PageMemo } from './types'
import type { ThoughtCopyRange } from './thoughtExport'

type Screen = 'capture' | 'settings' | 'thoughts' | 'summary'
type StorageLoadState = 'loading' | 'ready' | 'error'

const DRAFT_SAVE_DELAY_MS = 400

export function canCaptureOnUrl(url: string | undefined) {
  if (!url) return false
  try {
    const destination = new URL(url)
    return destination.protocol !== 'chrome:' || (destination.hostname === 'newtab' && destination.pathname === '/')
  } catch {
    return false
  }
}

export function App({ surface }: { surface: ChromeSurface }) {
  const [localePreference, setLocalePreference] = useState<LocalePreference>('auto')
  const locale = resolveLocale(localePreference)
  const { t, formatDate } = useMemo(() => createI18n(locale), [locale])
  const [data, setData] = useState<AppData | null>(null)
  const [storageLoadState, setStorageLoadState] = useState<StorageLoadState>('loading')
  const [storageError, setStorageError] = useState('')
  const [activeTab, setActiveTab] = useState<ActiveTab | null>(null)
  const [note, setNote] = useState('')
  const [screen, setScreen] = useState<Screen>('capture')
  const [apiToken, setApiToken] = useState('')
  const [connectionInput, setConnectionInput] = useState('')
  const [brainEndpoint, setBrainEndpoint] = useState('')
  const [brainApiToken, setBrainApiToken] = useState('')
  const [brainTokenInput, setBrainTokenInput] = useState('')
  const [status, setStatus] = useState('')
  const [connectionStatus, setConnectionStatus] = useState('')
  const [connectionChecking, setConnectionChecking] = useState(false)
  const [thoughts, setThoughts] = useState<RemoteCapture[]>([])
  const [thoughtQuery, setThoughtQuery] = useState('')
  const [thoughtUrlFilter, setThoughtUrlFilter] = useState('')
  const [thoughtStatus, setThoughtStatus] = useState('')
  const [copyStart, setCopyStart] = useState('')
  const [copyEnd, setCopyEnd] = useState('')
  const [copyStatus, setCopyStatus] = useState('')
  const [linkedThoughts, setLinkedThoughts] = useState<RemoteCapture[]>([])
  const [summaryDate, setSummaryDate] = useState(() => getLocalDate())
  const [summaryResult, setSummaryResult] = useState<DailySummaryResult | null>(null)
  const [summaryStatus, setSummaryStatus] = useState('')
  const [summaryLoading, setSummaryLoading] = useState(false)
  const [settingsChangedElsewhere, setSettingsChangedElsewhere] = useState(false)
  const activeTabUrlRef = useRef<string | undefined>(undefined)
  const noteRef = useRef('')
  const savingRef = useRef(false)
  const activeTabRef = useRef<ActiveTab | null>(null)
  const noteInputRef = useRef<HTMLTextAreaElement>(null)
  /** The quote shown above the input; `quoteText` mirrors it for rendering. */
  const quoteRef = useRef<QuotePreviewState>(UNREAD_QUOTE)
  const quoteReadSeqRef = useRef(0)
  /** The preview read in flight, so a save started right after it waits for what will be shown. */
  const quotePendingRef = useRef<Promise<void> | undefined>(undefined)
  const [quoteText, setQuoteText] = useState<string | undefined>(undefined)
  const draftTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  /** True while the input holds edits that are not in the drafts store yet. */
  const draftDirtyRef = useRef(false)
  const screenRef = useRef<Screen>('capture')
  const tRef = useRef(t)
  const settingsDirtyRef = useRef(false)
  const brainSettingsDirtyRef = useRef(false)
  const linkedThoughtsLoaderRef = useRef<LinkedThoughtsLoader | null>(null)
  if (!linkedThoughtsLoaderRef.current) linkedThoughtsLoaderRef.current = new LinkedThoughtsLoader()
  const linkedThoughtsLoader = linkedThoughtsLoaderRef.current

  useEffect(() => {
    tRef.current = t
  }, [t])

  useEffect(() => {
    let active = true
    void loadLocalePreference().then((preference) => {
      if (active) setLocalePreference(preference)
    }).catch(() => {})
    const unsubscribe = subscribeToLocalePreferenceChanges(() => {
      void loadLocalePreference().then((preference) => {
        if (active) setLocalePreference(preference)
      }).catch(() => {})
    })
    return () => {
      active = false
      unsubscribe()
    }
  }, [])

  useEffect(() => {
    document.documentElement.lang = locale
  }, [locale])

  useEffect(() => {
    noteRef.current = note
  }, [note])

  useEffect(() => {
    screenRef.current = screen
  }, [screen])

  const refreshStoredSettings = useCallback(async (options: { initial?: boolean; replaceSettingsForm?: boolean } = {}) => {
    if (options.initial) {
      setStorageLoadState('loading')
      setStorageError('')
    }
    try {
      const stored = await loadStoredSettings()
      setData(stored.data)
      // The connection is applied as soon as it is pasted, so it is never a pending form value.
      setApiToken(stored.apiToken)
      const preserveSettingsForm = screenRef.current === 'settings' && settingsDirtyRef.current && !options.replaceSettingsForm
      if (preserveSettingsForm) {
        setSettingsChangedElsewhere(true)
      } else {
        setBrainEndpoint(stored.data.sync.brainEndpointUrl)
        setBrainApiToken(stored.brainApiToken)
        setSettingsChangedElsewhere(false)
      }
      setStorageLoadState('ready')
    } catch {
      setStorageLoadState('error')
      setStorageError(tRef.current('app.storageErrorDescription'))
    }
  }, [])

  useEffect(() => {
    void refreshStoredSettings({ initial: true, replaceSettingsForm: true })
    const unsubscribe = subscribeToStoredSettingsChanges(() => { void refreshStoredSettings() })
    void getActiveTab().then(setActiveTab)
    const unsubscribeActiveTab = subscribeToActiveTab(setActiveTab)
    return () => {
      unsubscribe()
      unsubscribeActiveTab()
    }
  }, [refreshStoredSettings])

  const update = useCallback(async (mutate: (current: AppData) => AppData) => {
    const next = await updateAppData(mutate)
    setData(next)
    return next
  }, [])

  /** Writes the input's text as the draft of a page (or removes it when blank). Never blocks typing or saving. */
  const persistDraft = useCallback((url: string, text: string) => {
    clearTimeout(draftTimerRef.current)
    draftTimerRef.current = undefined
    draftDirtyRef.current = false
    const now = Date.now()
    void updateDrafts((current) => setDraft(current, url, text, now)).catch(() => {})
  }, [])

  const clearDraft = useCallback((url: string) => {
    clearTimeout(draftTimerRef.current)
    draftTimerRef.current = undefined
    draftDirtyRef.current = false
    void updateDrafts((current) => removeDraft(current, url)).catch(() => {})
  }, [])

  const flushDraft = useCallback(() => {
    const url = activeTabUrlRef.current
    if (url && draftDirtyRef.current) persistDraft(url, noteRef.current)
  }, [persistDraft])

  const changeNote = (value: string) => {
    setNote(value)
    noteRef.current = value
    draftDirtyRef.current = true
    clearTimeout(draftTimerRef.current)
    draftTimerRef.current = setTimeout(flushDraft, DRAFT_SAVE_DELAY_MS)
  }

  useEffect(() => {
    // The panel can be closed at any moment: write what is typed as soon as it is hidden.
    const onVisibilityChange = () => { if (document.visibilityState === 'hidden') flushDraft() }
    document.addEventListener('visibilitychange', onVisibilityChange)
    window.addEventListener('pagehide', flushDraft)
    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange)
      window.removeEventListener('pagehide', flushDraft)
    }
  }, [flushDraft])

  const setQuoteState = useCallback((next: QuotePreviewState) => {
    quoteRef.current = next
    setQuoteText(next.text)
  }, [])

  /** Reads the selection of the page in view once, to show what a memo saved now would quote. */
  const refreshQuote = useCallback(() => {
    const tab = activeTabRef.current
    if (!tab || screenRef.current !== 'capture' || !canCaptureOnUrl(tab.url)) return Promise.resolve()
    const readSeq = ++quoteReadSeqRef.current
    // Failing to read (chrome://, Web Store, …) just means there is nothing to show.
    const pending = readPageContext(tab.tabId).then((context) => {
      if (readSeq !== quoteReadSeqRef.current) return
      setQuoteState(quoteAfterRead(quoteRef.current, context.selectedText))
    }).catch(() => {})
    quotePendingRef.current = pending
    return pending
  }, [setQuoteState])

  useEffect(() => {
    activeTabRef.current = activeTab
  }, [activeTab])

  // A different page or tab has a different selection: drop the preview.
  const activePageKey = activeTab ? normalizeUrl(activeTab.url) : undefined
  const activeTabId = activeTab?.tabId
  useEffect(() => {
    quoteReadSeqRef.current += 1
    setQuoteState(UNREAD_QUOTE)
    if (activePageKey !== undefined && document.activeElement === noteInputRef.current) void refreshQuote()
  }, [activePageKey, activeTabId, refreshQuote, setQuoteState])

  useEffect(() => {
    const onVisibilityChange = () => { if (document.visibilityState === 'visible') void refreshQuote() }
    // Clicking anywhere in the panel after selecting on the page (the save
    // button included) refreshes the preview, not only focusing the input.
    const onWindowFocus = () => { void refreshQuote() }
    document.addEventListener('visibilitychange', onVisibilityChange)
    window.addEventListener('focus', onWindowFocus)
    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange)
      window.removeEventListener('focus', onWindowFocus)
    }
  }, [refreshQuote])

  useEffect(() => surface === 'sidepanel' ? closeSidePanelOnToggle() : undefined, [surface])

  const linkedEndpointUrl = data?.sync.endpointUrl ?? ''

  const loadLinkedThoughts = useCallback(async (url: string, signal: AbortSignal) => {
    if (!linkedEndpointUrl || !apiToken) {
      return { ok: false as const }
    }
    const result = await listRemoteCaptures({ endpointUrl: linkedEndpointUrl, apiToken }, { url, signal })
    return result.ok
      ? { ok: true as const, captures: filterLinkedThoughtsForUrl(result.captures, url) }
      : { ok: false as const }
  }, [apiToken, linkedEndpointUrl])

  const loadLinkedThoughtsForTab = useCallback((url: string) => {
    // Cache by page identity, but ask the server with the address as it is so
    // an older Worker that only matches exact strings still finds its records.
    linkedThoughtsLoader.load(normalizeUrl(url), (_key, signal) => loadLinkedThoughts(url, signal), setLinkedThoughts)
  }, [linkedThoughtsLoader, loadLinkedThoughts])

  const refreshLinkedThoughtsForUrl = useCallback((url: string | undefined) => {
    if (!url) return
    linkedThoughtsLoader.invalidate(normalizeUrl(url))
    const currentUrl = activeTabUrlRef.current
    if (currentUrl && normalizeUrl(currentUrl) === normalizeUrl(url)) loadLinkedThoughtsForTab(currentUrl)
  }, [linkedThoughtsLoader, loadLinkedThoughtsForTab])

  const syncPending = useCallback(async (reason: 'save' | 'manual' | 'background') => {
    let result
    try {
      result = await flushOutbox({ force: true })
    } catch {
      if (reason !== 'background') setStatus(t('capture.pendingStateSaveError'))
      return
    }
    try {
      setData((await loadStoredSettings()).data)
    } catch {
      // The storage listener refreshes the view once storage is readable again.
    }
    if (result.status === 'flushed' && result.sentCaptureIds.length > 0) {
      linkedThoughtsLoader.reset()
      const currentUrl = activeTabUrlRef.current
      if (currentUrl) loadLinkedThoughtsForTab(currentUrl)
    }
    if (reason === 'background') return
    if (result.status === 'not-configured') setStatus(t('capture.savedLocally'))
    else if (result.status === 'flushed' && result.lastError) setStatus(t('capture.queued', { error: result.lastError }))
    else if (result.status === 'flushed' && result.pending === 0) setStatus(reason === 'manual' ? t('settings.retryAll') : t('capture.remoteSaved'))
    else setStatus(t('capture.savedPending'))
  }, [linkedThoughtsLoader, loadLinkedThoughtsForTab, t])

  useEffect(() => {
    if (storageLoadState !== 'ready') return
    // Catch up when a surface opens and whenever the network comes back.
    void syncPending('background')
    const onOnline = () => { void syncPending('background') }
    window.addEventListener('online', onOnline)
    return () => window.removeEventListener('online', onOnline)
  }, [storageLoadState, syncPending])

  const saveCapture = useCallback(async () => {
    if (!data || !activeTab) {
      setStatus(t('capture.noActiveTab'))
      return
    }
    if (!canCaptureOnUrl(activeTab.url)) {
      setStatus(t('capture.unsupportedPage'))
      return
    }
    if (!note.trim()) {
      setStatus(t('capture.emptyNote'))
      return
    }

    if (savingRef.current) return
    savingRef.current = true
    try {
      // The video position is a bonus: pages that block script injection
      // return nothing and the memo is saved all the same. The quote is the one
      // shown in the preview; only when no preview was read is it read here.
      // A preview read started by the click that triggered this save finishes first.
      await quotePendingRef.current
      const pageContext = await readPageContext(activeTab.tabId)
      const selectedText = selectedTextForSave(quoteRef.current, pageContext.selectedText)
      const memo: PageMemo = {
        id: crypto.randomUUID(),
        url: activeTab.url,
        ...(activeTab.title ? { title: activeTab.title } : {}),
        note: note.trim(),
        ...(selectedText ? { selectedText } : {}),
        ...(pageContext.mediaTimeSeconds !== undefined ? { mediaTimeSeconds: pageContext.mediaTimeSeconds } : {}),
        createdAt: new Date().toISOString()
      }

      let outboxItem: CaptureOutboxItem
      try {
        outboxItem = { capture: createMemoCapture(memo), createdAt: memo.createdAt }
      } catch (error) {
        setStatus(error instanceof Error ? error.message : t('capture.createError'))
        return
      }

      try {
        await update((current) => ({
          ...current,
          memos: [memo, ...current.memos],
          sync: { ...current.sync, outbox: [outboxItem, ...current.sync.outbox] }
        }))
      } catch {
        setStatus(t('capture.saveError'))
        return
      }
      // The memo is safe on this device from here on; sending is best effort.
      clearDraft(memo.url)
      // The quote was used for this memo; the next one starts from a fresh read.
      quoteReadSeqRef.current += 1
      setQuoteState(UNREAD_QUOTE)
      if (document.activeElement === noteInputRef.current) void refreshQuote()
      const currentUrl = activeTabUrlRef.current
      if (!currentUrl || normalizeUrl(currentUrl) === normalizeUrl(memo.url)) {
        setNote('')
        noteRef.current = ''
      }
      setStatus(t('capture.savedLocally'))
    } finally {
      savingRef.current = false
    }
    await syncPending('save')
  }, [activeTab, clearDraft, data, note, refreshQuote, setQuoteState, syncPending, t, update])

  const markSettingsDirty = () => {
    settingsDirtyRef.current = true
  }

  const markBrainSettingsDirty = () => {
    brainSettingsDirtyRef.current = true
    markSettingsDirty()
  }

  const updateLocalePreference = async (preference: LocalePreference) => {
    if (preference === localePreference) return
    const previousPreference = localePreference
    setLocalePreference(preference)
    try {
      await saveLocalePreference(preference)
      setStatus(createI18n(resolveLocale(preference)).t('settings.languageSaved'))
    } catch {
      setLocalePreference(previousPreference)
      setStatus(tRef.current('settings.languageSaveError'))
    }
  }

  const openSettings = () => {
    settingsDirtyRef.current = false
    brainSettingsDirtyRef.current = false
    setSettingsChangedElsewhere(false)
    setScreen('settings')
  }

  const reloadSettingsForm = () => {
    settingsDirtyRef.current = false
    brainSettingsDirtyRef.current = false
    setSettingsChangedElsewhere(false)
    void refreshStoredSettings({ replaceSettingsForm: true })
  }

  const updateDeveloperMode = async (developerMode: boolean) => {
    if (!data) return
    try {
      await update((current) => ({ ...current, sync: { ...current.sync, developerMode } }))
    } catch {
      setStatus(t('settings.developerModeSaveError'))
    }
  }

  const saveSettings = async () => {
    if (!data) return
    try {
      const brainEndpointUrl = brainEndpoint.trim() ? normalizeBrainEndpointUrl(brainEndpoint) : DEFAULT_BRAIN_SERVER_URL
      const nextBrainApiToken = brainTokenInput.trim() || brainApiToken
      const { data: next } = await updateStoredSettings((current) => ({
        ...current,
        sync: { ...current.sync, brainEndpointUrl }
      }), { brainApiToken: nextBrainApiToken })
      setData(next)
      setBrainApiToken(nextBrainApiToken)
      setBrainTokenInput('')
      setBrainEndpoint(brainEndpointUrl)
      setStatus(t('settings.saved'))
      settingsDirtyRef.current = false
      brainSettingsDirtyRef.current = false
      setScreen('capture')
    } catch (error) {
      setStatus(error instanceof Error ? error.message : t('settings.invalidServerAddress'))
    }
  }

  /** Paste one line, and the server is connected: validate, store, then ask the server once. */
  const connect = async (input: string) => {
    if (connectionChecking) return
    setConnectionChecking(true)
    setConnectionStatus(t('settings.connectionSaving'))
    try {
      const result = await connectWithConnectionString(input)
      if (result.status === 'invalid') {
        setConnectionStatus(t(`connection.invalid.${result.reason}`))
        return
      }
      if (result.status === 'storage-error') {
        setConnectionStatus(t('settings.connectionSaveError'))
        return
      }
      // Never keep the pasted line around: it contains the token.
      setConnectionInput('')
      setData(result.data)
      setApiToken(result.apiToken)
      setConnectionStatus(result.check.ok ? t('connection.connected') : t(`connection.check.${result.check.kind}`))
    } finally {
      setConnectionChecking(false)
    }
  }

  /** A server address alone: sign in at the server and let it issue the token. */
  const signIn = async (input: string) => {
    if (connectionChecking) return
    setConnectionChecking(true)
    setConnectionStatus(t('login.waiting'))
    try {
      const result = await connectWithLogin(input)
      if (result.status === 'invalid') {
        setConnectionStatus(t(`connection.invalid.${result.reason}`))
        return
      }
      if (result.status === 'storage-error') {
        setConnectionStatus(t('settings.connectionSaveError'))
        return
      }
      if (result.status === 'login-failed') {
        const message = t(`login.failed.${result.reason}`)
        setConnectionStatus(result.detail ? `${message} (${result.detail})` : message)
        return
      }
      setConnectionInput('')
      setData(result.data)
      setApiToken(result.apiToken)
      setConnectionStatus(t('login.connected'))
    } finally {
      setConnectionChecking(false)
    }
  }

  const disconnect = async () => {
    try {
      const result = await disconnectContextServer()
      setData(result.data)
      setApiToken('')
      setConnectionInput('')
      setConnectionStatus(t(result.serverToken === 'revoked' ? 'connection.disconnectedRevoked' : result.serverToken === 'revoke-failed' ? 'connection.disconnectedRevokeFailed' : 'connection.disconnected'))
    } catch {
      setConnectionStatus(t('connection.disconnectError'))
    }
  }

  const clearBrainApiToken = async () => {
    if (!data) return
    try {
      await updateStoredSettings((current) => current, { brainApiToken: '' })
      setBrainApiToken('')
      setBrainTokenInput('')
      setStatus(t('settings.brainTokenDeleted'))
    } catch {
      setStatus(t('settings.brainTokenDeleteError'))
    }
  }

  const retryPending = () => syncPending('manual')

  const loadThoughts = useCallback(async () => {
    if (!data?.sync.endpointUrl || !apiToken) {
      // Without a server the list is simply the memos stored on this device.
      setThoughtStatus('')
      setThoughts([])
      return
    }
    setThoughtStatus(t('thoughts.loading'))
    const result = await listRemoteCaptures({ endpointUrl: data.sync.endpointUrl, apiToken })
    if (result.ok) {
      setThoughts(result.captures)
      setThoughtStatus('')
    } else {
      setThoughts([])
      setThoughtStatus(t('thoughts.loadError', { error: result.error }))
    }
  }, [apiToken, data, t])

  useEffect(() => {
    linkedThoughtsLoader.reset()
    setLinkedThoughts([])
  }, [apiToken, linkedEndpointUrl, linkedThoughtsLoader])

  useEffect(() => () => linkedThoughtsLoader.cancel(), [linkedThoughtsLoader])

  useEffect(() => {
    const currentUrl = activeTab?.url
    if (!currentUrl) {
      linkedThoughtsLoader.cancel()
      setLinkedThoughts([])
      activeTabUrlRef.current = undefined
      return
    }
    const previousUrl = activeTabUrlRef.current
    activeTabUrlRef.current = currentUrl
    // A new timestamp or tracking parameter is still the same page: keep the
    // draft and the visible memos, and only start over on a different page.
    const samePage = previousUrl !== undefined && normalizeUrl(previousUrl) === normalizeUrl(currentUrl)
    if (!samePage) {
      // Keep what was being written for the page left, and bring back what was
      // written for the page arrived at.
      if (previousUrl && draftDirtyRef.current) persistDraft(previousUrl, noteRef.current)
      setNote('')
      noteRef.current = ''
      draftDirtyRef.current = false
      setLinkedThoughts([])
      void loadDrafts().then((drafts) => {
        const draft = getDraft(drafts, currentUrl, Date.now())
        // Skip it when the user already typed, or moved on, while it loaded.
        if (!draft || noteRef.current !== '' || activeTabUrlRef.current !== currentUrl) return
        setNote(draft)
        noteRef.current = draft
      }).catch(() => {})
    }
    loadLinkedThoughtsForTab(currentUrl)
  }, [activeTab?.url, linkedThoughtsLoader, loadLinkedThoughtsForTab, persistDraft])

  const localNotes = useMemo(() => data ? localPageNotes(data) : [], [data])
  const currentPageNotes = useMemo(
    () => activeTab?.url ? mergePageNotes(pageNotesForUrl(localNotes, activeTab.url), pageNotesForUrl(linkedThoughts, activeTab.url)) : [],
    [activeTab?.url, linkedThoughts, localNotes]
  )
  const allNotes = useMemo(() => mergePageNotes(localNotes, thoughts), [localNotes, thoughts])

  const openThoughts = () => {
    setThoughtUrlFilter('')
    setScreen('thoughts')
    void loadThoughts()
  }

  const openSummary = () => {
    setSummaryDate(getLocalDate())
    setSummaryStatus('')
    setScreen('summary')
  }

  const createSummary = async () => {
    if (summaryLoading) return
    setSummaryLoading(true)
    setSummaryResult(null)
    setSummaryStatus('')
    try {
      const result = await runDailySummary({ endpointUrl: data?.sync.brainEndpointUrl ?? brainEndpoint, apiToken: brainApiToken }, {
        date: summaryDate,
        timezone: getBrowserTimeZone()
      })
      setSummaryResult(result)
    } catch (error) {
    setSummaryStatus(error instanceof Error ? error.message : t('summary.createError'))
    } finally {
      setSummaryLoading(false)
    }
  }

  /** Goes back to the page a memo was written on (a video reopens at the noted moment). */
  const openNotePage = async (thought: PageNote) => {
    const url = noteOpenUrl(thought)
    if (!url) {
      setThoughtStatus(t('thoughts.linkMissing'))
      return
    }
    try {
      const destination = new URL(url)
      const isWebLink = destination.protocol === 'http:' || destination.protocol === 'https:'
      const isNewTab = destination.protocol === 'chrome:' && destination.hostname === 'newtab' && destination.pathname === '/'
      if (!isWebLink && !isNewTab) throw new Error('unsupported link')
      if (typeof chrome !== 'undefined' && chrome.tabs?.create) {
        await chrome.tabs.create(isNewTab ? { active: true } : { url: destination.toString(), active: true })
      } else if (!window.open(isNewTab ? 'about:blank' : destination.toString(), '_blank', 'noopener,noreferrer')) {
        throw new Error('blocked')
      }
      setThoughtStatus('')
    } catch {
      setThoughtStatus(t('thoughts.linkFailed'))
    }
  }

  const deleteThought = async (thought: RemoteCapture) => {
    if (!data?.sync.endpointUrl || !apiToken || !data.sync.developerMode) return
    if (!window.confirm(t('thoughts.confirmDelete'))) return
    const result = await deleteRemoteCapture({ endpointUrl: data.sync.endpointUrl, apiToken }, thought.id)
    if (result.ok) {
      refreshLinkedThoughtsForUrl(thought.data.context?.browser?.url)
      setThoughts((current) => current.filter((item) => item.id !== thought.id))
      setThoughtStatus(t('thoughts.deleted'))
    } else {
      setThoughtStatus(t('thoughts.deleteError', { error: result.error }))
    }
  }

  const copyThoughts = async (rangeType: ThoughtCopyRange) => {
    const range = getThoughtCopyRange(rangeType, new Date(), copyStart, copyEnd, locale)
    if ('error' in range) {
      setCopyStatus(range.error)
      return
    }

    const matchingThoughts = filterThoughtsForCopy(allNotes, range)
    try {
      await copyTextToClipboard(formatThoughtsForClipboard(matchingThoughts, range.label, locale), locale)
    setCopyStatus(t('thoughts.copySuccess', { label: range.label, count: matchingThoughts.length }))
    } catch (error) {
      setCopyStatus(error instanceof Error ? t('thoughts.copyErrorWithReason', { error: error.message }) : t('thoughts.copyError'))
    }
  }

  /** Copies the memos listed under the input, including those not yet sent to the server. */
  const copyPageNotes = async () => {
    if (!activeTab || currentPageNotes.length === 0) return
    try {
      await copyTextToClipboard(formatPageNotesForClipboard(currentPageNotes, { title: activeTab.title, url: activeTab.url }, locale), locale)
      setStatus(t('capture.copyPageNotesSuccess', { count: currentPageNotes.length }))
    } catch (error) {
      setStatus(error instanceof Error ? t('thoughts.copyErrorWithReason', { error: error.message }) : t('thoughts.copyError'))
    }
  }

  if (storageLoadState === 'error') {
    return (
      <main className="capture-shell">
        <section className="capture-card storage-error" role="alert">
          <p className="eyebrow">{t('app.storageErrorEyebrow')}</p>
          <h1>{t('app.storageErrorTitle')}</h1>
          <p>{storageError}</p>
          <button className="primary-button" type="button" onClick={() => void refreshStoredSettings({ initial: true, replaceSettingsForm: true })}>{t('app.retry')}</button>
        </section>
      </main>
    )
  }

  if (storageLoadState !== 'ready' || !data) return <main className="capture-shell"><p>{t('app.storageLoading')}</p></main>

  const canCapture = !activeTab || canCaptureOnUrl(activeTab.url)
  const visibleThoughts = allNotes.filter((thought) =>
    thought.data.content.toLocaleLowerCase().includes(thoughtQuery.trim().toLocaleLowerCase()) &&
    (!thoughtUrlFilter || isNoteForUrl(thought, thoughtUrlFilter))
  )
  const noteMeta = (thought: PageNote) => (
    <>
      {formatDate(new Date(thought.recordedAt), { dateStyle: 'medium', timeStyle: 'short' })}
      {thought.data.context?.browser?.mediaTimeSeconds !== undefined
        ? <span className="media-time" title={t('notes.mediaTime')}><Play size={11} aria-hidden="true" /><span className="sr-only">{t('notes.mediaTime')} </span>{formatMediaTime(thought.data.context.browser.mediaTimeSeconds)}</span>
        : null}
      {thought.local === 'pending' ? <span className="note-pending"><CloudOff size={11} aria-hidden="true" />{t('notes.pending')}</span> : null}
    </>
  )
  const noteQuote = (thought: PageNote) => thought.data.context?.browser?.selectedText
    ? <blockquote className="note-quote">{thought.data.context.browser.selectedText}</blockquote>
    : null

  return (
    <main className="capture-shell">
      {screen === 'settings' ? (
        <section className="capture-card" aria-labelledby="settings-title">
          <header className="capture-header">
            <button className="icon-button" type="button" aria-label={t('app.backToCapture')} onClick={() => setScreen('capture')}><ArrowLeft size={17} /></button>
            <div><p className="eyebrow">Context OS</p><h1 id="settings-title">{t('settings.title')}</h1></div>
          </header>
          {settingsChangedElsewhere ? <div className="settings-conflict" role="status"><span>{t('settings.conflict')}</span><button type="button" onClick={reloadSettingsForm}>{t('settings.reload')}</button></div> : null}
          <div className="settings-section-heading"><p className="eyebrow">{t('settings.languageEyebrow')}</p><h2>{t('settings.languageTitle')}</h2></div>
          <label className="capture-field">
            <span>{t('settings.languageLabel')}</span>
            <select value={localePreference} onChange={(event) => void updateLocalePreference(event.target.value as LocalePreference)}>
              <option value="auto">{t('settings.languageAuto')}</option>
              <option value="ko">{t('settings.languageKorean')}</option>
              <option value="en">{t('settings.languageEnglish')}</option>
            </select>
          </label>
          <div className="settings-section-heading"><p className="eyebrow">{t('settings.storageEyebrow')}</p><h2>{t('settings.storageTitle')}</h2></div>
          {data.sync.endpointUrl && apiToken ? (
            <>
              <p className="secret-status" role="status"><Cloud size={14} aria-hidden="true" /> <strong>{t('connection.connectedTo')}</strong> {connectionLabel(data.sync.endpointUrl)}</p>
              <p className="help-text">{t('connection.connectedHelp')}</p>
            </>
          ) : <p className="help-text">{t('connection.notConnectedHelp')}</p>}
          <label className="capture-field settings-token-field">
            <span>{data.sync.endpointUrl && apiToken ? t('connection.replaceLabel') : t('connection.label')}</span>
            <input
              // An address is not secret; a line carrying a token is masked.
              type={looksLikeConnectionString(connectionInput) ? 'password' : 'text'}
              value={connectionInput}
              disabled={connectionChecking}
              onChange={(event) => { setConnectionInput(event.target.value); setConnectionStatus('') }}
              onPaste={(event) => {
                const pasted = event.clipboardData.getData('text').trim()
                if (!pasted) return
                event.preventDefault()
                setConnectionInput(pasted)
                setConnectionStatus('')
                // A connection string connects as soon as it is pasted; an
                // address waits for the sign-in button, which opens a window.
                if (looksLikeConnectionString(pasted)) void connect(pasted)
              }}
              onKeyDown={(event) => {
                if (event.key !== 'Enter') return
                event.preventDefault()
                void (looksLikeConnectionString(connectionInput) ? connect(connectionInput) : signIn(connectionInput))
              }}
              placeholder="https://context.example.com"
              inputMode="url"
              autoComplete="off"
              spellCheck={false}
            />
          </label>
          <p className="help-text">{t('connection.formatHelp')}</p>
          {looksLikeConnectionString(connectionInput)
            ? <button className="secondary-button" type="button" disabled={connectionChecking} onClick={() => void connect(connectionInput)}>{connectionChecking ? <><RefreshCw size={17} className="spin" />{t('settings.connectionSaving')}</> : <><Cloud size={17} />{t('connection.connect')}</>}</button>
            : <button className="secondary-button" type="button" disabled={connectionChecking || !parseServerAddress(connectionInput).ok} onClick={() => void signIn(connectionInput)}>{connectionChecking ? <><RefreshCw size={17} className="spin" />{t('login.waiting')}</> : <><LogIn size={17} />{t('login.button')}</>}</button>}
          {connectionStatus ? <p className="connection-status" role="status">{connectionStatus}</p> : null}
          {data.sync.endpointUrl || apiToken ? <button className="danger-button" type="button" onClick={() => void disconnect()}>{t('connection.disconnect')}</button> : null}
          <div className="settings-divider" />
          <div className="settings-section-heading"><p className="eyebrow">{t('settings.intelligenceEyebrow')}</p><h2>{t('settings.brainServer')}</h2></div>
          <label className="capture-field">
            <span>{t('settings.brainEndpoint')}</span>
            <input value={brainEndpoint} onChange={(event) => { markBrainSettingsDirty(); setBrainEndpoint(event.target.value) }} placeholder="http://127.0.0.1:17002" inputMode="url" />
          </label>
          <label className="capture-field settings-token-field">
            <span>{t('settings.brainApiToken')}</span>
            <input
              type="password"
              value={brainTokenInput}
              onChange={(event) => { markBrainSettingsDirty(); setBrainTokenInput(event.target.value) }}
              placeholder={brainApiToken ? t('settings.apiTokenConfiguredPlaceholder') : t('settings.optional')}
              autoComplete="new-password"
              spellCheck={false}
            />
          </label>
          <p className="secret-status" role="status"><strong>Brain token</strong>{brainApiToken ? ` ${t('settings.configured')}` : ` ${t('settings.brainTokenOptional')}`}</p>
          <p className="help-text">{t('settings.brainHelp')}</p>
          <label className="developer-mode">
            <input
              type="checkbox"
              checked={data.sync.developerMode}
              onChange={(event) => void updateDeveloperMode(event.target.checked)}
            />
            <span><strong>{t('settings.developerMode')}</strong>{t('settings.developerModeDescription')}</span>
          </label>
          <button className="primary-button" type="button" onClick={() => void saveSettings()}><Check size={17} />{t('settings.save')}</button>
          {brainApiToken ? <button className="danger-button" type="button" onClick={() => void clearBrainApiToken()}>{t('settings.deleteBrainToken')}</button> : null}
          {data.sync.outbox.length > 0 ? <button className="secondary-button" type="button" onClick={() => void retryPending()}><Cloud size={17} />{t('settings.retryPending', { count: data.sync.outbox.length })}</button> : null}
        </section>
      ) : screen === 'summary' ? (
        <section className="capture-card" aria-labelledby="summary-title">
          <header className="capture-header">
            <button className="icon-button" type="button" aria-label={t('app.backToCapture')} onClick={() => setScreen('capture')}><ArrowLeft size={17} /></button>
            <div><p className="eyebrow">{t('settings.brainServer')}</p><h1 id="summary-title">{t('summary.title')}</h1></div>
            <Sparkles size={20} aria-hidden="true" className="summary-icon" />
          </header>
          <label className="capture-field summary-date-field">
            <span><CalendarDays size={14} aria-hidden="true" />{t('summary.date')} · {getBrowserTimeZone()}</span>
            <input type="date" value={summaryDate} onChange={(event) => { setSummaryDate(event.target.value); setSummaryResult(null); setSummaryStatus('') }} />
          </label>
          <p className="summary-intro">{t('summary.intro')}</p>
          <button className="primary-button" type="button" onClick={() => void createSummary()} disabled={summaryLoading || !summaryDate}>
            {summaryLoading ? <><Sparkles size={17} className="spin" />{t('summary.loading')}</> : <><Sparkles size={17} />{t('summary.create')}</>}
          </button>
          {summaryStatus ? <p className="summary-error" role="alert">{summaryStatus}</p> : null}
          {summaryResult ? (
            <section className={`summary-result ${summaryResult.recordCount === 0 ? 'is-empty' : ''}`} aria-live="polite">
              <div className="summary-result-meta"><span>{summaryResult.recordCount === 0 ? t('summary.noRecords') : t('summary.recordCount', { count: summaryResult.recordCount })}</span><span>{summaryResult.date} · {summaryResult.timezone}</span></div>
              <p className="summary-text">{summaryResult.summary}</p>
              {summaryResult.keyPoints.length > 0 ? <div className="summary-points"><h2>{t('summary.keyPoints')}</h2><ul>{summaryResult.keyPoints.map((point) => <li key={point}>{point}</li>)}</ul></div> : <p className="summary-empty-help">{t('summary.emptyHelp')}</p>}
            </section>
          ) : null}
        </section>
      ) : screen === 'thoughts' ? (
        <section className="capture-card" aria-labelledby="thoughts-title">
          <header className="capture-header">
            <button className="icon-button" type="button" aria-label={t('app.backToCapture')} onClick={() => setScreen('capture')}><ArrowLeft size={17} /></button>
            <div><p className="eyebrow">Context OS</p><h1 id="thoughts-title">{t('thoughts.title')}</h1></div>
            <button className="icon-button" type="button" aria-label={t('thoughts.refresh')} onClick={() => void loadThoughts()}><RefreshCw size={17} /></button>
          </header>
          <label className="capture-field search-field">
            <span>{t('thoughts.search')}</span>
            <div><Search size={17} aria-hidden="true" /><input value={thoughtQuery} onChange={(event) => setThoughtQuery(event.target.value)} placeholder={t('thoughts.searchPlaceholder')} /></div>
          </label>
          {thoughtUrlFilter ? <div className="link-filter"><Link2 size={14} /><span>{t('thoughts.filteredByLink')}</span><button type="button" onClick={() => setThoughtUrlFilter('')}>{t('thoughts.showAll')}</button></div> : null}
          <section className="copy-thoughts" aria-labelledby="copy-thoughts-title">
            <div className="copy-thoughts-heading"><div><p className="eyebrow">{t('thoughts.externalUse')}</p><h2 id="copy-thoughts-title">{t('thoughts.copyTitle')}</h2></div><Copy size={18} aria-hidden="true" /></div>
            <p>{t('thoughts.copyDescription')}</p>
            <div className="copy-range-actions">
              <button type="button" onClick={() => void copyThoughts('today')}>{t('thoughts.copyToday')}</button>
              <button type="button" onClick={() => void copyThoughts('week')}>{t('thoughts.copyWeek')}</button>
              <button type="button" onClick={() => void copyThoughts('month')}>{t('thoughts.copyMonth')}</button>
              <button type="button" onClick={() => void copyThoughts('all')}>{t('thoughts.copyAll')}</button>
            </div>
            <div className="custom-copy-range">
              <label><span>{t('thoughts.startDate')}</span><input type="date" value={copyStart} onChange={(event) => setCopyStart(event.target.value)} /></label>
              <span aria-hidden="true">–</span>
              <label><span>{t('thoughts.endDate')}</span><input type="date" value={copyEnd} onChange={(event) => setCopyEnd(event.target.value)} /></label>
              <button type="button" onClick={() => void copyThoughts('custom')}>{t('thoughts.copySelected')}</button>
            </div>
            {copyStatus ? <p className="copy-status" role="status">{copyStatus}</p> : null}
          </section>
          <div className="thought-list" aria-live="polite">
            {visibleThoughts.map((thought) => (
              <article className="thought-row" key={thought.id}>
                <button className="thought-content" type="button" title={t('thoughts.openPage')} onClick={() => void openNotePage(thought)}>
                  {thought.data.context?.browser?.url ? <Link2 size={16} aria-label={t('thoughts.linked')} /> : null}
                  {noteQuote(thought)}
                  <p>{thought.data.content}</p>
                  <footer>{noteMeta(thought)}{thought.data.context?.browser?.title ? <span className="note-title">{thought.data.context.browser.title}</span> : null}</footer>
                </button>
                {data.sync.developerMode && !thought.local ? <button className="delete-button" type="button" onClick={() => void deleteThought(thought)}><Trash2 size={14} />{t('thoughts.delete')}</button> : null}
              </article>
            ))}
          </div>
          {thoughtStatus ? <p className="help-text">{thoughtStatus}</p> : null}
          {!thoughtStatus && allNotes.length === 0 ? <p className="help-text">{t('thoughts.empty')}</p> : null}
          {!thoughtStatus && allNotes.length > 0 && visibleThoughts.length === 0 ? <p className="help-text">{t('thoughts.noMatch')}</p> : null}
        </section>
      ) : (
        <section className="capture-card" aria-labelledby="capture-title">
          <header className="capture-header">
            <div><p className="eyebrow">Context OS</p><h1 id="capture-title">{t('capture.title')}</h1></div>
            <div className="header-actions"><button className="summary-entry-button" type="button" onClick={openSummary}><Sparkles size={15} />{t('capture.summary')}</button><button className="icon-button" type="button" aria-label={t('capture.searchThoughts')} onClick={openThoughts}><Search size={17} /></button><button className="icon-button" type="button" aria-label={t('capture.settings')} onClick={openSettings}><Settings size={17} /></button></div>
          </header>
          <div className="source-row">
            <Link2 size={17} aria-hidden="true" />
            <div><span>{t('capture.currentLink')}</span><strong>{activeTab?.title || t('capture.loadingTab')}</strong><code>{activeTab?.url || ''}</code></div>
          </div>
          {quoteText ? (
            <div className="quote-preview">
              <div className="quote-preview-heading">
                <span>{t('capture.quotePreview')}</span>
                <button className="quote-preview-remove" type="button" aria-label={t('capture.quoteRemove')} title={t('capture.quoteRemove')} onClick={() => setQuoteState(quoteAfterDismiss(quoteRef.current))}><X size={14} aria-hidden="true" /></button>
              </div>
              <blockquote className="note-quote">{quoteText}</blockquote>
            </div>
          ) : null}
          <label className="capture-field">
            <span>{t('capture.note')}</span>
            <textarea
              ref={noteInputRef}
              autoFocus
              onFocus={() => void refreshQuote()}
              value={note}
              onChange={(event) => changeNote(event.target.value)}
              onKeyDown={(event) => { if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') { event.preventDefault(); void saveCapture() } }}
              placeholder={t('capture.notePlaceholder')}
            />
          </label>
          <button className="primary-button" type="button" disabled={!canCapture} onClick={() => void saveCapture()}>{canCapture ? <><Send size={17} />{t('capture.save')}</> : t('capture.unsupportedPageButton')}</button>
          <p className="shortcut">{t('capture.shortcut')}</p>
          {currentPageNotes.length > 0 ? (
            <section className="page-notes" aria-labelledby="page-notes-title">
              <div className="page-notes-heading">
                <h2 id="page-notes-title">{t('capture.pageNotes', { count: currentPageNotes.length })}</h2>
                <button className="page-notes-copy" type="button" onClick={() => void copyPageNotes()}><Copy size={13} aria-hidden="true" />{t('capture.copyPageNotes')}</button>
              </div>
              <ol>
                {currentPageNotes.map((pageNote) => (
                  <li key={pageNote.id}>
                    {noteQuote(pageNote)}
                    <p>{pageNote.data.content}</p>
                    <footer>{noteMeta(pageNote)}</footer>
                  </li>
                ))}
              </ol>
            </section>
          ) : null}
        </section>
      )}
      {status ? <p className="capture-status" role="status">{status}</p> : null}
    </main>
  )
}
