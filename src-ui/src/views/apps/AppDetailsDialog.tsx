import type { LayoutMetadata } from '@kontourai/station-contracts/layout';
import { useUpdatePersonalLayoutMutation } from '@kontourai/station-sdk';
import { useId, useState } from 'react';
import { Button } from '../../components/Button';
import { Dialog } from '../../components/Dialog';
import { describeWriteFailure, ErrorState } from '../../components/state';
import { useUnsavedGuard } from '../../hooks/useUnsavedGuard';
import { InspectSavedContent } from './SavedLayoutContent';

export function AppDetailsDialog({
  board,
  listedBoard,
  returnFocusTarget,
  onClose,
  onSaved,
}: {
  board: LayoutMetadata;
  listedBoard?: LayoutMetadata;
  returnFocusTarget: HTMLElement | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const formId = useId();
  const [name, setName] = useState(board.name ?? '');
  const [description, setDescription] = useState(board.description ?? '');
  const [icon, setIcon] = useState(board.icon ?? '');
  const [saved, setSaved] = useState(false);
  const update = useUpdatePersonalLayoutMutation();
  const pending = update.isPending;
  const mutationError = update.error;
  const dirty =
    !saved &&
    (name !== (board.name ?? '') ||
      description !== (board.description ?? '') ||
      icon !== (board.icon ?? ''));
  const { guard, DiscardModal } = useUnsavedGuard(dirty, () => {
    if (pending) return false;
    onClose();
    return true;
  });
  const close = () => {
    if (pending) return;
    if (dirty) guard(() => undefined);
    else onClose();
  };

  return (
    <>
      <Dialog
        title="Edit app details"
        closeLabel="Close app details"
        onClose={close}
        dismissible={!pending}
        historyMode="none"
        returnFocusTarget={returnFocusTarget}
        footer={
          <>
            <Button disabled={pending} onClick={close}>
              Cancel
            </Button>
            <Button
              variant="primary"
              type="submit"
              form={formId}
              disabled={pending || !name.trim() || !dirty}
            >
              {pending ? 'Saving…' : 'Save details'}
            </Button>
          </>
        }
      >
        <form
          id={formId}
          className="apps-library__form"
          onSubmit={async (event) => {
            event.preventDefault();
            if (pending || !name.trim()) return;
            const details = {
              name: name.trim(),
              description: description.trim(),
              icon: icon.trim(),
            };
            try {
              await update.mutateAsync({
                layoutSlug: board.slug,
                update: details,
              });
              setSaved(true);
              onSaved();
            } catch {
              // The mutation retains the failure and this draft for inspection.
            }
          }}
        >
          <label>
            Name
            <input
              value={name}
              maxLength={200}
              required
              onChange={(event) => setName(event.target.value)}
            />
          </label>
          <label>
            Icon
            <input
              value={icon}
              maxLength={16}
              placeholder="Emoji or short symbol"
              onChange={(event) => setIcon(event.target.value)}
            />
          </label>
          <label>
            Description
            <textarea
              value={description}
              rows={3}
              maxLength={500}
              onChange={(event) => setDescription(event.target.value)}
            />
          </label>
          <InspectSavedContent board={board} listedBoard={listedBoard} />
          {mutationError && (
            <ErrorState
              variant="compact"
              title="Could not save app details"
              description={describeWriteFailure(
                mutationError,
                'save the app details',
              )}
            />
          )}
        </form>
      </Dialog>
      <DiscardModal />
    </>
  );
}
