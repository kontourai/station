import { useId, useLayoutEffect, useState, useSyncExternalStore } from 'react';
import {
  insertedAt,
  isTextOnlyPrompt,
  type PortableDraft,
  portableDraftsStore,
} from '../../contexts/portable-drafts-store';
import type { FileAttachment } from '../../types';
import type { DraftQuote } from '../../utils/answer-quotes';
import { Button } from '../Button';
import { Dialog } from '../Dialog';
import { TrashGlyph } from '../icons/Glyph';
import { Empty } from '../state';
import './PortableDraftsMenu.css';
import { ComposerIconAction } from './ComposerIconAction';
import { composerDisplayValue } from './composer-mentions';

interface PortableDraftsMenuProps {
  hideTrigger?: boolean;
  textOnly?: boolean;
  quotes?: readonly DraftQuote[];
  input: string;
  attachments: FileAttachment[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onRestore: (draft: PortableDraft) => void;
}

export function PortableDraftsMenu({
  input,
  hideTrigger = false,
  textOnly = false,
  quotes = [],
  attachments,
  open,
  onOpenChange,
  onRestore,
}: PortableDraftsMenuProps) {
  const savedDrafts = useSyncExternalStore(
    portableDraftsStore.subscribe,
    portableDraftsStore.getSnapshot,
    portableDraftsStore.getSnapshot,
  );
  // Another tab can save a prompt while this composer stays mounted.
  useLayoutEffect(() => {
    if (open) portableDraftsStore.refresh();
  }, [open]);
  const nameId = useId();
  const [name, setName] = useState('');
  const [status, setStatus] = useState<'idle' | 'saving' | 'saved' | 'failed'>(
    'idle',
  );
  // Its place stays until the next one goes, so nothing moves under the finger.
  const [deleted, setDeleted] = useState<{
    draft: PortableDraft;
    position: number;
  }>();
  const [refused, setRefused] = useState(false);
  const attempt = (change: () => void) => {
    try {
      change();
      setRefused(false);
      return true;
    } catch {
      setRefused(true);
      return false;
    }
  };
  const remove = (draft: PortableDraft) => {
    const position = savedDrafts.indexOf(draft);
    if (attempt(() => portableDraftsStore.remove(draft.id)))
      setDeleted({ draft, position });
  };
  const undo = () => {
    if (!deleted) return;
    const { draft, position } = deleted;
    if (attempt(() => portableDraftsStore.putBack(draft, position)))
      setDeleted(undefined);
  };
  const rows = deleted
    ? insertedAt(savedDrafts, deleted.position, deleted.draft)
    : savedDrafts;
  const drafts = textOnly ? rows.filter(isTextOnlyPrompt) : rows;
  const canSave =
    status !== 'saving' &&
    Boolean(input.trim() || attachments.length || quotes.length);
  const close = () => {
    setStatus('idle');
    setDeleted(undefined);
    setRefused(false);
    onOpenChange(false);
  };

  return (
    <>
      {!hideTrigger && (
        <ComposerIconAction
          label="Drafts"
          className="chat-input__drafts-button"
          expanded={open}
          onClick={() => onOpenChange(true)}
        >
          <svg
            viewBox="0 0 24 24"
            width="18"
            height="18"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            aria-hidden="true"
          >
            <path d="M7 3h8l4 4v14H7z" />
            <path d="M15 3v5h4M10 12h6M10 16h6M3 7v14" />
          </svg>
        </ComposerIconAction>
      )}
      {open && (
        <Dialog
          title="Saved drafts"
          subtitle="Keep a prompt to use in another chat on this device."
          closeLabel="Close saved drafts"
          onClose={close}
          historyMode="entry"
          panelClassName="portable-drafts-menu"
        >
          <form
            className="portable-drafts-menu__form"
            onSubmit={async (event) => {
              event.preventDefault();
              if (!canSave) return;
              setStatus('saving');
              try {
                await portableDraftsStore.stash(
                  name,
                  input,
                  attachments,
                  undefined,
                  quotes,
                );
                setName('');
                setStatus('saved');
              } catch {
                setStatus('failed');
              }
            }}
          >
            <label htmlFor={nameId}>
              Draft name <span>(optional)</span>
            </label>
            <input
              id={nameId}
              value={name}
              onChange={(event) => {
                setName(event.target.value);
                setStatus('idle');
              }}
              placeholder="Use the prompt text as the name"
            />
            <Button variant="primary" type="submit" disabled={!canSave}>
              {status === 'saving' ? 'Saving…' : 'Save current prompt'}
            </Button>
            <p className="portable-drafts-menu__hint" role="status">
              {status === 'failed'
                ? 'Draft not saved. Check storage on this device and try again.'
                : status === 'saved'
                  ? 'Draft saved. Your current message is still in the composer.'
                  : textOnly
                    ? 'Saves the text of this message.'
                    : 'Saves a copy of your message, attachments, and quoted context.'}
            </p>
          </form>
          <h3 className="portable-drafts-menu__heading">Saved prompts</h3>
          {drafts.length === 0 && (
            <Empty
              label="Save prompts for later"
              description="Write a message in the composer, then save it here to reuse later. Drafts stay on this device."
            />
          )}
          <ul className="portable-drafts-menu__list" aria-label="Saved drafts">
            {drafts.map((draft) =>
              draft === deleted?.draft ? (
                <li key={draft.id} className="portable-drafts-menu__deleted">
                  <span role="status">
                    {refused
                      ? 'Not put back. Storage on this device is full.'
                      : `Deleted “${draft.name}”`}
                  </span>
                  <Button variant="ghost" autoFocus onClick={undo}>
                    Undo
                  </Button>
                </li>
              ) : (
                <li key={draft.id}>
                  <Button
                    variant="ghost"
                    className="portable-drafts-menu__draft"
                    type="button"
                    onClick={() => {
                      onRestore(draft);
                      close();
                    }}
                  >
                    <strong>{draft.name}</strong>
                    <span>
                      {composerDisplayValue(draft.text) ||
                        (draft.quotes?.length
                          ? 'Quoted context'
                          : 'Image-only prompt')}
                    </span>
                    {draft.fromBefore && <small>From before the update</small>}
                    {draft.droppedImageNames.length > 0 && (
                      <small>
                        Dropped: {draft.droppedImageNames.join(', ')}
                      </small>
                    )}
                    {draft.unreadableImageNames.length > 0 && (
                      <small>
                        Unreadable: {draft.unreadableImageNames.join(', ')}
                      </small>
                    )}
                  </Button>
                  <Button
                    variant="ghost"
                    className="portable-drafts-menu__delete"
                    aria-label={`Delete ${draft.name}`}
                    title="Delete"
                    onClick={() => remove(draft)}
                  >
                    <TrashGlyph />
                  </Button>
                </li>
              ),
            )}
          </ul>
        </Dialog>
      )}
    </>
  );
}
