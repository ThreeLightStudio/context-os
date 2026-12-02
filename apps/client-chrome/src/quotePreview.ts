/**
 * The quote shown above the input ("붙을 인용"). It is read when the input gains
 * focus or the panel becomes visible, and the memo is saved with exactly what
 * is shown. Pure state transitions; reading the page happens elsewhere.
 */
export type QuotePreviewState = {
  /** True once the page's selection has been read for the current page. */
  read: boolean
  /** The quote that will be attached; undefined when none is shown. */
  text?: string
  /** A quote the user removed; it stays hidden until the selection changes. */
  dismissedText?: string
}

export const UNREAD_QUOTE: QuotePreviewState = { read: false }

export function quoteAfterRead(state: QuotePreviewState, selectedText: string | undefined): QuotePreviewState {
  const selection = selectedText?.trim() ? selectedText : undefined
  if (!selection) return { read: true }
  if (selection === state.dismissedText) return { read: true, dismissedText: state.dismissedText }
  return { read: true, text: selection, ...(state.dismissedText ? { dismissedText: state.dismissedText } : {}) }
}

export function quoteAfterDismiss(state: QuotePreviewState): QuotePreviewState {
  return { read: true, ...(state.text ? { dismissedText: state.text } : state.dismissedText ? { dismissedText: state.dismissedText } : {}) }
}

/** What a save attaches: the preview as shown, or a fresh read when no preview was ever read. */
export function selectedTextForSave(state: QuotePreviewState, readAtSave: string | undefined): string | undefined {
  return state.read ? state.text : readAtSave
}
