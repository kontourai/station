import {
  boundDraftQuotes,
  citationAnchorIds,
  type DraftQuote,
  isCitation,
  MAX_DRAFT_QUOTES,
  migrateLegacyDraftQuotes,
  parseDraftQuote,
} from '../utils/answer-quotes';
import type { SavedCitation } from '../utils/citation-model';
import { isRecord } from '../utils/isRecord';

const CHAT_DRAFTS_STORAGE_KEY = 'station:chat-drafts:v1';
export const MAX_DRAFTS = 20;
export const CHAT_DRAFT_MAX_CHARS = 20_000;

interface StoredDraft {
  quotes?: DraftQuote[];
  text: string;
  updatedAt: number;
}

type StoredDrafts = Record<string, StoredDraft>;

interface StoredState {
  sessions: StoredDrafts;
  activitySessions: StoredDrafts;
  portable: unknown;
}

/** Quotes that still belong to the draft: attachments, and citations its text anchors. */
function liveQuoteCount(
  draft: StoredDraft | undefined,
  text = draft?.text ?? '',
): number {
  if (!draft?.quotes?.length) return 0;
  const anchored = new Set(citationAnchorIds(text));
  return draft.quotes.filter(
    (quote) => !isCitation(quote) || anchored.has(quote.id),
  ).length;
}

/**
 * A draft's text within the saved length. A composer token the cap would
 * cut is left out whole, so a reload never finds half an anchor.
 */
function capDraftText(text: string): string {
  if (text.length <= CHAT_DRAFT_MAX_CHARS) return text;
  const capped = text.slice(0, CHAT_DRAFT_MAX_CHARS);
  const open = capped.lastIndexOf('@[');
  return open > capped.lastIndexOf(']') ? capped.slice(0, open) : capped;
}

function newest(drafts: StoredDrafts): StoredDrafts {
  return Object.fromEntries(
    Object.entries(drafts)
      .sort((a, b) => b[1].updatedAt - a[1].updatedAt)
      .slice(0, MAX_DRAFTS),
  );
}

function activityDraftKey(apiBase: string, threadId: string): string {
  return JSON.stringify([apiBase, threadId]);
}

function readSessionDrafts(value: unknown): StoredDrafts {
  if (!isRecord(value)) return {};
  const result: StoredDrafts = {};
  for (const [sessionId, candidateValue] of Object.entries(value)) {
    if (!isRecord(candidateValue)) continue;
    if (
      typeof candidateValue.text !== 'string' ||
      typeof candidateValue.updatedAt !== 'number'
    )
      continue;
    // Anchors for migrated quotes go after the capped text, so migration
    // itself never cuts one off.
    const restored = migrateLegacyDraftQuotes(
      candidateValue.text.slice(0, CHAT_DRAFT_MAX_CHARS),
      Array.isArray(candidateValue.quotes)
        ? candidateValue.quotes
            .map(parseDraftQuote)
            .filter((quote): quote is DraftQuote => quote !== null)
        : [],
    );
    result[sessionId] = {
      text: restored.text,
      ...(Array.isArray(candidateValue.quotes)
        ? { quotes: boundDraftQuotes(restored.quotes) }
        : {}),
      updatedAt: candidateValue.updatedAt,
    };
  }
  return newest(result);
}

export function readDraftState(): StoredState | undefined {
  try {
    const parsed = JSON.parse(
      window.localStorage.getItem(CHAT_DRAFTS_STORAGE_KEY) || '{}',
    ) as unknown;
    // The original v1 value was the session-id map itself. Keep reading it.
    if (!isRecord(parsed) || !('sessions' in parsed)) {
      return {
        sessions: readSessionDrafts(parsed),
        activitySessions: {},
        portable: [],
      };
    }
    return {
      sessions: readSessionDrafts(parsed.sessions),
      activitySessions: readSessionDrafts(parsed.activitySessions),
      portable: parsed.portable ?? [],
    };
  } catch {
    // A failed read cannot establish that other chats have no drafts.
    return undefined;
  }
}

export function writeDraftState(state: StoredState): boolean {
  try {
    window.localStorage.setItem(CHAT_DRAFTS_STORAGE_KEY, JSON.stringify(state));
    return true;
  } catch {
    // Automatic drafts can still be used in memory when storage is unavailable.
    return false;
  }
}

const EMPTY_QUOTES: readonly DraftQuote[] = [];
function automaticDrafts() {
  const saved = readDraftState();
  return {
    sessions: saved?.sessions ?? {},
    activitySessions: saved?.activitySessions ?? {},
  };
}
let state = automaticDrafts();
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((listener) => listener());

