import type { DesktopUpdateState } from '@kontourai/station-contracts/desktop-update';
import { Field, Select, type SemanticTone } from '@kontourai/ui/react';
import { useEffect, useId, useState } from 'react';
import {
  type ManagedUpdateAction,
  type ManagedUpdateView,
  observeManagedUpdates,
  readManagedUpdate,
  requestManagedUpdate,
} from '../../platform/native/managedUpdate';
import { ManagedRestartReview } from '../../views/settings/ServerUpdateStageApply';
import { ActionRow } from '../ActionRow';
import { Button } from '../Button';
import { StatusSummary } from '../StatusSummary';
import { ErrorState, SkeletonBlock } from '../state';
import { Toggle } from '../Toggle';
import { UpdateAll } from './UpdateAll';

const badges: Record<
  ManagedUpdateView['state'],
  { label: string; tone: SemanticTone }
> = {
  idle: { label: 'Not checked', tone: 'neutral' },
  checking: { label: 'Checking', tone: 'active' },
  downloading: { label: 'Downloading', tone: 'active' },
  ready: { label: 'Ready to restart', tone: 'active' },
  retry: { label: 'Restart paused', tone: 'caution' },
  waiting: { label: 'Waiting for idle', tone: 'active' },
  'review-requested': { label: 'Checking turns', tone: 'active' },
  reviewing: { label: 'Review restart', tone: 'caution' },
  restarting: { label: 'Restarting', tone: 'active' },
  current: { label: 'Up to date', tone: 'positive' },
  'app-first': { label: 'App update needed', tone: 'caution' },
  incompatible: { label: 'Incompatible', tone: 'caution' },
  'rolled-back': { label: 'Rolled back', tone: 'caution' },
  updated: { label: 'Updated', tone: 'positive' },
  failed: { label: 'Check failed', tone: 'negative' },
};

function hint(view: ManagedUpdateView, choice: 'idle' | 'ask') {
  if (!view.supported)
    return 'This server can’t confirm a safe restart. Update it manually.';
  if (view.continuing)
    return 'App updated. Station is verifying the server update before restarting when idle.';
  switch (view.state) {
    case 'app-first':
      return 'Update the Station app first. Then check for server updates again.';
    case 'incompatible':
      return 'This server needs a different desktop launcher.';
    case 'rolled-back':
      return 'Station restored your previous server and data. It won’t retry this release automatically.';
    case 'retry':
      return 'The last restart didn’t finish. Choose when to try again.';
    case 'waiting':
      if (!view.turns) return 'Waiting for Station to finish its work.';
      return view.turns === 1
        ? 'Waiting for 1 running turn to finish.'
        : `Waiting for ${view.turns} running turns to finish.`;
    case 'restarting':
      return 'Station will reconnect after the server restarts.';
  }
  if (view.policy === 'disabled')
    return choice === 'ask'
      ? 'Turn on to download signed server updates. Station waits for you to restart.'
      : 'Turn on to download signed server updates and restart when turns finish.';
  return view.policy === 'ask'
    ? 'Station downloads updates and waits for you to restart.'
    : 'Station downloads updates and restarts after running turns finish.';
}

function useManagedUpdate() {
  const [view, setView] = useState<ManagedUpdateView | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, retry] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: Retry reopens the subscription and reads a fresh snapshot.
  useEffect(() => {
    let disposed = false;
    let stop: (() => void) | undefined;
    let sequence = -1;
    const accept = (next: ManagedUpdateView) => {
      if (disposed || next.sequence <= sequence) return;
      sequence = next.sequence;
      setView(next);
      setFailed(false);
    };
    setFailed(false);
    setView(null);
    void (async () => {
      const unsubscribe = await observeManagedUpdates(accept);
      if (disposed) return unsubscribe();
      stop = unsubscribe;
      const snapshot = await readManagedUpdate();
      if (snapshot) accept(snapshot);
      else if (!disposed && sequence < 0) setFailed(true);
    })().catch(() => {
      if (!disposed && sequence < 0) setFailed(true);
    });
    return () => {
      disposed = true;
      stop?.();
    };
  }, [attempt]);
  return { view, failed, retry: () => retry((value) => value + 1) };
}

