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

export interface StoredDraft {
  quotes?: unknown;
  text: string;
  updatedAt: number;
}

interface Draft extends StoredDraft {
  quotes?: DraftQuote[];
}

interface StoredState {
  sessions: Record<string, StoredDraft>;
  activitySessions: Record<string, StoredDraft>;
  portable: unknown;
}

/** Quotes that still belong to the draft: attachments, and citations its text anchors. */
function hasLiveQuote(
  draft: Draft | undefined,
  text = draft?.text ?? '',
): boolean {
  if (!draft?.quotes?.length) return false;
  const anchored = new Set(citationAnchorIds(text));
  return draft.quotes.some(
    (quote) => !isCitation(quote) || anchored.has(quote.id),
  );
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

function newest<T extends StoredDraft>(drafts: Record<string, T>) {
  return Object.fromEntries(
    Object.entries(drafts)
      .sort((a, b) => b[1].updatedAt - a[1].updatedAt)
      .slice(0, MAX_DRAFTS),
  );
}

function activityDraftKey(apiBase: string, threadId: string): string {
  return JSON.stringify([apiBase, threadId]);
}

function readSessionDrafts(value: unknown) {
  if (!isRecord(value)) return {};
  const valid: Record<string, StoredDraft> = {};
  for (const [key, draft] of Object.entries(value)) {
    if (
      isRecord(draft) &&
      typeof draft.text === 'string' &&
      typeof draft.updatedAt === 'number'
    ) {
      valid[key] = {
        text: draft.text,
        updatedAt: draft.updatedAt,
        quotes: draft.quotes,
      };
    }
  }
  return newest(valid);
}

// Migrate only for display. A v1 anchor can extend beyond the text cap.
// Writing it back during another chat's edit would cut it off on reload.
export function restoreDraftText({
  text,
  quotes,
}: {
  text: string;
  quotes?: unknown;
}) {
  const words = text.slice(0, CHAT_DRAFT_MAX_CHARS);
  if (!Array.isArray(quotes)) return { text: words, quotes: undefined };
  const restored = migrateLegacyDraftQuotes(
    words,
    quotes
      .map(parseDraftQuote)
      .filter((quote): quote is DraftQuote => quote !== null),
  );
  return { text: restored.text, quotes: boundDraftQuotes(restored.quotes) };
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
function restoreSessions(
  drafts: Record<string, StoredDraft> = {},
): Record<string, Draft> {
  return Object.fromEntries(
    Object.entries(drafts).map(([id, draft]) => [
      id,
      { ...draft, ...restoreDraftText(draft) },
    ]),
  );
}
function automaticDrafts() {
  const saved = readDraftState();
  return {
    sessions: restoreSessions(saved?.sessions),
    activitySessions: restoreSessions(saved?.activitySessions),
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
  draft?: Omit<Draft, 'updatedAt'>,
  group: DraftGroup = 'sessions',
) {
  const now = Date.now();
  const patch = <T extends StoredDraft>(drafts: Record<string, T>) => {
    if (!draft) {
      const { [key]: _removed, ...rest } = drafts;
      return rest;
    }
    // The latest edit must survive the cap even if the clock moves back.
    // The newest timestamp in storage can differ from the one in this tab.
    const updatedAt = Math.max(
      now,
      ...Object.values(drafts).map((item) => item.updatedAt + 1),
    );
    return newest({ ...drafts, [key]: { ...draft, updatedAt } });
  };
  state = { ...state, [group]: patch(state[group]) };
  const latest = readDraftState();
  if (latest) writeDraftState({ ...latest, [group]: patch(latest[group]) });
  notify();
}

/** What this tab holds, and what storage holds, for `forgetChatQuotes`. */
export const heldDrafts = () => [state, readDraftState()];

/** Rewrites every draft, in storage and in this tab. */
export function rewriteDrafts(
  change: <T extends StoredDraft>(
    drafts: Record<string, T>,
  ) => Record<string, T>,
) {
  const both = <S extends Pick<StoredState, DraftGroup>>(drafts: S) => ({
    ...drafts,
    sessions: change(drafts.sessions),
    activitySessions: change(drafts.activitySessions),
  });
  const latest = readDraftState();
  if (latest) writeDraftState(both(latest));
  // What this tab holds may never have reached storage, so it is changed in
  // place and not read back.
  state = both(state);
  notify();
}

function saveText(group: DraftGroup, key: string, text: string) {
  const current = state[group][key];
  if (!text && !hasLiveQuote(current, text)) {
    if (current) saveDraft(key, undefined, group);
    return;
  }
  saveDraft(
    key,
    {
      quotes: current?.quotes,
      text: capDraftText(text),
    },
    group,
  );
}

export const chatDraftsStore = {
  subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
  getSnapshot(): Readonly<Record<string, Draft>> {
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
        hasLiveQuote(state.sessions[sessionId]),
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
