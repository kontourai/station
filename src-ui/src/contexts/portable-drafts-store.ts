import { ownsStation } from '../lib/text-owner';
import type { FileAttachment } from '../types';
import {
  boundDraftQuotes,
  type DraftQuote,
  parseDraftQuote,
} from '../utils/answer-quotes';
import { isRecord } from '../utils/isRecord';
import {
  chatDraftsStore,
  readAllDrafts,
  readDraftState,
  restoreDraftText,
  type StoredDraft,
  writeAllDrafts,
  writeDraftState,
} from './chat-drafts-store';

const MAX_STASHED_IMAGES = 5;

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
  /** Stored before drafts had a name: only the Station's owner sees these. */
  fromBefore?: true;
}

export function isTextOnlyPrompt(draft: PortableDraft): boolean {
  return Boolean(
    draft.text.trim() &&
      !draft.attachments.length &&
      !draft.quotes?.length &&
      !draft.droppedImageNames.length &&
      !draft.unreadableImageNames.length,
  );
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

function readPortable(value: unknown): PortableDraft[] {
  const portable = Array.isArray(value)
    ? value.filter((draft): draft is PortableDraft => {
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
  // New prompts are prepended. Keep that order even if the clock moved back.
  return portable.map((draft) => ({
    ...draft,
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
  }));
}

export function insertedAt(
  drafts: readonly PortableDraft[],
  position: number,
  draft: PortableDraft,
) {
  return [...drafts.slice(0, position), draft, ...drafts.slice(position)];
}

function restorePrompts(saved: PortableDraft[]) {
  return saved.map((draft) => ({ ...draft, ...restoreDraftText(draft) }));
}

const BEFORE = 'before:';

/** What was stored without a name, for the person whose Station it is. */
function readUnnamed(): PortableDraft[] {
  if (!ownsStation(chatDraftsStore.person())) return [];
  const all = readAllDrafts();
  if (!all) return [];
  const texts = (group: 'sessions' | 'activitySessions') =>
    Object.entries<StoredDraft>(all[group]).map(([key, draft]) => ({
      id: `${BEFORE}${group}:${key}`,
      name: draft.text.trim().slice(0, 48) || 'Untitled draft',
      text: draft.text,
      quotes: draft.quotes as DraftQuote[] | undefined,
      createdAt: draft.updatedAt,
      attachments: [],
      droppedImageNames: [],
      unreadableImageNames: [],
    }));
  return [
    ...readPortable(all.portable),
    ...texts('sessions'),
    ...texts('activitySessions'),
  ].map((draft) => ({ ...draft, fromBefore: true as const }));
}

function removeUnnamed(id: string) {
  const all = readAllDrafts();
  if (!all) throw new Error('Draft storage unavailable');
  const without = (group: 'sessions' | 'activitySessions') =>
    Object.fromEntries(
      Object.entries(all[group]).filter(
        ([key]) => id !== `${BEFORE}${group}:${key}`,
      ),
    );
  const written = writeAllDrafts({
    ...all,
    sessions: without('sessions'),
    activitySessions: without('activitySessions'),
    portable: readPortable(all.portable).filter((draft) => draft.id !== id),
  });
  if (written !== 'kept') throw new Error('Draft storage unavailable');
}

const readSaved = () => [
  ...readPortable(readDraftState()?.portable),
  ...readUnnamed(),
];
let prompts = restorePrompts(readSaved());
const listeners = new Set<() => void>();

function publish(saved = readSaved()) {
  prompts = restorePrompts(saved);
  listeners.forEach((listener) => listener());
}
chatDraftsStore.onPerson(() => publish());

function savePortable(
  change: (drafts: PortableDraft[]) => PortableDraft[],
): void {
  const latest = readDraftState();
  if (!latest) throw new Error('Draft storage unavailable');
  const portable = change(readPortable(latest.portable));
  if (writeDraftState({ ...latest, portable }) !== 'kept')
    throw new Error('Draft storage unavailable');
  publish();
}

export type DraftAttachmentEncoder = (
  attachment: FileAttachment,
) => Promise<FileAttachment>;

export const portableDraftsStore = {
  subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
  getSnapshot(): readonly PortableDraft[] {
    return prompts;
  },
  refresh(): void {
    if (readDraftState()) publish();
  },
  async stash(
    name: string,
    text: string,
    attachments: readonly FileAttachment[],
    encode?: DraftAttachmentEncoder,
    quotes: readonly DraftQuote[] = [],
  ): Promise<PortableDraft> {
    const createdAt = Date.now();
    const id = `draft-${createdAt}-${globalThis.crypto?.randomUUID?.() ?? Math.random().toString(36).slice(2)}`;
    const images = attachments.filter((item) => item.type.startsWith('image/'));
    const files = attachments.filter((item) => !item.type.startsWith('image/'));
    const kept = images.slice(0, MAX_STASHED_IMAGES);
    let draft: PortableDraft = {
      id,
      name: name.trim() || text.trim().slice(0, 48) || 'Untitled draft',
      text,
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
    savePortable((saved) => [draft, ...saved]);
    if (!encode) return draft;
    // When image work is needed, the words must survive an interrupted encode.
    for (const attachment of kept) {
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
      savePortable((saved) =>
        saved.map((item) => (item.id === id ? draft : item)),
      );
    }
    return draft;
  },
  /** Makes room, so a text that had none is stored now. */
  remove(id: string): void {
    if (prompts.find((draft) => draft.id === id)?.fromBefore) {
      removeUnnamed(id);
      chatDraftsStore.unnamedChanged();
      publish();
    } else savePortable((saved) => saved.filter((draft) => draft.id !== id));
    chatDraftsStore.tryAgainWithoutRoom();
  },
  /** Undoes `remove`, at the place it had. */
  putBack(
    { fromBefore: _unnamed, ...draft }: PortableDraft,
    position: number,
  ): void {
    savePortable((saved) => insertedAt(saved, position, draft));
  },
  clear(): void {
    savePortable(() => []);
  },
  /** Rewrites every saved draft, on this page even if storage refuses. */
  rewrite(change: (drafts: PortableDraft[]) => PortableDraft[]): void {
    const latest = readDraftState();
    if (!latest) {
      publish(change(prompts));
      return;
    }
    const portable = change(readPortable(latest.portable));
    writeDraftState({ ...latest, portable });
    publish([...portable, ...change(readUnnamed())]);
  },
};
