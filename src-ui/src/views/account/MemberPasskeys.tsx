import { runAccountOperation } from '@kontourai/station-sdk/account-authentication';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useId, useRef, useState } from 'react';
import { Button } from '../../components/Button';
import { PlusGlyph } from '../../components/icons/Glyph';
import { ConfirmModal } from '../../components/modals/ConfirmModal';
import { Empty, ErrorState, SkeletonList } from '../../components/state';
import { userFacingErrorMessage } from '../../utils/errorText';
import {
  passkeyFailureMessage,
  passkeysSupported,
  runPasskeyCeremony,
} from './member-passkeys';

interface PasskeyView {
  id: string;
  name?: string;
  createdAt: string | null;
  synced: boolean;
}

interface RemovalSelection {
  id: string;
  label: string;
}

function passkeyDetails(entry: PasskeyView): string {
  const added = entry.createdAt ? Date.parse(entry.createdAt) : NaN;
  const date = Number.isFinite(added)
    ? `Added ${new Date(added).toLocaleString()}`
    : 'Added date unknown';
  return entry.synced ? `${date} · Synced` : date;
}

function readPasskeys(value: unknown): PasskeyView[] {
  if (
    !value ||
    typeof value !== 'object' ||
    !('passkeys' in value) ||
    !Array.isArray(value.passkeys)
  )
    throw new Error('Station returned an unreadable passkey list.');
  return value.passkeys.filter(
    (entry): entry is PasskeyView =>
      !!entry &&
      typeof entry === 'object' &&
      typeof entry.id === 'string' &&
      (entry.name === undefined || typeof entry.name === 'string') &&
      (entry.createdAt === null || typeof entry.createdAt === 'string') &&
      typeof entry.synced === 'boolean',
  );
}

/** The signed-in member's own passkeys: list, add, remove. */
export function MemberPasskeys({
  apiBase,
  paths,
  principalId,
}: {
  apiBase: string;
  paths: { list: string; add?: string; remove?: string };
  principalId: string;
}) {
  const client = useQueryClient();
  const listId = useId();
  const [notice, setNotice] = useState<string>();
  const [error, setError] = useState<string>();
  const [removing, setRemoving] = useState<RemovalSelection>();
  const currentRemoval = useRef<RemovalSelection | undefined>(undefined);
  useEffect(
    () => () => {
      currentRemoval.current = undefined;
    },
    [],
  );
  const key = ['account', apiBase, 'passkeys', principalId];
  const passkeys = useQuery({
    queryKey: key,
    queryFn: async () =>
      readPasskeys(await runAccountOperation(apiBase, paths.list, {})),
    retry: false,
    gcTime: 0,
  });
  const add = useMutation({
    mutationFn: () =>
      runPasskeyCeremony({
        apiBase,
        path: paths.add!,
        kind: 'register',
      }),
    onSuccess: () => setNotice('Passkey added.'),
    onError: (cause) =>
      setError(passkeyFailureMessage(cause) ?? userFacingErrorMessage(cause)),
    onSettled: () => client.invalidateQueries({ queryKey: key }),
  });
  const remove = useMutation({
    mutationFn: (selection: RemovalSelection) =>
      runAccountOperation(apiBase, paths.remove!, { id: selection.id }),
    onSuccess: (_data, selection) => {
      if (currentRemoval.current !== selection) return;
      currentRemoval.current = undefined;
      setRemoving(undefined);
      setNotice('Passkey removed.');
    },
    onSettled: () => client.invalidateQueries({ queryKey: key }),
  });
  const supported = passkeysSupported();

  return (
    <section className="account-entry__passkeys" aria-labelledby="passkeys">
      <div className="account-entry__passkeys-heading">
        <h3 id="passkeys">Passkeys</h3>
        {paths.add && supported && (
          <Button
            aria-label={add.isPending ? undefined : 'Add a passkey'}
            pending={add.isPending}
            pendingLabel="Waiting for passkey…"
            onClick={() => {
              setError(undefined);
              setNotice(undefined);
              add.mutate();
            }}
          >
            <PlusGlyph /> Add
          </Button>
        )}
      </div>
      {passkeys.isPending ? (
        <SkeletonList count={1} label="Reading passkeys" />
      ) : passkeys.isError ? (
        <ErrorState
          variant="compact"
          title="Passkeys are unavailable"
          description={userFacingErrorMessage(passkeys.error)}
          action={
            <Button onClick={() => void passkeys.refetch()}>Retry</Button>
          }
        />
      ) : passkeys.data.length === 0 ? (
        <Empty
          variant="compact"
          label={
            supported
              ? 'No passkeys yet. Add one to sign in without a password.'
              : 'This browser cannot use passkeys.'
          }
        />
      ) : (
        <ul className="account-entry__passkey-list">
          {passkeys.data.map((entry, index) => {
            const rowId = `${listId}-${index}`;
            const name = entry.name ?? 'Passkey';
            const details = passkeyDetails(entry);
            return (
              <li key={entry.id}>
                <div>
                  <strong id={`${rowId}-name`}>{name}</strong>
                  <small id={`${rowId}-details`}>{details}</small>
                </div>
                {paths.remove && (
                  <Button
                    variant="danger"
                    aria-describedby={`${rowId}-name ${rowId}-details`}
                    onClick={() => {
                      setError(undefined);
                      setNotice(undefined);
                      remove.reset();
                      const selection = {
                        id: entry.id,
                        label: `${name} · ${details}`,
                      };
                      currentRemoval.current = selection;
                      setRemoving(selection);
                    }}
                  >
                    Remove
                  </Button>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {notice && <p role="status">{notice}</p>}
      {error && <p role="alert">{error}</p>}
      <ConfirmModal
        isOpen={!!removing}
        title="Remove this passkey?"
        message={
          removing
            ? `${removing.label}. This passkey will no longer sign in to this Station. Signed-in sessions stay signed in.`
            : ''
        }
        confirmLabel="Remove passkey"
        variant="danger"
        role="alertdialog"
        pending={remove.isPending}
        error={
          remove.isError
            ? (passkeyFailureMessage(remove.error) ??
              userFacingErrorMessage(remove.error))
            : null
        }
        onConfirm={() => removing && remove.mutate(removing)}
        onCancel={() => {
          currentRemoval.current = undefined;
          setRemoving(undefined);
          remove.reset();
        }}
      />
    </section>
  );
}
