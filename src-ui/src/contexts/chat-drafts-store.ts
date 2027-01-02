import { ownsStation } from '../lib/text-owner';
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
import { storageIsFull } from '../utils/storage-is-full';

const CHAT_DRAFTS_STORAGE_KEY = 'station:chat-drafts:v1';

export interface StoredDraft {
  quotes?: unknown;
  text: string;
  updatedAt: number;
  /** The chat it was written in, whose window has a key of its own. */
  conversationId?: string;
}

interface Draft extends StoredDraft {
  quotes?: DraftQuote[];
}

export interface HeldDrafts {
  sessions: Record<string, StoredDraft>;
  activitySessions: Record<string, StoredDraft>;
  portable: unknown;
}

/** Each person's own (`textOwner`), beside those stored without a name. */
interface StoredState extends HeldDrafts {
  people: Record<string, HeldDrafts>;
}

/** Whose drafts this page shows and stores; nobody's until it is confirmed. */
let person: string | undefined;
/** Who it was before the confirmation was lost. */
let lastPerson: string | undefined;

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
        ...(typeof draft.conversationId === 'string'
          ? { conversationId: draft.conversationId }
          : {}),
      };
    }
  }
  return valid;
}

function readHeld(value: Record<string, unknown>): HeldDrafts {
  return {
    sessions: readSessionDrafts(value.sessions),
    activitySessions: readSessionDrafts(value.activitySessions),
    portable: value.portable ?? [],
  };
}

// Migrate only for display: another chat's edit writes back what is stored.
export function restoreDraftText({
  text,
  quotes,
}: {
  text: string;
  quotes?: unknown;
}) {
  if (!Array.isArray(quotes)) return { text, quotes: undefined };
  const restored = migrateLegacyDraftQuotes(
    text,
    quotes
      .map(parseDraftQuote)
      .filter((quote): quote is DraftQuote => quote !== null),
  );
  return { text: restored.text, quotes: boundDraftQuotes(restored.quotes) };
}

export function readAllDrafts(): StoredState | undefined {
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
        people: {},
      };
    }
    return {
      ...readHeld(parsed),
      people: Object.fromEntries(
        Object.entries(isRecord(parsed.people) ? parsed.people : {})
          .filter((entry): entry is [string, Record<string, unknown>] =>
            isRecord(entry[1]),
          )
          .map(([owner, held]) => [owner, readHeld(held)]),
      ),
    };
  } catch {
    // A failed read cannot establish that other chats have no drafts.
    return undefined;
  }
}

/** `full`: this one has no room; what was stored before is untouched. */
export function writeAllDrafts(
  state: StoredState,
): 'kept' | 'full' | 'blocked' {
  try {
    window.localStorage.setItem(CHAT_DRAFTS_STORAGE_KEY, JSON.stringify(state));
    return 'kept';
  } catch (error) {
    // Automatic drafts can still be used in memory when storage is unavailable.
    return storageIsFull(error) ? 'full' : 'blocked';
  }
}

/** What this person has stored, or `undefined` if that cannot be known. */
export function readDraftState(): HeldDrafts | undefined {
  const all = person === undefined ? undefined : readAllDrafts();
  return (
    all &&
    (all.people[person!] ?? {
      sessions: {},
      activitySessions: {},
      portable: [],
    })
  );
}

export function writeDraftState(held: HeldDrafts) {
  const all = person === undefined ? undefined : readAllDrafts();
  if (!all) return 'blocked';
  return writeAllDrafts({
    ...all,
    people: { ...all.people, [person!]: held },
  });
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
/** Chats whose unsent text was stored without a name (`fromBefore`). */
let unnamed = new Set<string>();
function readUnnamedChats() {
  unnamed = new Set(
    ownsStation(person) ? Object.keys(readAllDrafts()?.sessions ?? {}) : [],
  );
}
/** Drafts that only this window has, because the browser has no room left. */
const withoutRoom = new Map<string, [DraftGroup, string]>();
const roomKey = (group: DraftGroup, key: string) => `${group}:${key}`;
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
    const conversationId = draft.conversationId ?? drafts[key]?.conversationId;
    return {
      ...drafts,
      [key]: {
        ...draft,
        updatedAt: now,
        ...(conversationId ? { conversationId } : {}),
      },
    };
  };
  state = { ...state, [group]: patch(state[group]) };
  const latest = readDraftState();
  const written =
    latest && writeDraftState({ ...latest, [group]: patch(latest[group]) });
  if (draft && written === 'full')
    withoutRoom.set(roomKey(group, key), [group, key]);
  else withoutRoom.delete(roomKey(group, key));
  notify();
}

