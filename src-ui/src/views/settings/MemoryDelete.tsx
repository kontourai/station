import type { MemoryClaimView } from '@kontourai/station-contracts/knowledge-memory';
import {
  type PrivateMemoryClient,
  PrivateMemoryRequestError,
  useApiMutation,
  useApiQuery,
} from '@kontourai/station-sdk';
import { ConfirmModal } from '../../components/modals/ConfirmModal';

const status = (error: unknown) =>
  error instanceof PrivateMemoryRequestError ? error.status : undefined;

/**
 * The question before a memory is deleted for good. It is gone from the list
 * afterwards, which says enough; what goes wrong is said here.
 */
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
  const remove = useApiMutation(
    (revision: string) => client.remove(claim.proposalId, revision),
    {
      evictSettledVariables: true,
      onSuccess: onClose,
      onError: (error) => {
        // Something was written meanwhile: ask again about what is there now.
        if (status(error) === 409) void preview.refetch();
      },
      invalidateKeys: [
        ['memory', 'queue'],
        ['memory', 'recall'],
      ],
    },
  );
  const gone = status(preview.error) === 404;
  const changed = status(remove.error) === 409;
  const { data } = preview;
  return (
    <ConfirmModal
      isOpen
      title={gone ? 'This memory is already gone' : 'Delete this memory?'}
      message={`${claim.subject} · ${claim.property}: ${claim.value}`}
      details={
        gone ? undefined : (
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
      cancelLabel={gone ? 'Close' : 'Cancel'}
      confirmDisabled={!data || preview.isFetching}
      pending={remove.isPending}
      error={
        changed
          ? 'Your memories changed, so nothing was deleted. Look again, then delete.'
          : remove.isError
            ? status(remove.error) === undefined
              ? 'Your Station didn’t answer. Try again to make sure it’s gone.'
              : "Couldn't delete it. It's still there."
            : preview.isError && !gone
              ? "Couldn't check what goes with it, so it can't be deleted now."
              : null
      }
      onConfirm={gone ? undefined : () => data && remove.mutate(data.revision)}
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
