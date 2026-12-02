import { describe, expect, it } from 'vitest'
import { quoteAfterDismiss, quoteAfterRead, selectedTextForSave, UNREAD_QUOTE } from '../src/quotePreview'

describe('quote preview', () => {
  it('shows the selection that was read and saves exactly that', () => {
    const state = quoteAfterRead(UNREAD_QUOTE, 'a selected sentence')
    expect(state.text).toBe('a selected sentence')
    expect(selectedTextForSave(state, 'something selected later')).toBe('a selected sentence')
  })

  it('reads at save time only when the preview was never read', () => {
    expect(selectedTextForSave(UNREAD_QUOTE, 'read at save')).toBe('read at save')
    expect(selectedTextForSave(quoteAfterRead(UNREAD_QUOTE, undefined), 'read at save')).toBeUndefined()
  })

  it('hides the area when nothing is selected', () => {
    expect(quoteAfterRead(UNREAD_QUOTE, '   ').text).toBeUndefined()
    expect(quoteAfterRead(quoteAfterRead(UNREAD_QUOTE, 'x'), undefined).text).toBeUndefined()
  })

  it('attaches no quote after it was removed, until a different sentence is selected', () => {
    const shown = quoteAfterRead(UNREAD_QUOTE, 'first sentence')
    const removed = quoteAfterDismiss(shown)
    expect(selectedTextForSave(removed, 'first sentence')).toBeUndefined()
    // Focusing again with the same selection keeps it removed.
    expect(quoteAfterRead(removed, 'first sentence').text).toBeUndefined()
    // A different selection shows a new quote.
    expect(quoteAfterRead(removed, 'second sentence').text).toBe('second sentence')
    // Clearing the selection and selecting the sentence again shows it again.
    const cleared = quoteAfterRead(removed, undefined)
    expect(quoteAfterRead(cleared, 'first sentence').text).toBe('first sentence')
  })
})
