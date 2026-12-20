/**
 * Text selected inside a visual reply. The reply renders in a sandboxed
 * frame, so the page never sees that selection; the frame's bootstrap
 * reports it (after a user gesture) and the reply publishes it here for the
 * transcript's Cite toolbar. The text is the page's own, unverified: citing
 * it quotes the visual reply back, nothing more.
 */
export interface HtmlReplySelection {
  /** The reply's frame, inside the message that will be cited. */
  frame: HTMLIFrameElement;
  text: string;
  /** Up to 64 characters of the reply's text on each side. */
  before: string;
  after: string;
  /** The selection's box in page coordinates. */
  rect: DOMRect;
  /** When it was reported, to tell it apart from an older page selection. */
  at: number;
}

let current: HtmlReplySelection | null = null;
const listeners = new Set<() => void>();
const emit = () => {
  for (const listener of listeners) listener();
};

export const htmlReplySelectionStore = {
  get: (): HtmlReplySelection | null => current,
  set(selection: HtmlReplySelection): void {
    current = selection;
    emit();
  },
  /** Clears the selection, or only `frame`'s when one is named. */
  clear(frame?: HTMLIFrameElement): void {
    if (!current || (frame && current.frame !== frame)) return;
    current = null;
    emit();
  },
  subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
};
