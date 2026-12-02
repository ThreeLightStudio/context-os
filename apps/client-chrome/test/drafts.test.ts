import { afterEach, describe, expect, it, vi } from 'vitest'
import { DRAFT_MAX_AGE_MS, draftKey, getDraft, MAX_DRAFTS, normalizeDrafts, pruneDrafts, removeDraft, setDraft } from '../src/drafts'
import type { DraftMap } from '../src/drafts'
import { loadDrafts, updateDrafts } from '../src/storage'

const NOW = Date.UTC(2026, 11, 2, 12)
const DAY = 24 * 60 * 60 * 1000

describe('page drafts', () => {
  it('saves a draft per page and restores it', () => {
    const drafts = setDraft({}, 'https://example.com/a', 'first thought', NOW)
    expect(getDraft(drafts, 'https://example.com/a', NOW)).toBe('first thought')
    expect(getDraft(drafts, 'https://example.com/b', NOW)).toBe('')
  })

  it('keeps one draft per page across address forms of the same page', () => {
    const watch = 'https://www.youtube.com/watch?v=abcdefghijk'
    let drafts = setDraft({}, `${watch}&t=30s`, 'about the intro', NOW)
    drafts = setDraft(drafts, `https://youtu.be/abcdefghijk?t=90`, 'about the intro, longer', NOW + 1)
    expect(Object.keys(drafts)).toEqual([draftKey(watch)])
    expect(getDraft(drafts, `${watch}&list=PL1`, NOW + 2)).toBe('about the intro, longer')

    const article = setDraft({}, 'https://example.com/post?utm_source=x#top', 'note', NOW)
    expect(getDraft(article, 'https://www.example.com/post/', NOW)).toBe('note')
  })

  it('deletes the draft when the text is cleared or the memo is saved', () => {
    const drafts = setDraft({}, 'https://example.com/a', 'keep me', NOW)
    expect(setDraft(drafts, 'https://example.com/a', '  \n ', NOW + 1)).toEqual({})
    expect(removeDraft(drafts, 'https://example.com/a?utm_medium=y')).toEqual({})
    expect(removeDraft(drafts, 'https://example.com/other')).toBe(drafts)
  })

  it('keeps at most 50 drafts and drops the oldest first', () => {
    let drafts: DraftMap = {}
    for (let index = 0; index < MAX_DRAFTS + 5; index += 1) {
      drafts = setDraft(drafts, `https://example.com/page-${index}`, `draft ${index}`, NOW + index)
    }
    expect(Object.keys(drafts)).toHaveLength(MAX_DRAFTS)
    expect(getDraft(drafts, 'https://example.com/page-0', NOW + 100)).toBe('')
    expect(getDraft(drafts, 'https://example.com/page-4', NOW + 100)).toBe('')
    expect(getDraft(drafts, 'https://example.com/page-5', NOW + 100)).toBe('draft 5')
    expect(getDraft(drafts, `https://example.com/page-${MAX_DRAFTS + 4}`, NOW + 100)).toBe(`draft ${MAX_DRAFTS + 4}`)
  })

  it('expires drafts 30 days after their last edit', () => {
    const drafts = setDraft({}, 'https://example.com/a', 'old', NOW)
    expect(getDraft(drafts, 'https://example.com/a', NOW + DRAFT_MAX_AGE_MS)).toBe('old')
    expect(getDraft(drafts, 'https://example.com/a', NOW + DRAFT_MAX_AGE_MS + 1)).toBe('')
    expect(pruneDrafts(drafts, NOW + DRAFT_MAX_AGE_MS + 1)).toEqual({})
    // Saving another page's draft sweeps the expired one away.
    const swept = setDraft(drafts, 'https://example.com/b', 'new', NOW + 31 * DAY)
    expect(Object.keys(swept)).toEqual([draftKey('https://example.com/b')])
  })

  it('refreshes the age when a draft is edited again', () => {
    let drafts = setDraft({}, 'https://example.com/a', 'v1', NOW)
    drafts = setDraft(drafts, 'https://example.com/a', 'v2', NOW + 20 * DAY)
    expect(getDraft(drafts, 'https://example.com/a', NOW + 40 * DAY)).toBe('v2')
  })

  it('ignores malformed stored values', () => {
    expect(normalizeDrafts(undefined)).toEqual({})
    expect(normalizeDrafts('nope')).toEqual({})
    expect(normalizeDrafts({
      'https://example.com/a': { text: 'ok', updatedAt: NOW },
      'https://example.com/b': { text: 42, updatedAt: NOW },
      'https://example.com/c': { text: '   ', updatedAt: NOW },
      'https://example.com/d': { text: 'x', updatedAt: 'yesterday' },
      'https://example.com/e': null
    })).toEqual({ 'https://example.com/a': { text: 'ok', updatedAt: NOW } })
  })
})

describe('draft storage', () => {
  afterEach(() => vi.unstubAllGlobals())

  function stubChromeStorage(values: Record<string, unknown>) {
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
  }

  it('persists drafts under their own key without touching memo data', async () => {
    const values: Record<string, unknown> = { 'contextShelf:v1': { untouched: true } }
    stubChromeStorage(values)

    await updateDrafts((current) => setDraft(current, 'https://example.com/a', 'hello', NOW))
    expect(values['contextShelf:drafts:v1']).toEqual({ version: 1, drafts: { 'https://example.com/a': { text: 'hello', updatedAt: NOW } } })
    expect(values['contextShelf:v1']).toEqual({ untouched: true })
    expect(await loadDrafts()).toEqual({ 'https://example.com/a': { text: 'hello', updatedAt: NOW } })
  })

  it('applies concurrent updates to the freshly loaded drafts', async () => {
    stubChromeStorage({})
    await Promise.all([
      updateDrafts((current) => setDraft(current, 'https://example.com/a', 'a', NOW)),
      updateDrafts((current) => setDraft(current, 'https://example.com/b', 'b', NOW + 1))
    ])
    expect(Object.keys(await loadDrafts()).sort()).toEqual(['https://example.com/a', 'https://example.com/b'])
  })
})
