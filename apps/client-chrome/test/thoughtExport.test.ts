import { describe, expect, it } from 'vitest'
import { filterThoughtsForCopy, formatPageNotesForClipboard, formatThoughtsForClipboard, formatTimeZoneLine, getThoughtCopyRange } from '../src/thoughtExport'
import type { RemoteCapture } from '../src/contextCapture'

const captures: RemoteCapture[] = [
  { id: 'old', recordedAt: '2026-07-19T13:00:00.000Z', receivedAt: '', data: { kind: 'capture', content: '지난주 생각', source: { client: 'chrome' } } },
  { id: 'today', recordedAt: '2026-07-25T02:00:00.000Z', receivedAt: '', data: { kind: 'capture', content: '오늘 생각', source: { client: 'chrome' }, context: { browser: { title: 'Example', url: 'https://example.com' } } } },
  { id: 'future', recordedAt: '2026-08-01T02:00:00.000Z', receivedAt: '', data: { kind: 'capture', content: '다음 달 생각', source: { client: 'chrome' } } }
]

describe('thought copy ranges', () => {
  const now = new Date(2026, 6, 25, 12)

  it('uses Monday through Sunday for the current week', () => {
    const range = getThoughtCopyRange('week', now)
    if ('error' in range) throw new Error(range.error)
    expect(range.start).toEqual(new Date(2026, 6, 20))
    expect(range.end).toEqual(new Date(2026, 6, 26, 23, 59, 59, 999))
  })

  it('includes every selected calendar day for a custom range', () => {
    const range = getThoughtCopyRange('custom', now, '2026-07-25', '2026-07-25')
    if ('error' in range) throw new Error(range.error)
    expect(filterThoughtsForCopy(captures, range).map((capture) => capture.id)).toEqual(['today'])
  })

  it('rejects a backwards custom range', () => {
    expect(getThoughtCopyRange('custom', now, '2026-07-26', '2026-07-25')).toEqual({ error: '종료일은 시작일보다 빠를 수 없습니다.' })
  })
})

describe('thought clipboard format', () => {
  it('keeps the thought, timestamp, and linked source together', () => {
    const copied = formatThoughtsForClipboard([captures[1]], '오늘 기록')
    expect(copied).toContain('Context Shelf 메모')
    expect(copied).toContain('오늘 생각')
    expect(copied).toContain('출처: Example')
    expect(copied).toContain('URL: https://example.com')
  })
})

describe('time zone line', () => {
  const winter = new Date('2026-01-15T00:00:00.000Z')
  const summer = new Date('2026-07-15T00:00:00.000Z')

  it('shows the offset and the zone name in both languages', () => {
    expect(formatTimeZoneLine('ko', { timeZone: 'Asia/Seoul', now: winter })).toBe('시간대: GMT+9 (Asia/Seoul)')
    expect(formatTimeZoneLine('en', { timeZone: 'Asia/Seoul', now: winter })).toBe('Time zone: GMT+9 (Asia/Seoul)')
  })

  it('follows daylight saving through the moment it is given', () => {
    expect(formatTimeZoneLine('en', { timeZone: 'America/New_York', now: winter })).toBe('Time zone: GMT-5 (America/New_York)')
    expect(formatTimeZoneLine('en', { timeZone: 'America/New_York', now: summer })).toBe('Time zone: GMT-4 (America/New_York)')
  })

  it('still prints an unknown zone name', () => {
    expect(formatTimeZoneLine('en', { timeZone: 'Mars/Olympus', now: winter })).toBe('Time zone: GMT (Mars/Olympus)')
  })

  it('is part of the heading of the range copy', () => {
    const copied = formatThoughtsForClipboard([captures[1]], '오늘 기록', 'ko', { timeZone: 'Asia/Seoul', now: new Date('2026-07-25T00:00:00.000Z') })
    expect(copied.split('\n').slice(0, 4)).toEqual(['Context Shelf 메모', '범위: 오늘 기록', '메모 1개', '시간대: GMT+9 (Asia/Seoul)'])
    expect(copied).toMatch(/2026\. 7\. 25\. .*11:00/)
  })
})

describe('page memo clipboard format', () => {
  const page = { title: 'Intro to Rust', url: 'https://www.youtube.com/watch?v=abcdefghijk' }
  const options = { timeZone: 'Asia/Seoul', now: new Date('2026-07-25T00:00:00.000Z') }
  const memo = (id: string, recordedAt: string, content: string, browser: Record<string, unknown> = {}): RemoteCapture => ({
    id, recordedAt, receivedAt: '', data: { kind: 'capture', content, source: { client: 'chrome' }, context: { browser: { url: page.url, ...browser } } }
  })
  const notes = [
    memo('b', '2026-07-25T03:00:00.000Z', 'second memo', { selectedText: 'borrow checker\nlifetimes', mediaTimeSeconds: 3723 }),
    memo('a', '2026-07-25T02:00:00.000Z', 'first memo', { mediaTimeSeconds: 754 }),
    memo('c', '2026-07-25T04:00:00.000Z', 'third memo')
  ]

  it('lists the page once, then the memos oldest first', () => {
    const copied = formatPageNotesForClipboard(notes, page, 'en', options)
    expect(copied.split('\n').slice(0, 5)).toEqual([
      'Context Shelf memos',
      'Page: Intro to Rust',
      'URL: https://www.youtube.com/watch?v=abcdefghijk',
      '3 memo(s)',
      'Time zone: GMT+9 (Asia/Seoul)'
    ])
    expect(copied.match(/Intro to Rust/g)).toHaveLength(1)
    expect(copied.match(/youtube\.com/g)).toHaveLength(1)
    expect(copied.indexOf('first memo')).toBeLessThan(copied.indexOf('second memo'))
    expect(copied.indexOf('second memo')).toBeLessThan(copied.indexOf('third memo'))
  })

  it('shows the quote with a prefix on every line and the playback position', () => {
    expect(formatPageNotesForClipboard(notes, page, 'en', options)).toBe([
      'Context Shelf memos',
      'Page: Intro to Rust',
      'URL: https://www.youtube.com/watch?v=abcdefghijk',
      '3 memo(s)',
      'Time zone: GMT+9 (Asia/Seoul)',
      '',
      '---',
      'Jul 25, 2026, 11:00 AM · Playback 12:34',
      'first memo',
      '',
      '---',
      'Jul 25, 2026, 12:00 PM · Playback 1:02:03',
      '> borrow checker',
      '> lifetimes',
      'second memo',
      '',
      '---',
      'Jul 25, 2026, 1:00 PM',
      'third memo'
    ].join('\n'))
  })

  it('uses Korean labels and leaves out a missing title', () => {
    const copied = formatPageNotesForClipboard([notes[1]], { url: page.url }, 'ko', options)
    expect(copied.split('\n').slice(0, 4)).toEqual(['Context Shelf 메모', 'URL: https://www.youtube.com/watch?v=abcdefghijk', '메모 1개', '시간대: GMT+9 (Asia/Seoul)'])
    expect(copied).toContain('재생 12:34')
  })

  it('says so when the page has no memos', () => {
    const copied = formatPageNotesForClipboard([], page, 'en', options)
    expect(copied).toContain('0 memo(s)')
    expect(copied).toContain('Time zone: GMT+9 (Asia/Seoul)')
    expect(copied.endsWith('No memos on this page.')).toBe(true)
  })

  it('does not reorder the list it was given', () => {
    const input = [...notes]
    formatPageNotesForClipboard(input, page, 'en', options)
    expect(input.map((note) => note.id)).toEqual(['b', 'a', 'c'])
  })
})
