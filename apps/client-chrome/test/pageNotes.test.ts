import { describe, expect, it } from 'vitest'
import { createUrlMemoryCapture } from '../src/contextCapture'
import type { RemoteCapture } from '../src/contextCapture'
import { formatBadgeCount, formatMediaTime, isNoteForUrl, localPageNotes, mergePageNotes, pageNotesForUrl } from '../src/pageNotes'
import type { CaptureOutboxItem, UrlMemory } from '../src/types'

function memory(overrides: Partial<UrlMemory> = {}): UrlMemory {
  return {
    id: 'memory-1',
    projectId: 'project-1',
    url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
    domain: 'youtube.com',
    surface: 'Admin',
    note: '여기 설명이 핵심',
    createdAt: '2026-12-01T10:00:00.000Z',
    ...overrides
  }
}

function remote(id: string, recordedAt: string, content: string, browser: NonNullable<NonNullable<RemoteCapture['data']['context']>['browser']>): RemoteCapture {
  return { id, recordedAt, receivedAt: recordedAt, data: { kind: 'capture', content, source: { client: 'chrome' }, context: { browser } } }
}

function outboxFor(item: UrlMemory): CaptureOutboxItem {
  const capture = createUrlMemoryCapture(item, { url: item.url, title: item.title ?? '' })
  return { memoryId: item.id, capture: { ...capture, id: item.captureId ?? capture.id }, createdAt: item.createdAt }
}

describe('createUrlMemoryCapture', () => {
  it('attaches the selected text and the playback position to the capture', () => {
    const capture = createUrlMemoryCapture(
      memory({ selectedText: '  인용한 문장  ', mediaTimeSeconds: 754 }),
      { url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=754s', title: 'Video' }
    )
    expect(capture.data.context?.browser).toEqual({
      url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=754s',
      title: 'Video',
      selectedText: '인용한 문장',
      mediaTimeSeconds: 754
    })
  })

  it('omits page context that could not be read', () => {
    const capture = createUrlMemoryCapture(memory({ mediaTimeSeconds: Number.NaN }), { url: 'https://example.com/a', title: '' })
    expect(capture.data.context?.browser).toEqual({ url: 'https://example.com/a' })
  })
})

describe('page notes', () => {
  it('shows device memos, including unsent ones, in the shape of server records', () => {
    const pending = memory({ id: 'memory-2', captureId: '11111111-1111-4111-8111-111111111111', mediaTimeSeconds: 12, selectedText: '문장', title: 'Video' })
    const notes = localPageNotes({ memories: [pending, memory()], sync: { outbox: [outboxFor(pending)] } })

    expect(notes.map((note) => [note.id, note.local])).toEqual([
      ['11111111-1111-4111-8111-111111111111', 'pending'],
      ['memory-1', 'device']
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
    const synced = memory({ id: 'memory-synced', captureId: '22222222-2222-4222-8222-222222222222', createdAt: '2026-12-01T10:00:00.000Z' })
    const unsent = memory({ id: 'memory-unsent', captureId: '33333333-3333-4333-8333-333333333333', note: '아직 안 보낸 메모', createdAt: '2026-12-01T11:00:00.000Z' })
    const local = localPageNotes({ memories: [unsent, synced], sync: { outbox: [outboxFor(unsent)] } })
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

  it('pairs a memo saved before capture ids were kept with its server record', () => {
    const legacy = memory({ createdAt: '2026-08-01T09:00:00.000+09:00' })
    const server = [remote('55555555-5555-4555-8555-555555555555', '2026-08-01T00:00:00.000Z', legacy.note, { url: legacy.url })]
    expect(mergePageNotes(localPageNotes({ memories: [legacy], sync: { outbox: [] } }), server).map((note) => note.id))
      .toEqual(['55555555-5555-4555-8555-555555555555'])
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