function saveText(
  group: DraftGroup,
  key: string,
  text: string,
  conversationId?: string,
) {
  const current = state[group][key];
  if (!text && !hasLiveQuote(current, text)) {
    if (current) saveDraft(key, undefined, group);
    return;
  }
  saveDraft(
    key,
    {
      quotes: current?.quotes,
      text,
      conversationId,
    },
    group,
  );
}

/** Two texts for one box: the newer one has it, the other is not lost. */
function keepAsSavedDraft({ text, quotes, updatedAt }: Draft) {
  const held = readDraftState();
  if (!held) return;
  const saved = {
    id: `draft-${updatedAt}-${Math.random().toString(36).slice(2)}`,
    name: text.trim().slice(0, 48),
    text,
    quotes,
    createdAt: updatedAt,
    attachments: [],
    droppedImageNames: [],
    unreadableImageNames: [],
  };
  const others = Array.isArray(held.portable) ? held.portable : [];
  writeDraftState({ ...held, portable: [saved, ...others] });
}

const personListeners = new Set<() => void>();

export const chatDraftsStore = {
  person: () => person,
  /** Told whenever the page knows somebody else, or nobody. */
  onPerson(listener: () => void): void {
    personListeners.add(listener);
  },
  /**
   * From now on this person's drafts are shown and stored. What was typed
   * while nobody was confirmed is theirs, unless the page knew somebody else.
   */
  setPerson(next: string | undefined): void {
    if (next === person) return;
    const typed =
      person === undefined && (lastPerson ?? next) === next ? state : undefined;
    lastPerson = person ?? lastPerson;
    person = next;
    withoutRoom.clear();
    readUnnamedChats();
    state = automaticDrafts();
    if (next && typed)
      for (const group of ['sessions', 'activitySessions'] as const)
        for (const [key, { updatedAt: _at, ...draft }] of Object.entries(
          typed[group],
        )) {
          const before = state[group][key];
          if (before?.text && before.text !== draft.text)
            keepAsSavedDraft(before);
          saveDraft(key, draft, group);
        }
    personListeners.forEach((listener) => listener());
    notify();
  },
  /** Every draft on this device, whoever wrote it, and what is shown. */
  allHeld(): HeldDrafts[] {
    const all = readAllDrafts();
    return [
      ...(all ? [all, ...Object.values(all.people)] : []),
      { ...state, portable: [] },
    ];
  },
  /** Changes every stored draft, whoever wrote it, and what is shown. */
  rewrite(change: (held: HeldDrafts) => HeldDrafts): void {
    const all = readAllDrafts();
    if (all)
      writeAllDrafts({
        ...change(all),
        people: Object.fromEntries(
          Object.entries(all.people).map(([owner, held]) => [
            owner,
            change(held),
          ]),
        ),
      });
    const { sessions, activitySessions } = change({ ...state, portable: [] });
    state = {
      sessions: restoreSessions(sessions),
      activitySessions: restoreSessions(activitySessions),
    };
    personListeners.forEach((listener) => listener());
    notify();
  },
  /** This chat's earlier text is one of the Station owner's saved drafts. */
  hasTextFromBefore: (sessionId: string) => unnamed.has(sessionId),
  /** One of those was taken out. */
  unnamedChanged(): void {
    readUnnamedChats();
    notify();
  },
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
  /** Something was deleted: there may be room now. */
  tryAgainWithoutRoom(): void {
    for (const [group, key] of [...withoutRoom.values()]) {
      const { updatedAt: _at, ...draft } = state[group][key];
      saveDraft(key, draft, group);
    }
  },
  /** The browser had no room for it: a reload would lose it. */
  hasNoRoom(sessionId: string): boolean {
    return withoutRoom.has(roomKey('sessions', sessionId));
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
  set(sessionId: string, text: string, conversationId?: string): void {
    saveText('sessions', sessionId, text, conversationId);
  },
  getActivityDraft(apiBase: string, threadId: string): string {
    return (
      state.activitySessions[activityDraftKey(apiBase, threadId)]?.text ?? ''
    );
  },
  activityDraftHasNoRoom(apiBase: string, threadId: string): boolean {
    return withoutRoom.has(
      roomKey('activitySessions', activityDraftKey(apiBase, threadId)),
    );
  },
  setActivityDraft(apiBase: string, threadId: string, text: string): void {
    saveText('activitySessions', activityDraftKey(apiBase, threadId), text);
  },
  clearActivityDraft(apiBase: string, threadId: string): void {
    this.setActivityDraft(apiBase, threadId, '');
  },
  /**
   * Its chat was deleted here: the unsent text goes with it. No list of chats
   * says that, nor a chat Station cannot find: it may only be out of reach.
   */
  clearChat(conversationId: string): void {
    for (const [key, draft] of Object.entries(state.sessions))
      if ([key, draft.conversationId].includes(conversationId)) saveDraft(key);
  },
  clear(sessionId: string): void {
    if (sessionId in state.sessions) saveDraft(sessionId);
  },
};
