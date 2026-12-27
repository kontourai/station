import type { FileAttachment } from '../types';
import {
  boundDraftQuotes,
  type DraftQuote,
  parseDraftQuote,
} from '../utils/answer-quotes';
import { isRecord } from '../utils/isRecord';
import {
  CHAT_DRAFT_MAX_CHARS,
  MAX_DRAFTS,
  readDraftState,
  restoreDraftText,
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
  return portable.slice(0, MAX_DRAFTS).map((draft) => ({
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

function restorePrompts(saved: PortableDraft[]) {
  return saved.map((draft) => ({ ...draft, ...restoreDraftText(draft) }));
}

let prompts = restorePrompts(readPortable(readDraftState()?.portable));
const listeners = new Set<() => void>();

function publish(saved: PortableDraft[]) {
  prompts = restorePrompts(saved);
  listeners.forEach((listener) => listener());
}

function savePortable(
  change: (drafts: PortableDraft[]) => PortableDraft[],
): void {
  const latest = readDraftState();
  if (!latest) throw new Error('Draft storage unavailable');
  const portable = change(readPortable(latest.portable));
  if (!writeDraftState({ ...latest, portable }))
    throw new Error('Draft storage unavailable');
  publish(portable);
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
    const latest = readDraftState();
    if (latest) publish(readPortable(latest.portable));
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
    savePortable((saved) => [draft, ...saved].slice(0, MAX_DRAFTS));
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
  clear(): void {
    savePortable(() => []);
  },
  /** Rewrites every saved draft, on this page even if storage refuses. */
  rewrite(change: (drafts: PortableDraft[]) => PortableDraft[]): void {
    const latest = readDraftState();
    const portable = change(latest ? readPortable(latest.portable) : prompts);
    if (latest) writeDraftState({ ...latest, portable });
    publish(portable);
  },
};
