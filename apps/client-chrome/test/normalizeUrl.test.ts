import { describe, expect, it } from 'vitest'
import { normalizeUrl } from '../src/normalizeUrl'

describe('normalizeUrl', () => {
  it('treats every address of one YouTube video as the same page', () => {
    const canonical = 'https://www.youtube.com/watch?v=dQw4w9WgXcQ'
    for (const url of [
      'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
      'https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=754s',
      'https://youtube.com/watch?t=12&v=dQw4w9WgXcQ&si=abcDEF&feature=youtu.be',
      'https://m.youtube.com/watch?v=dQw4w9WgXcQ&list=PL123&index=4',
      'https://youtu.be/dQw4w9WgXcQ?si=abcDEF&t=30',
      'https://www.youtube.com/shorts/dQw4w9WgXcQ?feature=share',
      'https://www.youtube.com/embed/dQw4w9WgXcQ?start=30',
      'https://www.youtube.com/live/dQw4w9WgXcQ',
      'http://www.youtube.com/watch?v=dQw4w9WgXcQ#t=10'
    ]) {
      expect(normalizeUrl(url), url).toBe(canonical)
    }
  })

  it('keeps different videos and non-video YouTube pages apart', () => {
    expect(normalizeUrl('https://www.youtube.com/watch?v=aaaaaaaaaaa')).not.toBe(normalizeUrl('https://www.youtube.com/watch?v=bbbbbbbbbbb'))
    expect(normalizeUrl('https://www.youtube.com/playlist?list=PL123&si=x')).toBe('https://youtube.com/playlist?list=PL123&si=x')
    expect(normalizeUrl('https://www.youtube.com/@channel/videos')).toBe('https://youtube.com/@channel/videos')
  })

  it('removes tracking parameters but keeps meaningful ones in a stable order', () => {
    expect(normalizeUrl('https://example.com/post?utm_source=x&id=7&UTM_Campaign=y&fbclid=abc&gclid=1'))
      .toBe('https://example.com/post?id=7')
    expect(normalizeUrl('https://example.com/search?q=context+os&page=2'))
      .toBe(normalizeUrl('https://example.com/search?page=2&q=context+os'))
    expect(normalizeUrl('https://example.com/a?tag=b&tag=a')).toBe('https://example.com/a?tag=b&tag=a')
  })

  it('removes the fragment, a leading www, a trailing slash, and credentials', () => {
    expect(normalizeUrl('https://www.example.com/docs/guide/#install')).toBe('https://example.com/docs/guide')
    expect(normalizeUrl('https://user:secret@example.com/')).toBe('https://example.com/')
    expect(normalizeUrl('https://EXAMPLE.com')).toBe('https://example.com/')
    expect(normalizeUrl('  https://example.com/a  ')).toBe('https://example.com/a')
  })

  it('keeps hash routes because they identify the page', () => {
    expect(normalizeUrl('https://app.example.com/#/projects/1')).toBe('https://app.example.com/#/projects/1')
    expect(normalizeUrl('https://app.example.com/#!/inbox')).toBe('https://app.example.com/#!/inbox')
  })

  it('keeps the scheme and a non-default port', () => {
    expect(normalizeUrl('http://localhost:5173/page?utm_medium=x')).toBe('http://localhost:5173/page')
    expect(normalizeUrl('https://example.com:443/a')).toBe('https://example.com/a')
  })

  it('returns non-web and unparseable input unchanged', () => {
    expect(normalizeUrl('chrome://newtab/')).toBe('chrome://newtab/')
    expect(normalizeUrl('not a url')).toBe('not a url')
  })

  it('is idempotent', () => {
    for (const url of ['https://youtu.be/dQw4w9WgXcQ?t=3', 'https://www.example.com/a/?b=1&utm_source=x#top', 'https://app.example.com/#/x']) {
      expect(normalizeUrl(normalizeUrl(url))).toBe(normalizeUrl(url))
    }
  })
})