type DraftGroup = 'sessions' | 'activitySessions';

// Other tabs may have saved or discarded a draft since this tab opened.
// Commit only this entry. Keep the live copies (including quote identities)
// separate so failed writes remain editable without replaying them later.
function saveDraft(
  key: string,
  draft?: StoredDraft,
  group: DraftGroup = 'sessions',
) {
  const patch = (drafts: StoredDrafts) => {
    if (draft) return newest({ ...drafts, [key]: draft });
    const { [key]: _removed, ...rest } = drafts;
    return rest;
  };
  state = { ...state, [group]: patch(state[group]) };
  const latest = readDraftState();
  if (latest) writeDraftState({ ...latest, [group]: patch(latest[group]) });
  notify();
}

function saveText(group: DraftGroup, key: string, text: string) {
  const current = state[group][key];
  if (!text && !liveQuoteCount(current, text)) {
    if (current) saveDraft(key, undefined, group);
    return;
  }
  saveDraft(
    key,
    {
      quotes: current?.quotes,
      text: capDraftText(text),
      updatedAt: Date.now(),
    },
    group,
  );
}

export const chatDraftsStore = {
  subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
  getSnapshot(): Readonly<StoredDrafts> {
    return state.sessions;
  },
  get(sessionId: string): string {
    return state.sessions[sessionId]?.text ?? '';
  },
  getQuotes(sessionId: string): readonly DraftQuote[] {
    return state.sessions[sessionId]?.quotes ?? EMPTY_QUOTES;
  },
  addQuote(sessionId: string, quote: DraftQuote): void {
    const current = state.sessions[sessionId];
    const quotes = current?.quotes ?? [];
    if (!parseDraftQuote(quote)) throw new Error('Invalid quote');
    if (
      !isCitation(quote) &&
      quotes.filter((saved) => !isCitation(saved)).length >= MAX_DRAFT_QUOTES
    )
      throw new Error(
        'Remove terminal output or a comment before adding another. A draft can hold three.',
      );
    saveDraft(sessionId, {
      text: current?.text ?? '',
      updatedAt: Date.now(),
      quotes: boundDraftQuotes(
        [
          ...quotes.filter(
            (saved) =>
              !(
                isCitation(saved) &&
                isCitation(quote) &&
                saved.id === quote.id
              ),
          ),
          quote,
        ],
        current?.text,
      ),
    });
  },
  consumeQuotes(sessionId: string, sent: readonly DraftQuote[]): void {
    const current = state.sessions[sessionId];
    if (!current) return;
    saveDraft(sessionId, {
      ...current,
      quotes: (current.quotes ?? []).filter((quote) => !sent.includes(quote)),
    });
  },
  /** Replaces the saved citation with the same id (a comment change). */
  updateCitation(sessionId: string, citation: SavedCitation): void {
    const current = state.sessions[sessionId];
    if (
      !current?.quotes?.some(
        (quote) => isCitation(quote) && quote.id === citation.id,
      )
    )
      return;
    if (!parseDraftQuote(citation)) throw new Error('Invalid citation');
    saveDraft(sessionId, {
      ...current,
      updatedAt: Date.now(),
      quotes: current.quotes.map((quote) =>
        isCitation(quote) && quote.id === citation.id ? citation : quote,
      ),
    });
  },
  removeQuote(sessionId: string, index: number): void {
    const current = state.sessions[sessionId];
    if (!current) return;
    saveDraft(sessionId, {
      ...current,
      quotes: (current.quotes ?? []).filter((_, i) => i !== index),
    });
  },
  hasDraft(sessionId: string): boolean {
    return Boolean(
      state.sessions[sessionId]?.text.trim() ||
        liveQuoteCount(state.sessions[sessionId]),
    );
  },
  set(sessionId: string, text: string): void {
    saveText('sessions', sessionId, text);
  },
  getActivityDraft(apiBase: string, threadId: string): string {
    return (
      state.activitySessions[activityDraftKey(apiBase, threadId)]?.text ?? ''
    );
  },
  setActivityDraft(apiBase: string, threadId: string, text: string): void {
    saveText('activitySessions', activityDraftKey(apiBase, threadId), text);
  },
  clearActivityDraft(apiBase: string, threadId: string): void {
    this.setActivityDraft(apiBase, threadId, '');
  },
  clear(sessionId: string): void {
    if (sessionId in state.sessions) saveDraft(sessionId);
  },
};
