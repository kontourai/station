import type {
  MemoryClaimView,
  MemoryDeletionPreview,
} from '@kontourai/station-contracts/knowledge-memory';
import {
  type PrivateMemoryClient,
  PrivateMemoryRequestError,
  useApiMutation,
  useApiQuery,
} from '@kontourai/station-sdk';
import { useState } from 'react';
import { ConfirmModal } from '../../components/modals/ConfirmModal';

const memoryChanged = (error: unknown) =>
  error instanceof PrivateMemoryRequestError &&
  error.status === 409 &&
  error.code === 'memory_changed';

export function MemoryDelete({
  client,
  claim,
  scopeKey,
  onClose,
}: {
  client: PrivateMemoryClient;
  claim: MemoryClaimView;
  scopeKey: readonly (string | number)[];
  onClose: () => void;
}) {
  const preview = useApiQuery(
    ['memory', 'deletion', ...scopeKey, claim.proposalId],
    (signal) => client.deletion(claim.proposalId, signal),
    { retry: false, gcTime: 0, staleTime: 0, cancelWhenInactive: true },
  );
  // A reconnect may refresh the query while a deletion is unconfirmed.
  // Keep both the revision and the list the person agreed to together.
  const [submitted, setSubmitted] = useState<MemoryDeletionPreview>();
  const remove = useApiMutation(
    (revision: string) => client.remove(claim.proposalId, revision),
    {
      evictSettledVariables: true,
      onSuccess: onClose,
      onError: (error) => {
        // Something was written meanwhile: ask again about what is there now.
        if (memoryChanged(error)) {
          setSubmitted(undefined);
          void preview.refetch();
        }
      },
      invalidateKeys: [
        ['memory', 'queue'],
        ['memory', 'recall'],
      ],
    },
  );
  const unavailable =
    preview.error instanceof PrivateMemoryRequestError &&
    preview.error.status === 404;
  const changed = memoryChanged(remove.error);
  const data = submitted ?? preview.data;
  return (
    <ConfirmModal
      isOpen
      title={unavailable ? 'This memory is unavailable' : 'Delete this memory?'}
      message={`${claim.subject} · ${claim.property}: ${claim.value}`}
      details={
        unavailable ? undefined : (
          <div className="memory-review__deletion">
            {data && data.alsoDeleted.length > 0 && (
              <Titles
                label="Also deleted, because it rests only on this"
                titles={data.alsoDeleted}
              />
            )}
            {data && data.kept.length > 0 && (
              <Titles label="Stays, and may repeat it" titles={data.kept} />
            )}
            <p>
              Chats that already used it keep what they wrote. Backups and a
              connected Neo4j graph can still hold a copy.
            </p>
          </div>
        )
      }
      variant="danger"
      confirmLabel="Delete"
      cancelLabel={unavailable ? 'Close' : 'Cancel'}
      confirmDisabled={!data || preview.isFetching || preview.isError}
      pending={remove.isPending}
      error={
        preview.isError
          ? unavailable
            ? null
            : "Couldn't check what goes with it, so it can't be deleted now."
          : changed
            ? 'Your memories changed, so nothing was deleted. Look again, then delete.'
            : remove.isError
              ? 'Couldn’t confirm whether this memory was deleted. Try again.'
              : null
      }
      onConfirm={
        unavailable
          ? undefined
          : () => {
              if (!data) return;
              setSubmitted(data);
              remove.mutate(data.revision);
            }
      }
      onCancel={onClose}
    />
  );
}

function Titles({ label, titles }: { label: string; titles: string[] }) {
  return (
    <div>
      <strong>{label}</strong>
      <ul>
        {titles.map((title, index) => (
          // Two memories can have the same title.
          <li key={index}>{title}</li>
        ))}
      </ul>
    </div>
  );
}
