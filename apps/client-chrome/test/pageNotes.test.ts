import { describe, expect, it } from 'vitest'
import { createMemoCapture } from '../src/contextCapture'
import type { RemoteCapture } from '../src/contextCapture'
import { formatBadgeCount, formatMediaTime, isNoteForUrl, localPageNotes, mergePageNotes, noteOpenUrl, pageNotesForUrl } from '../src/pageNotes'
import type { CaptureOutboxItem, PageMemo } from '../src/types'

function memo(overrides: Partial<PageMemo> = {}): PageMemo {
  return {
    id: '00000000-0000-4000-8000-000000000001',
    url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
    note: '여기 설명이 핵심',
    createdAt: '2026-12-01T10:00:00.000Z',
    ...overrides
  }
}

function remote(id: string, recordedAt: string, content: string, browser: NonNullable<NonNullable<RemoteCapture['data']['context']>['browser']>): RemoteCapture {
  return { id, recordedAt, receivedAt: recordedAt, data: { kind: 'capture', content, source: { client: 'chrome' }, context: { browser } } }
}

function outboxFor(item: PageMemo): CaptureOutboxItem {
  return { capture: createMemoCapture(item), createdAt: item.createdAt }
}

describe('createMemoCapture', () => {
  it('shares the memo id and attaches the page, selected text, and playback position', () => {
    const capture = createMemoCapture(memo({
      url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=754s',
      title: 'Video',
      selectedText: '  인용한 문장  ',
      mediaTimeSeconds: 754
    }))
    expect(capture.id).toBe('00000000-0000-4000-8000-000000000001')
    expect(capture.recordedAt).toBe('2026-12-01T10:00:00.000Z')
    expect(capture.data.context?.browser).toEqual({
      url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=754s',
      title: 'Video',
      selectedText: '인용한 문장',
      mediaTimeSeconds: 754
    })
  })

  it('omits page context that could not be read', () => {
    const capture = createMemoCapture(memo({ url: 'https://example.com/a', mediaTimeSeconds: Number.NaN }))
    expect(capture.data.context?.browser).toEqual({ url: 'https://example.com/a' })
  })

  it('rejects an empty memo', () => {
    expect(() => createMemoCapture(memo({ note: '   ' }))).toThrow('must not be empty')
  })
})

describe('page notes', () => {
  it('shows device memos, including unsent ones, in the shape of server records', () => {
    const pending = memo({ id: '11111111-1111-4111-8111-111111111111', mediaTimeSeconds: 12, selectedText: '문장', title: 'Video' })
    const notes = localPageNotes({ memos: [pending, memo()], sync: { outbox: [outboxFor(pending)] } })

    expect(notes.map((note) => [note.id, note.local])).toEqual([
      ['11111111-1111-4111-8111-111111111111', 'pending'],
      ['00000000-0000-4000-8000-000000000001', 'device']
    ])
    expect(notes[0].data.context?.browser).toEqual({ url: pending.url, title: 'Video', selectedText: '문장', mediaTimeSeconds: 12 })
  })

  it('matches memos to the page by normalized URL, with or without the server-derived field', () => {
    const notes = [
      remote('a', '2026-12-01T01:00:00.000Z', 'timestamped', { url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=30s' }),
      remote('b', '2026-12-01T02:00:00.000Z', 'short link', { url: 'https://youtu.be/dQw4w9WgXcQ', normalizedUrl: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' }),
      remote('c', '2026-12-01T03:00:00.000Z', 'other video', { url: 'https://www.youtube.com/watch?v=aaaaaaaaaaa' }),
      remote('d', '2026-12-01T04:00:00.000Z', 'no url', {})
    ]
    expect(pageNotesForUrl(notes, 'https://m.youtube.com/watch?v=dQw4w9WgXcQ&t=999s').map((note) => note.id)).toEqual(['a', 'b'])
    expect(isNoteForUrl(notes[2], 'https://www.youtube.com/watch?v=dQw4w9WgXcQ')).toBe(false)
  })

  it('merges device and server memos by id without duplicates, newest first', () => {
    const synced = memo({ id: '22222222-2222-4222-8222-222222222222', createdAt: '2026-12-01T10:00:00.000Z' })
    const unsent = memo({ id: '33333333-3333-4333-8333-333333333333', note: '아직 안 보낸 메모', createdAt: '2026-12-01T11:00:00.000Z' })
    const local = localPageNotes({ memos: [unsent, synced], sync: { outbox: [outboxFor(unsent)] } })
    const server = [
      remote('22222222-2222-4222-8222-222222222222', '2026-12-01T10:00:00.000Z', synced.note, { url: synced.url, normalizedUrl: synced.url }),
      remote('44444444-4444-4444-8444-444444444444', '2026-11-30T09:00:00.000Z', 'Raycast에서 쓴 메모', { url: synced.url })
    ]

    const merged = mergePageNotes(local, server)

    expect(merged.map((note) => note.id)).toEqual([
      '33333333-3333-4333-8333-333333333333',
      '22222222-2222-4222-8222-222222222222',
      '44444444-4444-4444-8444-444444444444'
    ])
    expect(merged.map((note) => note.local)).toEqual(['pending', undefined, undefined])
    expect(merged[1].data.context?.browser?.normalizedUrl).toBe(synced.url)
  })

  it('pairs a memo migrated without its capture id with its server record', () => {
    const legacy = memo({ id: 'memory-legacy', createdAt: '2026-08-01T09:00:00.000+09:00' })
    const server = [remote('55555555-5555-4555-8555-555555555555', '2026-08-01T00:00:00.000Z', legacy.note, { url: legacy.url })]
    expect(mergePageNotes(localPageNotes({ memos: [legacy], sync: { outbox: [] } }), server).map((note) => note.id))
      .toEqual(['55555555-5555-4555-8555-555555555555'])
  })

  it('reopens a YouTube memo at the noted moment and other pages as they were', () => {
    expect(noteOpenUrl(remote('a', '2026-12-01T00:00:00.000Z', 'x', { url: 'https://youtu.be/dQw4w9WgXcQ?si=abc', mediaTimeSeconds: 754.6 })))
      .toBe('https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=754s')
    expect(noteOpenUrl(remote('b', '2026-12-01T00:00:00.000Z', 'x', { url: 'https://example.com/a?utm_source=x#part', mediaTimeSeconds: 10 })))
      .toBe('https://example.com/a?utm_source=x#part')
    expect(noteOpenUrl(remote('c', '2026-12-01T00:00:00.000Z', 'x', {}))).toBeUndefined()
  })
})

describe('note formatting', () => {
  it('formats a playback position', () => {
    expect(formatMediaTime(0)).toBe('0:00')
    expect(formatMediaTime(754)).toBe('12:34')
    expect(formatMediaTime(3723.9)).toBe('1:02:03')
  })

  it('formats the toolbar badge', () => {
    expect(formatBadgeCount(0)).toBe('')
    expect(formatBadgeCount(3)).toBe('3')
    expect(formatBadgeCount(250)).toBe('99+')
  })
})
