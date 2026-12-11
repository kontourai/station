import {
  type ActionOperation,
  useActionOperationsQuery,
  useCancelActionOperationMutation,
} from '@kontourai/station-sdk/action-operations';
import { useEffect, useState } from 'react';
import { useNavigation } from '../../contexts/NavigationContext';
import { useShowSurface } from '../../contexts/useShowSurface';
import { relativeTimeAgo } from '../../utils/relativeTime';
import { describeStationFailure } from '../../utils/stationFailure';
import { WORK_STATUS_WORDS } from '../../utils/work-status-words';
import { ActionRow } from '../ActionRow';
import { Button } from '../Button';
import { SkeletonList } from '../state';
import './ActionOperationsSection.css';

interface ActionOperationGroups {
  readonly inProgress: readonly ActionOperation[];
  readonly needsAttention: readonly ActionOperation[];
  readonly recent: readonly ActionOperation[];
}

/** Activity grouping is a pure projection of canonical lifecycle state. */
function groupActionOperations(
  operations: readonly ActionOperation[],
): ActionOperationGroups {
  return {
    inProgress: operations.filter(
      (operation) =>
        (operation.status === 'accepted' || operation.status === 'running') &&
        !(
          operation.progress.kind === 'phase' &&
          operation.progress.code === 'reconciliation-required'
        ),
    ),
    needsAttention: operations.filter(
      (operation) =>
        operation.status === 'failed' ||
        ((operation.status === 'accepted' || operation.status === 'running') &&
          operation.progress.kind === 'phase' &&
          operation.progress.code === 'reconciliation-required'),
    ),
    recent: operations.filter(
      (operation) =>
        operation.status === 'succeeded' || operation.status === 'cancelled',
    ),
  };
}

function progressLabel(operation: ActionOperation): string | undefined {
  if (operation.status !== 'accepted' && operation.status !== 'running')
    return undefined;
  if (operation.progress.kind === 'phase') {
    return {
      preparing: 'Preparing',
      probe: 'Probing video',
      transcribe: 'Transcribing',
      frames: 'Extracting frames',
      write: 'Saving Walkthrough',
      'creating-continuation': 'Creating continuation',
      'cancellation-requested': 'Cancellation requested',
      'reconciliation-required': 'Status unconfirmed',
    }[operation.progress.code];
  }
  if (operation.progress.kind === 'determinate') {
    return `${operation.progress.completed}/${operation.progress.total} ${operation.progress.unit}`;
  }
  return operation.status === 'accepted' ? 'Queued' : WORK_STATUS_WORDS.working;
}
function reentryLabel(operation: ActionOperation): string {
  if (operation.reentry.kind === 'conversation') return 'Open conversation';
  if (operation.reentry.kind === 'session') return 'Open session';
  if (operation.reentry.kind === 'walkthrough') return 'Open Project';
  return 'View routing details';
}

function useBrowserOnline(): boolean {
  const [online, setOnline] = useState(
    () => typeof navigator === 'undefined' || navigator.onLine,
  );
  useEffect(() => {
    const update = () => setOnline(navigator.onLine);
    window.addEventListener('online', update);
    window.addEventListener('offline', update);
    return () => {
      window.removeEventListener('online', update);
      window.removeEventListener('offline', update);
    };
  }, []);
  return online;
}
function statusLabel(operation: ActionOperation): string {
  return operation.status === 'cancelled'
    ? 'Cancelled'
    : operation.status[0]!.toUpperCase() + operation.status.slice(1);
}

