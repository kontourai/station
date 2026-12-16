import type {
  ServerUpdateRunningTurns,
  ServerUpdateState,
} from '@kontourai/station-contracts/system-status';
import {
  requestServerUpdateRunningTurns,
  useServerUpdateActionMutation,
  useServerUpdateRunningTurnsQuery,
} from '@kontourai/station-sdk';
import { compareStationReleaseVersions } from '@kontourai/station-shared/release-version-order';
import { type ReactNode, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { ActionRow } from '../../components/ActionRow';
import { Button } from '../../components/Button';
import { Dialog } from '../../components/Dialog';
import { SkeletonBlock } from '../../components/state';
import { describeStationFailure } from '../../utils/stationFailure';
import { autoDownloadLabel } from './coreUpdatePresentation';

export function ServerUpdateStageApply({
  active = true,
  apiBase,
  state,
  latestVersion,
  canDownload,
  onRequested,
  secondaryAction,
}: {
  /** Rendered after this card's own actions, in the same row. */
  secondaryAction?: ReactNode;
  active?: boolean;
  apiBase: string;
  state: ServerUpdateState;
  /** The newer version the current check offers, if any. */
  latestVersion: string | null;
  /** Whether the check allows a download now (CoreUpdateCheck's gate). */
  canDownload: boolean;
  /** A restart the server accepted, so the caller can follow it. */
  onRequested: (requestId: string) => void;
}) {
  const [confirmingVersion, setConfirmingVersion] = useState<string | null>(
    null,
  );
  useEffect(() => {
    if (!active) setConfirmingVersion(null);
  }, [active]);
  const action = useServerUpdateActionMutation(apiBase);
  const progress = state.progress;
  const staged = progress.state === 'staged' ? progress : null;
  // A release newer than the staged one is offered again (review F7).
  const newerThanStaged =
    !!latestVersion &&
    (!staged ||
      compareStationReleaseVersions(latestVersion, staged.version) === 1);
  const idle = state.applyWhenIdle;
  const run = (
    request: Parameters<typeof action.mutate>[0],
    after?: () => void,
  ) =>
    action.mutate(request, {
      onSuccess: ({ requestId }) => {
        // A restart is followed through the disconnect by the caller; a
        // download's progress arrives as pushed state.
        if (requestId && request.action === 'apply') onRequested(requestId);
        after?.();
      },
    });

  const canOfferDownload =
    newerThanStaged &&
    canDownload &&
    !!latestVersion &&
    !idle &&
    progress.state !== 'queued' &&
    progress.state !== 'staging';

  return (
    <div className="settings__update-stage-apply">
      <div className="settings__update-row">
        {staged && !idle && (
          <Button
            variant="primary"
            onClick={() => setConfirmingVersion(staged.version)}
            disabled={action.isPending}
          >
            Restart server
          </Button>
        )}
        {staged && idle && (
          <Button
            onClick={() => run({ action: 'cancel-apply-when-idle' })}
            disabled={action.isPending}
          >
            Cancel update when idle
          </Button>
        )}
        {canOfferDownload && (
          // One primary action at a time: once a release is downloaded,
          // restarting into it leads, and a newer one is the secondary
          // choice, named by version because the header shows the staged one.
          <Button
            variant={staged ? 'secondary' : 'primary'}
            onClick={() => run({ action: 'stage' })}
            disabled={action.isPending}
          >
            {action.isPending
              ? 'Requesting…'
              : staged
                ? `Download ${latestVersion}`
                : 'Download server update'}
          </Button>
        )}
        {secondaryAction}
      </div>
      {staged && idle && (
        <div className="settings__update-msg" role="status">
          Restarts into {idle.version} once no agent turn is running.
        </div>
      )}
      {!staged && state.autoDownloadAt && (
        <span className="settings__field-hint">
          {autoDownloadLabel(state.autoDownloadAt)}
        </span>
      )}
      {action.error && (
        <div className="settings__update-msg settings__update-msg--error">
          {describeStationFailure(action.error as Error).body}
        </div>
      )}
      {active && staged && confirmingVersion === staged.version && (
        <ServerUpdateRestartConfirmation
          apiBase={apiBase}
          version={staged.version}
          pending={action.isPending}
          onLater={() => setConfirmingVersion(null)}
          onWhenIdle={() =>
            run({ action: 'apply-when-idle', version: staged.version }, () =>
              setConfirmingVersion(null),
            )
          }
          onRestartNow={() =>
            run({ action: 'apply', version: staged.version }, () =>
              setConfirmingVersion(null),
            )
          }
        />
      )}
    </div>
  );
}

/**
 * Names the agent turns the restart interrupts, as far as this client may
 * read them. Nothing here says a turn resumes: nothing computes that yet.
 */
interface RestartProps {
  version: string;
  pending: boolean;
  onLater: () => void;
  onWhenIdle?: () => void;
  onRestartNow: () => void;
}

export function ServerUpdateRestartConfirmation({
  apiBase,
  mode = 'staged',
  ...props
}: RestartProps & {
  apiBase: string;
  mode?: 'staged' | 'checkout' | 'service-update';
}) {
  const turns = useServerUpdateRunningTurnsQuery(apiBase, { enabled: true });
  const snapshot =
    turns.isPending || turns.isFetching
      ? undefined
      : turns.isSuccess
        ? turns.data
        : null;
  return <RestartDialog {...props} mode={mode} snapshot={snapshot} />;
}

// An idle check or a query shared with another dialog may predate the
// reservation. Read once per review, with the current connection's authority.
export function ManagedRestartReview({
  apiBase,
  expected,
  isCurrent,
  ...props
}: RestartProps & {
  apiBase: string;
  expected: number;
  isCurrent: () => boolean;
}) {
  const [snapshot, setSnapshot] = useState<ServerUpdateRunningTurns | null>();
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    if (isCurrent()) {
      void requestServerUpdateRunningTurns(apiBase, signal).then(
        (result) => {
          if (signal.aborted || !isCurrent()) return;
          const total = result.turns.length + result.hiddenCount;
          setSnapshot(total === expected ? result : null);
        },
        () => {
          if (!signal.aborted) setSnapshot(null);
        },
      );
    }
    return () => controller.abort();
  }, [apiBase, expected, isCurrent]);
  if (!isCurrent()) return null;
  return <RestartDialog {...props} mode="managed" snapshot={snapshot} />;
}

