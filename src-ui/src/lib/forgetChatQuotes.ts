import {
  heldDrafts,
  rewriteDrafts,
  type StoredDraft,
} from '../contexts/chat-drafts-store';
import { portableDraftsStore } from '../contexts/portable-drafts-store';
import { CITATION_ANCHOR, parseDraftQuote } from '../utils/answer-quotes';
import { isRecord } from '../utils/isRecord';

/** Whether two origin strings name the same Station. */
function sameStation(a: string, b: string): boolean {
  try {
    return new URL(a).origin === new URL(b).origin;
  } catch {
    return a === b;
  }
}

type Quoting = Pick<StoredDraft, 'quotes' | 'text'>;

const quotesOf = ({ quotes }: Quoting): unknown[] =>
  Array.isArray(quotes) ? quotes : [];

/** An answer excerpt's marker in the text, with the space put in after it. */
const MARKER = new RegExp(`${CITATION_ANCHOR.source} ?`, 'gu');

/** Whether any chat draft quotes that Station, in this tab or in storage. */
export function hasChatQuotesFrom(origin: string): boolean {
  // Another tab may have saved a draft since this page last looked.
  portableDraftsStore.refresh();
  return heldDrafts()
    .flatMap((held) => [held?.sessions, held?.activitySessions])
    .flatMap((drafts): Quoting[] => Object.values(drafts ?? {}))
    .concat(portableDraftsStore.getSnapshot())
    .flatMap(quotesOf)
    .some((raw) => {
      const quote = parseDraftQuote(raw);
      return quote !== null && sameStation(quote.origin, origin);
    });
}

/**
 * Removes, from every chat draft and every draft kept under "Saved drafts",
 * each quote that came from the refusing Station (its terminal output, folder
 * paths and answer excerpts) and each quote whose origin cannot be read, with
 * its marker in the text. The person's own words, what they picked into them,
 * the files they attached and any other Station's quotes stay. A draft that was
 * only such a quote is removed.
 */
export function forgetChatQuotes(origin: string): void {
  /** The draft without those quotes, or nothing if it was only such a quote. */
  const strip = <T extends Quoting>(draft: T, files = 0): T[] => {
    const quotes = quotesOf(draft);
    const kept = quotes.filter((raw) => {
      const quote = parseDraftQuote(raw);
      // Keep only a quote we can read that came from a different Station.
      return quote !== null && !sameStation(quote.origin, origin);
    });
    if (kept.length === quotes.length) return [draft];
    const gone = new Set(
      quotes
        .filter((raw) => !kept.includes(raw))
        .map((raw) => (isRecord(raw) ? raw.id : undefined)),
    );
    const text = draft.text.replace(MARKER, (marker, _label, id) =>
      gone.has(id) ? '' : marker,
    );
    if (!text.trim() && !files && kept.length === 0) return [];
    return [{ ...draft, text, quotes: kept }];
  };
  rewriteDrafts(
    <T extends StoredDraft>(drafts: Record<string, T>) =>
      Object.fromEntries(
        Object.entries(drafts).flatMap(([key, draft]) =>
          strip(draft).map((next) => [key, next]),
        ),
      ) as Record<string, T>,
  );
  portableDraftsStore.rewrite((drafts) =>
    drafts.flatMap((draft) => strip(draft, draft.attachments.length)),
  );
}
