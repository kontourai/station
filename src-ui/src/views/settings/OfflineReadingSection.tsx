import { useConnections } from '@kontourai/station-connect';
import { currentDeviceNoun } from '@kontourai/station-connect/current-device';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { Button } from '../../components/Button';
import { PageRow } from '../../components/PageRow';
import { ErrorState } from '../../components/state/ErrorState';
import { Toggle } from '../../components/Toggle';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { useAuthorityPersistence } from '../../contexts/AuthorityPersistenceContext';
import {
  configureOfflineReading,
  offlineReadingBinding,
  readOfflineReading,
  subscribeOfflineReading,
} from '../../lib/offlineReading';
import { requestPersistentStorage } from '../../lib/persistentStorage';
import { settingsRow } from './settings-catalog';

/** Keeps recent chats readable on this device while Station can't be reached. */
export function OfflineReadingRow() {
  const { namespace } = useAuthorityPersistence();
  return namespace ? <VerifiedOfflineReadingRow namespace={namespace} /> : null;
}

/**
 * One line and one switch. The copies themselves are read where they are
 * needed, on the screen that shows while Station can't be reached
 * (`OfflineReadingBoundary`); here they are only counted, to clear them.
 */
function VerifiedOfflineReadingRow({ namespace }: { namespace: string }) {
  const scope = useHostRequestAuthorityScope();
  const { captureCredentialEvidence } = useConnections();
  const binding = offlineReadingBinding(captureCredentialEvidence());
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const saved = useQuery({
    queryKey: ['offline-reading', namespace],
    queryFn: () => readOfflineReading(namespace),
    refetchOnMount: 'always',
    refetchOnWindowFocus: true,
    networkMode: 'always',
  });
  const refetch = saved.refetch;
  useEffect(() => subscribeOfflineReading(() => void refetch()), [refetch]);
  const ready = Boolean(scope && binding) && !busy;
  /** Turning it off clears the copies; clearing alone leaves it on. */
  const change = async (...steps: boolean[]) => {
    if (!scope || !binding) return;
    setBusy(true);
    setFailed(false);
    // Asked from the person's own opt-in: some browsers prompt for it.
    if (steps.at(-1)) void requestPersistentStorage();
    try {
      for (const enabled of steps)
        await configureOfflineReading(namespace, binding, enabled, () =>
          scope.isCurrent(),
        );
      await saved.refetch();
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };
  const copies = saved.data?.copies.length ?? 0;
  return (
    <PageRow
      {...settingsRow('offline-reading')}
      className="page-row--control-inline"
      description={
        <>
          Anyone using {currentDeviceNoun().noun} can read the copies, pasted
          passwords too
        </>
      }
      control={
        <>
          {(copies > 0 || saved.isError) && (
            <Button
              variant="ghost"
              tone="link"
              disabled={!ready}
              onClick={() =>
                void (saved.isError ? change(false) : change(false, true))
              }
            >
              {copies > 1 ? `Clear ${copies} copies` : 'Clear the copy'}
            </Button>
          )}
          <Toggle
            label="Read chats without a connection"
            checked={saved.data?.enabled ?? false}
            disabled={!ready || saved.isPending || saved.isError}
            onChange={(enabled) => void change(enabled)}
          />
        </>
      }
    >
      {(saved.isError || failed) && (
        <ErrorState
          variant="compact"
          title={
            saved.isError
              ? 'This device can’t keep copies'
              : 'That didn’t work, nothing was changed'
          }
          onRetry={saved.isError ? () => void refetch() : undefined}
          retrying={saved.isFetching}
        />
      )}
    </PageRow>
  );
}
