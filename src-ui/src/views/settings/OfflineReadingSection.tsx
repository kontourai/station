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
  readOfflineReading,
  subscribeOfflineReading,
} from '../../lib/offlineReading';
import { offlineReadingBinding } from '../../lib/offlineReadingShelf';
import { requestPersistentStorage } from '../../lib/persistentStorage';
import { settingsRow } from './settings-catalog';
import './privacy/PrivacyPage.css';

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
  const [cleared, setCleared] = useState(false);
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
  const copies = saved.data?.copies.length ?? 0;
  /** Turning it off clears the copies; clearing alone leaves it on. */
  const change = async (...steps: boolean[]) => {
    if (!scope || !binding) return;
    setBusy(true);
    setFailed(false);
    // Before the copies go, so that their place is never empty in between.
    if (copies > 0) setCleared(true);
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
        <Toggle
          label="Read chats without a connection"
          checked={saved.data?.enabled ?? false}
          disabled={!ready || saved.isPending || saved.isError}
          onChange={(enabled) => void change(enabled)}
        />
      }
    >
      {/* What happened takes the button's place, so the switch stays put. */}
      {(copies > 0 || saved.isError || cleared) && (
        <div className="offline-copies" aria-live="polite">
          {copies > 0 || saved.isError ? (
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
          ) : (
            'Copies cleared'
          )}
        </div>
      )}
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