export function ManagedHostUpdate({
  apiBase,
  updateAllApp,
  headingId,
  isCurrent,
}: {
  apiBase: string;
  updateAllApp?: DesktopUpdateState | null;
  headingId?: string;
  isCurrent: () => boolean;
}) {
  const { view, failed, retry } = useManagedUpdate();
  const switchId = useId();
  const policyId = useId();
  // While off, the choice is local: turning on sends it as the first policy.
  const [choice, setChoice] = useState<'idle' | 'ask'>('idle');
  const [pending, setPending] = useState(false);
  const [requested, setRequested] = useState<number | null>(null);
  // Only the surface that requested this review opens the dialog. A later
  // review in another settings surface must not reopen a dismissed one.
  useEffect(() => {
    if (
      view &&
      requested !== null &&
      view.sequence > requested &&
      view.state !== 'review-requested' &&
      view.state !== 'reviewing'
    )
      setRequested(null);
  }, [view, requested]);
  const [rejected, setRejected] = useState(false);
  if (failed || rejected) {
    return (
      <ErrorState
        variant="compact"
        title="Station couldn’t read the latest server update status."
        action={
          <Button
            className="tap-target"
            onClick={() => {
              setRejected(false);
              retry();
            }}
          >
            Retry
          </Button>
        }
      />
    );
  }
  if (!view)
    return <SkeletonBlock count={1} label="Reading server update state" />;
  const request = async (action: ManagedUpdateAction) => {
    if (!isCurrent() || pending) return;
    if (action === 'review') setRequested(view.sequence);
    if (action === 'cancel') setRequested(null);
    setPending(true);
    try {
      if (!(await requestManagedUpdate(action, view.sequence)))
        setRejected(true);
    } catch {
      setRejected(true);
    } finally {
      setPending(false);
    }
  };
  const disabled = view.policy === 'disabled';
  const ready = view.state === 'ready' || view.state === 'retry';
  const waiting = view.state === 'waiting';
  const reviewing =
    view.state === 'review-requested' || view.state === 'reviewing';
  const busy =
    reviewing || ['checking', 'downloading', 'restarting'].includes(view.state);
  const locked = pending || reviewing || view.state === 'restarting';
  const canReview =
    view.canReview === true && (ready || waiting) && !!view.version;
  const combinedApp =
    view.canUpdateAll &&
    view.supported &&
    !disabled &&
    view.version &&
    (view.state === 'app-first' || view.state === 'ready') &&
    updateAllApp &&
    ['available', 'downloading', 'ready', 'installing'].includes(
      updateAllApp.phase.status,
    )
      ? updateAllApp
      : null;
  const action = view.supported && !disabled && !busy && (
    <Button
      className="tap-target"
      disabled={pending}
      onClick={() => void request(waiting ? 'ask' : ready ? 'apply' : 'check')}
    >
      {waiting
        ? view.policy === 'ask'
          ? 'Cancel restart'
          : 'Ask me instead'
        : ready
          ? 'Restart when idle'
          : 'Check now'}
    </Button>
  );
  return (
    <>
      <StatusSummary
        compact
        title="Station server"
        headingId={headingId}
        current={view.current}
        target={view.state === 'rolled-back' ? null : view.version}
        badge={disabled && view.state === 'idle' ? null : badges[view.state]}
        action={canReview ? null : action}
      />
      {canReview && action && (
        <ActionRow
          overflowLabel="More restart choices"
          primary={action}
          secondary={
            <Button
              className="tap-target"
              disabled={pending}
              onClick={() => void request('review')}
            >
              Restart Station now
            </Button>
          }
        />
      )}
      {requested !== null &&
        view.state === 'reviewing' &&
        view.version &&
        view.turns !== null && (
          <ManagedRestartReview
            key={view.sequence}
            apiBase={apiBase}
            isCurrent={isCurrent}
            expected={view.turns}
            version={view.version}
            pending={pending}
            onLater={() => void request('cancel')}
            onRestartNow={() => void request('confirm')}
          />
        )}
      <Field
        htmlFor={switchId}
        label="Local server updates (preview)"
        hint={
          combinedApp && view.state === 'app-first'
            ? 'This server needs a newer Station app.'
            : hint(view, choice)
        }
      >
        <Toggle
          id={switchId}
          checked={!disabled}
          disabled={locked || (!view.supported && disabled)}
          onChange={(on) =>
            void request(!on ? 'disable' : choice === 'ask' ? 'ask' : 'enable')
          }
        />
      </Field>
      {/* Restart when idle is preselected; Ask me can be the first choice. */}
      <Field htmlFor={policyId} label="When an update is ready">
        <Select
          id={policyId}
          value={disabled ? choice : view.policy}
          disabled={locked || !view.supported}
          onChange={(event) => {
            const next = event.target.value === 'ask' ? 'ask' : 'idle';
            if (disabled) setChoice(next);
            else void request(next === 'ask' ? 'ask' : 'enable');
          }}
        >
          <option value="idle">Restart when idle</option>
          <option value="ask">Ask me</option>
        </Select>
      </Field>
      {combinedApp && (
        <UpdateAll
          key={view.sequence}
          app={combinedApp}
          server={view}
          isCurrent={isCurrent}
        />
      )}
      {view.error && <ErrorState variant="compact" title={view.error} />}
    </>
  );
}
