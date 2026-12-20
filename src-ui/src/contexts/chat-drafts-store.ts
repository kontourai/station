import type { FileAttachment } from '../types';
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
const MAX_DRAFTS = 20;
export const CHAT_DRAFT_MAX_CHARS = 20_000;
const MAX_STASHED_IMAGES = 5;

interface StoredDraft {
  quotes?: DraftQuote[];
  text: string;
  updatedAt: number;
}

type StoredDrafts = Record<string, StoredDraft>;

/** Deliberately has no model, engine, provider, or connection field. */
export interface PortableDraft {
  quotes?: DraftQuote[];
  id: string;
  name: string;
  text: string;
  createdAt: number;
  attachments: FileAttachment[];
  droppedImageNames: string[];
  unreadableImageNames: string[];
}

interface StoredState {
  sessions: StoredDrafts;
  activitySessions: StoredDrafts;
  portable: PortableDraft[];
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

function draftsWithText(
  drafts: StoredDrafts,
  key: string,
  text: string,
): StoredDrafts {
  if (!text && !liveQuoteCount(drafts[key], text)) {
    if (!(key in drafts)) return drafts;
    const { [key]: _removed, ...rest } = drafts;
    return rest;
  }
  return Object.fromEntries(
    Object.entries({
      ...drafts,
      [key]: {
        quotes: drafts[key]?.quotes,
        text: capDraftText(text),
        updatedAt: Date.now(),
      },
    })
      .sort((a, b) => b[1].updatedAt - a[1].updatedAt)
      .slice(0, MAX_DRAFTS),
  );
}

function activityDraftKey(apiBase: string, threadId: string): string {
  return JSON.stringify([apiBase, threadId]);
}

function isStoredAttachment(value: unknown): value is FileAttachment {
  return (
    isRecord(value) &&
    typeof value.id === 'string' &&
    typeof value.name === 'string' &&
    typeof value.type === 'string' &&
    typeof value.size === 'number' &&
    typeof value.data === 'string'
  );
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
  return Object.fromEntries(
    Object.entries(result)
      .sort((a, b) => b[1].updatedAt - a[1].updatedAt)
      .slice(0, MAX_DRAFTS),
  );
}

/** A portable draft's text and quotes, with v1 answer quotes as citations. */
function migratedPortableText(draft: PortableDraft): {
  text: string;
  quotes?: DraftQuote[];
} {
  if (!Array.isArray(draft.quotes)) return { text: draft.text };
  const restored = migrateLegacyDraftQuotes(
    draft.text.slice(0, CHAT_DRAFT_MAX_CHARS),
    draft.quotes
      .map(parseDraftQuote)
      .filter((quote): quote is DraftQuote => quote !== null),
  );
  return { text: restored.text, quotes: boundDraftQuotes(restored.quotes) };
}

function readState(): StoredState {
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
    const portable = Array.isArray(parsed.portable)
      ? parsed.portable.filter((draft): draft is PortableDraft => {
          if (!isRecord(draft)) return false;
          return (
            typeof draft.id === 'string' &&
            typeof draft.name === 'string' &&
            typeof draft.text === 'string' &&
            typeof draft.createdAt === 'number' &&
            Array.isArray(draft.attachments) &&
            Array.isArray(draft.droppedImageNames) &&
            Array.isArray(draft.unreadableImageNames)
          );
        })
      : [];
    return {
      sessions: readSessionDrafts(parsed.sessions),
      activitySessions: readSessionDrafts(parsed.activitySessions),
      portable: portable
        .map((draft) => ({
          ...draft,
          ...migratedPortableText(draft),
          // Elements too, not just the array: a restored attachment is read
          // as `type.startsWith(...)` and handed to the composer, so one entry
          // in an older or corrupt shape would throw inside render.
          attachments: draft.attachments.filter(isStoredAttachment),
          droppedImageNames: draft.droppedImageNames.filter(
            (name): name is string => typeof name === 'string',
          ),
          unreadableImageNames: draft.unreadableImageNames.filter(
            (name): name is string => typeof name === 'string',
          ),
        }))
        .sort((a, b) => b.createdAt - a.createdAt)
        .slice(0, MAX_DRAFTS),
    };
  } catch {
    return { sessions: {}, activitySessions: {}, portable: [] };
  }
}

function writeState(state: StoredState): boolean {
  try {
    window.localStorage.setItem(CHAT_DRAFTS_STORAGE_KEY, JSON.stringify(state));
    return true;
  } catch {
    // Automatic drafts can still be used in memory when storage is unavailable.
    return false;
  }
}

const EMPTY_QUOTES: readonly DraftQuote[] = [];
let state = readState();
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((listener) => listener());

function savePortable(portable: PortableDraft[]): void {
  const next = { ...state, portable };
  if (!writeState(next)) throw new Error('Draft storage unavailable');
  state = next;
  notify();
}

export type DraftAttachmentEncoder = (
  attachment: FileAttachment,
) => Promise<FileAttachment>;