function RestartDialog({
  version,
  pending,
  onLater,
  onWhenIdle,
  onRestartNow,
  mode,
  snapshot,
}: RestartProps & {
  mode: 'managed' | 'staged' | 'checkout' | 'service-update';
  snapshot: ServerUpdateRunningTurns | undefined | null;
}) {
  const managed = mode === 'managed';
  const awaitingTurns = snapshot === undefined;
  const listed = snapshot?.turns ?? [];
  const hidden = snapshot?.hiddenCount ?? 0;
  const total = listed.length + hidden;
  return createPortal(
    <Dialog
      title={
        managed
          ? 'Review the server restart'
          : mode === 'staged'
            ? `Restart the server into ${version}?`
            : 'Update and restart the server?'
      }
      // "Later" is the dialog's own dismissal (its close control and
      // Escape): a row holds at most two labelled actions (#3045).
      closeLabel="Later"
      onClose={onLater}
      role="alertdialog"
      size="sm"
      historyMode="none"
      footer={
        <ActionRow
          overflowLabel="More restart choices"
          secondary={
            onWhenIdle ? (
              <Button
                variant="secondary"
                onClick={onWhenIdle}
                disabled={pending || awaitingTurns}
              >
                When idle
              </Button>
            ) : undefined
          }
          primary={
            <Button
              variant="primary"
              className={managed ? 'tap-target' : undefined}
              onClick={onRestartNow}
              pending={pending}
              disabled={awaitingTurns || (managed && !snapshot)}
            >
              {managed
                ? 'Continue'
                : mode === 'staged'
                  ? 'Restart now'
                  : 'Update and restart'}
            </Button>
          }
        />
      }
    >
      <p className="station-dialog__message">
        {managed ? (
          `Station will restart the local server to install ${version}. New turns are paused for up to 30 seconds. Close to keep working.`
        ) : (
          <>
            {mode === 'checkout'
              ? 'The connected server updates its source checkout and restarts. This disconnects every client using it.'
              : `The server stops, tries ${version}, and returns to the current version if it does not start.`}{' '}
            To decide later, close this dialog: nothing restarts until you
            choose.
          </>
        )}
      </p>
      {awaitingTurns && (
        <SkeletonBlock count={1} label="Checking for running agent turns" />
      )}
      {snapshot === null && (
        <p className="station-dialog__message" role="alert">
          {managed
            ? 'Station couldn’t verify the list of running turns. Close and try again.'
            : 'Could not list the running agent turns. A restart interrupts any that are running.'}
        </p>
      )}
      {snapshot && total === 0 && (
        <p className="station-dialog__message">Nothing is running right now.</p>
      )}
      {snapshot && total > 0 && (
        <>
          <p className="station-dialog__message">
            {total === 1
              ? 'This agent turn will be interrupted:'
              : `These ${total} agent turns will be interrupted:`}
          </p>
          <ul className="station-dialog__message settings__update-running-turns">
            {listed.map((turn) => (
              <li key={turn.sessionId}>
                {turn.title ?? 'Untitled conversation'} ({turn.engine})
              </li>
            ))}
            {hidden > 0 && (
              <li>
                {hidden === 1
                  ? '1 turn you cannot see'
                  : `${hidden} turns you cannot see`}
              </li>
            )}
          </ul>
        </>
      )}
    </Dialog>,
    document.body,
  );
}