function Group({
  title,
  items,
  onOpen,
  onCancel,
  cancelling,
}: {
  title: string;
  items: readonly ActionOperation[];
  onOpen: (operation: ActionOperation) => void;
  onCancel: (operation: ActionOperation) => void;
  cancelling: boolean;
}) {
  if (items.length === 0) return null;
  return (
    <section className="action-operations__group" aria-label={title}>
      <h3>{title}</h3>
      <ul className="action-operations__rows">
        {items.map((operation) => {
          const cancellable =
            operation.cancellation === 'supported' &&
            (operation.status === 'accepted' || operation.status === 'running');
          const progress = progressLabel(operation);
          return (
            <li className="action-operations__row" key={operation.id}>
              <div className="action-operations__body">
                <strong>{operation.title}</strong>
                <span>
                  {statusLabel(operation)}
                  {progress ? ` · ${progress}` : ''} ·{' '}
                  {relativeTimeAgo(Date.parse(operation.updatedAt), Date.now())}
                </span>
                {operation.errorSummary && (
                  <span role="alert">{operation.errorSummary}</span>
                )}
              </div>
              <ActionRow
                className="action-operations__actions"
                overflowLabel={`More actions for ${operation.title}`}
                primaryFirst
                primary={
                  <Button size="sm" onClick={() => onOpen(operation)}>
                    {reentryLabel(operation)}
                  </Button>
                }
                secondary={
                  cancellable ? (
                    <Button
                      size="sm"
                      disabled={cancelling}
                      onClick={() => onCancel(operation)}
                    >
                      Cancel
                    </Button>
                  ) : undefined
                }
              />
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** The Activity pane’s operation projection, not a second inbox. */
export function ActionOperationsSection() {
  const { data, isLoading, isFetching, error } = useActionOperationsQuery();
  const cancel = useCancelActionOperationMutation();
  const { navigate, setProject } = useNavigation();
  const showSurface = useShowSurface();
  const online = useBrowserOnline();
  if (!online && !data) {
    return (
      <p className="action-operations__state" role="status">
        Offline — operation status is unavailable.
      </p>
    );
  }
  // Audit F5 / SHELL-13: a bare "Connecting…" sentence read as debug output
  // in the Activity list pane — the canonical loading vocabulary is
  // SkeletonList/SkeletonBlock (src-ui/src/components/state), never a new
  // one-off string. Row-shaped, to mirror the operation rows this pane shows
  // once the read resolves. Scoped to the genuine initial load only
  // (`isLoading` — no data has ever been read, no error has been recorded)
  // see the below for why the error branch does NOT get
  // the same treatment.
  if (isLoading) {
    return <SkeletonList count={2} label="Connecting to operation status" />;
  }
  // archive#4474: this used to branch again on `isFetching` and
  // show a SECOND SkeletonList ("Reconnecting…") while an error persists
  // with no cached data. `useActionOperationsQuery` retries on a 5s
  // `refetchInterval`, so `isFetching` flips true/false indefinitely while
  // the error never clears — that made the pane alternate between a ~114px
  // skeleton and a ~13px line forever, displacing every row below it twice
  // a cycle (measured with a real Chromium page at 390px). An automatic
  // background retry is not news (the same "auto-retry doesn't banner"
  // stance ConnectionBannerSource already takes for transient reachability,
  // archive#3297) — so both arms of "error, no data" now render the SAME
  // static line regardless of `isFetching`, which is what makes the
  // in-flight state invisible to this pane's own layout instead of merely
  // quieter.
  if (error && !data) {
    return (
      <p className="action-operations__state" role="alert">
        Operation status unavailable.
      </p>
    );
  }
  if (!data || data.items.length === 0) return null;
  const groups = groupActionOperations(data.items);
  const counts = [
    groups.needsAttention.length > 0
      ? `${groups.needsAttention.length} ${groups.needsAttention.length === 1 ? 'needs' : 'need'} attention`
      : undefined,
    groups.inProgress.length > 0
      ? `${groups.inProgress.length} in progress`
      : undefined,
    groups.recent.length > 0 ? `${groups.recent.length} recent` : undefined,
  ]
    .filter(Boolean)
    .join(' · ');
  const open = (operation: ActionOperation) => {
    if (operation.reentry.kind === 'conversation') {
      navigate(
        `/agents/${encodeURIComponent(operation.reentry.agentId)}/conversations/${encodeURIComponent(operation.reentry.conversationId)}`,
      );
      return;
    }
    if (operation.reentry.kind === 'session') {
      showSurface('chat', { session: operation.reentry.sessionId });
      return;
    }
    if (operation.reentry.kind === 'walkthrough') {
      setProject(operation.reentry.projectSlug);
      return;
    }
    navigate('/monitoring', {
      receipt: operation.reentry.routingReceiptId,
    });
  };
  const connectionStatus = !online
    ? 'Offline — showing last known status.'
    : error && isFetching
      ? 'Reconnecting…'
      : error
        ? 'Operation status unavailable.'
        : isFetching
          ? 'Refreshing…'
          : undefined;
  return (
    <details
      className="action-operations"
      aria-label="Platform actions"
      open={groups.needsAttention.length > 0}
    >
      <summary className="action-operations__summary">
        Platform actions <span>{counts}</span>
      </summary>
      <div className="action-operations__content">
        <p className="action-operations__state">
          All platform actions. Session filters do not apply.
        </p>
        {connectionStatus && (
          <span role={error && !isFetching ? 'alert' : 'status'}>
            {connectionStatus}
          </span>
        )}
        {cancel.error && (
          <p className="action-operations__state" role="alert">
            {describeStationFailure(cancel.error).body}
          </p>
        )}
        <Group
          title="In progress"
          items={groups.inProgress}
          onOpen={open}
          onCancel={(operation) => cancel.mutate(operation.id)}
          cancelling={cancel.isPending}
        />
        <Group
          title={WORK_STATUS_WORDS.needsYou}
          items={groups.needsAttention}
          onOpen={open}
          onCancel={(operation) => cancel.mutate(operation.id)}
          cancelling={cancel.isPending}
        />
        {groups.recent.length > 0 && (
          <details>
            <summary className="action-operations__summary">
              Recent history ({groups.recent.length})
            </summary>
            <Group
              title="Recent"
              items={groups.recent}
              onOpen={open}
              onCancel={(operation) => cancel.mutate(operation.id)}
              cancelling={cancel.isPending}
            />
          </details>
        )}
      </div>
    </details>
  );
}