export const chatDraftsStore = {
  subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
  getSnapshot(): Readonly<StoredDrafts> {
    return state.sessions;
  },
  getPortableSnapshot(): readonly PortableDraft[] {
    return state.portable;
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
    state = {
      ...state,
      sessions: {
        ...state.sessions,
        [sessionId]: {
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
        },
      },
    };
    state = {
      ...state,
      sessions: Object.fromEntries(
        Object.entries(state.sessions)
          .sort((a, b) => b[1].updatedAt - a[1].updatedAt)
          .slice(0, MAX_DRAFTS),
      ),
    };
    writeState(state);
    notify();
  },
  consumeQuotes(sessionId: string, sent: readonly DraftQuote[]): void {
    const current = state.sessions[sessionId];
    if (!current) return;
    state = {
      ...state,
      sessions: {
        ...state.sessions,
        [sessionId]: {
          ...current,
          quotes: (current.quotes ?? []).filter(
            (quote) => !sent.includes(quote),
          ),
        },
      },
    };
    writeState(state);
    notify();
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
    state = {
      ...state,
      sessions: {
        ...state.sessions,
        [sessionId]: {
          ...current,
          updatedAt: Date.now(),
          quotes: current.quotes.map((quote) =>
            isCitation(quote) && quote.id === citation.id ? citation : quote,
          ),
        },
      },
    };
    writeState(state);
    notify();
  },
  removeQuote(sessionId: string, index: number): void {
    const current = state.sessions[sessionId];
    if (!current) return;
    state = {
      ...state,
      sessions: {
        ...state.sessions,
        [sessionId]: {
          ...current,
          quotes: (current.quotes ?? []).filter((_, i) => i !== index),
        },
      },
    };
    writeState(state);
    notify();
  },
  hasDraft(sessionId: string): boolean {
    return Boolean(
      state.sessions[sessionId]?.text.trim() ||
        liveQuoteCount(state.sessions[sessionId]),
    );
  },
  set(sessionId: string, text: string): void {
    const sessions = draftsWithText(state.sessions, sessionId, text);
    if (sessions === state.sessions) return;
    state = { ...state, sessions };
    writeState(state);
    notify();
  },
  getActivityDraft(apiBase: string, threadId: string): string {
    return (
      state.activitySessions[activityDraftKey(apiBase, threadId)]?.text ?? ''
    );
  },
  setActivityDraft(apiBase: string, threadId: string, text: string): void {
    const activitySessions = draftsWithText(
      state.activitySessions,
      activityDraftKey(apiBase, threadId),
      text,
    );
    if (activitySessions === state.activitySessions) return;
    state = { ...state, activitySessions };
    writeState(state);
    notify();
  },
  clearActivityDraft(apiBase: string, threadId: string): void {
    this.setActivityDraft(apiBase, threadId, '');
  },
  clear(sessionId: string): void {
    if (!(sessionId in state.sessions)) return;
    const { [sessionId]: _removed, ...sessions } = state.sessions;
    state = { ...state, sessions };
    writeState(state);
    notify();
  },
  async stash(
    name: string,
    text: string,
    attachments: readonly FileAttachment[],
    encode?: DraftAttachmentEncoder,
    quotes: readonly DraftQuote[] = [],
  ): Promise<PortableDraft> {
    const createdAt = Date.now();
    const id = `draft-${createdAt}`;
    const images = attachments.filter((item) => item.type.startsWith('image/'));
    const files = attachments.filter((item) => !item.type.startsWith('image/'));
    const kept = images.slice(0, MAX_STASHED_IMAGES);
    let draft: PortableDraft = {
      id,
      name: name.trim() || text.trim().slice(0, 48) || 'Untitled draft',
      text: text.slice(0, CHAT_DRAFT_MAX_CHARS),
      createdAt,
      // Composer attachments already contain their bytes. Store the complete
      // prompt in one write so a quota failure cannot evict an older prompt.
      attachments: encode ? files : [...files, ...kept],
      ...(quotes.length
        ? {
            quotes: boundDraftQuotes(
              quotes
                .map(parseDraftQuote)
                .filter((quote): quote is DraftQuote => quote !== null),
            ),
          }
        : {}),
      droppedImageNames: images
        .slice(MAX_STASHED_IMAGES)
        .map((item) => item.name),
      unreadableImageNames: [],
    };
    savePortable([draft, ...state.portable].slice(0, MAX_DRAFTS));
    if (!encode) return draft;
    // When image work is needed, the words must survive an interrupted encode.
    for (const attachment of kept) {
      const previous = draft;
      try {
        const image = await encode(attachment);
        draft = { ...draft, attachments: [...draft.attachments, image] };
      } catch {
        draft = {
          ...draft,
          unreadableImageNames: [
            ...draft.unreadableImageNames,
            attachment.name,
          ],
        };
      }
      savePortable(
        state.portable.map((item) => (item === previous ? draft : item)),
      );
    }
    return draft;
  },
  clearPortable(): void {
    if (state.portable.length === 0) return;
    state = { ...state, portable: [] };
    writeState(state);
    notify();
  },
};
