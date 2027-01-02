import {
  chatDraftsStore,
  type HeldDrafts,
  type StoredDraft,
} from '../contexts/chat-drafts-store';
import { portableDraftsStore } from '../contexts/portable-drafts-store';
import { CITATION_ANCHOR, parseDraftQuote } from '../utils/answer-quotes';
import { isRecord } from '../utils/isRecord';

function sameOrigin(a: string, b: string): boolean {
  try {
    return new URL(a).origin === new URL(b).origin;
  } catch {
    return a === b;
  }
}

interface Quoting {
  text: string;
  quotes?: unknown;
}
const quotesOf = ({ quotes }: Quoting): unknown[] =>
  Array.isArray(quotes) ? quotes : [];

const isSavedDraft = (draft: unknown): draft is Quoting =>
  isRecord(draft) && typeof draft.text === 'string';
const savedDrafts = ({ portable }: HeldDrafts): unknown[] =>
  Array.isArray(portable) ? portable : [];

/** An answer excerpt's place in the text, with the space put in after it. */
const PLACE = new RegExp(`${CITATION_ANCHOR.source} ?`, 'gu');

/** Whether any draft on this device, whoever wrote it, quotes that Station. */
export function hasChatQuotesFrom(origin: string): boolean {
  return chatDraftsStore
    .allHeld()
    .flatMap((held): Quoting[] => [
      ...Object.values(held.sessions),
      ...Object.values(held.activitySessions),
      ...savedDrafts(held).filter(isSavedDraft),
    ])
    .flatMap(quotesOf)
    .some((raw) => {
      const quote = parseDraftQuote(raw);
      return quote !== null && sameOrigin(quote.origin, origin);
    });
}

/**
 * Removes every quote that came from that Station (terminal output, folder
 * paths, answer excerpts), or whose origin cannot be read, with its place in
 * the text, from every unsent text and saved draft on this device, whoever
 * wrote it. The person's own words and files stay; a draft that was only such a
 * quote goes.
 */
export function forgetChatQuotes(origin: string): void {
  const keeps = (raw: unknown) => {
    const quote = parseDraftQuote(raw);
    return quote !== null && !sameOrigin(quote.origin, origin);
  };
  const strip = <T extends Quoting>(draft: T, hasFiles = false): T[] => {
    const quotes = quotesOf(draft);
    const kept = quotes.filter(keeps);
    if (kept.length === quotes.length) return [draft];
    const gone = new Set(
      quotes.map((raw) =>
        isRecord(raw) && !kept.includes(raw) ? raw.id : undefined,
      ),
    );
    const text = draft.text.replace(PLACE, (place, _label, id) =>
      gone.has(id) ? '' : place,
    );
    return text.trim() || kept.length || hasFiles
      ? [{ ...draft, text, quotes: kept }]
      : [];
  };
  const texts = (drafts: Record<string, StoredDraft>) =>
    Object.fromEntries(
      Object.entries(drafts).flatMap(([key, draft]) =>
        strip(draft).map((next) => [key, next] as const),
      ),
    );
  chatDraftsStore.rewrite((held) => ({
    sessions: texts(held.sessions),
    activitySessions: texts(held.activitySessions),
    portable: savedDrafts(held).flatMap((draft) =>
      isSavedDraft(draft)
        ? strip(
            draft,
            'attachments' in draft &&
              Array.isArray(draft.attachments) &&
              draft.attachments.length > 0,
          )
        : [draft],
    ),
  }));
  // On this page too, when storage took none of it.
  portableDraftsStore.rewrite((drafts) =>
    drafts.flatMap((draft) => strip(draft, draft.attachments.length > 0)),
  );
}
