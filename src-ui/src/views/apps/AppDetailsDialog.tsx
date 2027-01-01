import type { LayoutMetadata } from '@kontourai/station-contracts/layout';
import {
  useCreatePersonalLayoutMutation,
  usePersonalLayoutQuery,
  useUpdatePersonalLayoutMutation,
} from '@kontourai/station-sdk';
import { useId, useState } from 'react';
import { boardSlugFromName, nextBoardSlug } from '../../app-shell/board-slug';
import { Button } from '../../components/Button';
import { Dialog } from '../../components/Dialog';
import { DisclosureToggle } from '../../components/DisclosureToggle';
import {
  describeWriteFailure,
  ErrorState,
  SkeletonBlock,
} from '../../components/state';
import { useUnsavedGuard } from '../../hooks/useUnsavedGuard';

export function AppDetailsDialog({
  board,
  listedBoard,
  takenSlugs,
  returnFocusTarget,
  onClose,
  onSaved,
}: {
  board?: LayoutMetadata;
  listedBoard?: LayoutMetadata;
  takenSlugs: readonly string[];
  returnFocusTarget: HTMLElement | null;
  onClose: () => void;
  onSaved: (slug: string, created: boolean) => void;
}) {
  const formId = useId();
  const [inspect, setInspect] = useState(false);
  const [name, setName] = useState(board?.name ?? '');
  const [description, setDescription] = useState(board?.description ?? '');
  const [icon, setIcon] = useState(board?.icon ?? '');
  const [saved, setSaved] = useState(false);
  const create = useCreatePersonalLayoutMutation();
  const update = useUpdatePersonalLayoutMutation();
  const pending = create.isPending || update.isPending;
  const mutationError = create.error ?? update.error;
  const dirty =
    !saved &&
    (name !== (board?.name ?? '') ||
      description !== (board?.description ?? '') ||
      icon !== (board?.icon ?? ''));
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
        title={board ? 'Edit app details' : 'New Board'}
        subtitle={
          board
            ? undefined
            : 'Create a personal dashboard, then choose its sections.'
        }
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
              disabled={pending || !name.trim() || (Boolean(board) && !dirty)}
            >
              {pending ? 'Saving…' : board ? 'Save details' : 'Create Board'}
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
              const result = board
                ? await update.mutateAsync({
                    layoutSlug: board.slug,
                    update: details,
                  })
                : await create.mutateAsync({
                    ...details,
                    slug:
                      boardSlugFromName(details.name, takenSlugs) ??
                      nextBoardSlug(takenSlugs),
                  });
              setSaved(true);
              onSaved(result.slug, !board);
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
          {board && (
            <DisclosureToggle
              expanded={inspect}
              onToggle={() => setInspect(!inspect)}
            >
              Inspect saved content
            </DisclosureToggle>
          )}
          {board &&
            inspect &&
            (listedBoard && matchesListing(board, listedBoard) ? (
              <SavedContent board={board} />
            ) : (
              <ChangedView />
            ))}
          {mutationError && (
            <ErrorState
              variant="compact"
              title="Could not save app details"
              description={`${describeWriteFailure(mutationError, create.error ? 'create the board' : 'save the app details')} Refresh the library before retrying an interrupted create.`}
            />
          )}
        </form>
      </Dialog>
      <DiscardModal />
    </>
  );
}

function matchesListing(board: LayoutMetadata, current: LayoutMetadata) {
  return (
    current.id === board.id &&
    current.slug === board.slug &&
    current.subject?.projectSlug === board.subject?.projectSlug &&
    current.owner?.kind === 'principal' &&
    board.owner?.kind === 'principal' &&
    current.owner.principal.id === board.owner.principal.id
  );
}

function ChangedView() {
  return (
    <ErrorState
      variant="compact"
      title="This view changed"
      description="Close this dialog and check your library again."
    />
  );
}

// Reauthorize on each open. A failed refresh can still leave a previous
// principal's or a now-hidden Project's content in the query cache.
function SavedContent({ board }: { board: LayoutMetadata }) {
  const query = usePersonalLayoutQuery(board.slug, {
    refetchOnMount: 'always',
    retry: false,
    cancelWhenInactive: true,
  });
  if (query.isPaused || query.isError) {
    return (
      <ErrorState
        variant="compact"
        title="Could not read saved content"
        description="Check your connection and access to this view."
        action={
          <Button type="button" onClick={() => void query.refetch()}>
            Retry
          </Button>
        }
      />
    );
  }
  if (!query.isFetchedAfterMount || query.isFetching || !query.data)
    return <SkeletonBlock count={2} label="Reading saved content" />;
  const layout = query.data;
  if (!matchesListing(board, layout)) return <ChangedView />;
  const { dashboard, dashboardProposal } = layout.config;
  if (dashboard === undefined && dashboardProposal === undefined)
    return <p>This view has no saved dashboard or pending proposal.</p>;
  return (
    <>
      <p>
        Copy the JSON to keep a private record of notes, links and filters. Live
        results are excluded.
      </p>
      {dashboard !== undefined && (
        <label>
          Saved dashboard
          <textarea
            readOnly
            rows={6}
            value={JSON.stringify(dashboard, null, 2)}
          />
        </label>
      )}
      {dashboardProposal !== undefined && (
        <label>
          Unpublished proposal
          <textarea
            readOnly
            rows={6}
            value={JSON.stringify(dashboardProposal, null, 2)}
          />
        </label>
      )}
    </>
  );
}
