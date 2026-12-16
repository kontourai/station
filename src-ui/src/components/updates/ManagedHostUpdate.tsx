import { Field, Select, type SemanticTone } from '@kontourai/ui/react';
import { useEffect, useId, useState } from 'react';
import {
  type ManagedUpdateAction,
  type ManagedUpdateView,
  observeManagedUpdates,
  readManagedUpdate,
  requestManagedUpdate,
} from '../../platform/native/managedUpdate';
import { Button } from '../Button';
import { StatusSummary } from '../StatusSummary';
import { ErrorState, SkeletonBlock } from '../state';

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
  restarting: { label: 'Restarting', tone: 'active' },
  current: { label: 'Up to date', tone: 'positive' },
  'app-first': { label: 'App update needed', tone: 'caution' },
  incompatible: { label: 'Incompatible', tone: 'caution' },
  'rolled-back': { label: 'Rolled back', tone: 'caution' },
  updated: { label: 'Updated', tone: 'positive' },
  failed: { label: 'Check failed', tone: 'negative' },
};

function hint(view: ManagedUpdateView) {
  if (!view.supported)
    return 'This server can’t confirm a safe restart. Update it manually.';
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
    return 'Download signed server updates while the app is open. You choose when to restart.';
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
  headingId,
  isCurrent,
}: {
  headingId?: string;
  isCurrent: () => boolean;
}) {
  const { view, failed, retry } = useManagedUpdate();
  const policyId = useId();
  const [pending, setPending] = useState(false);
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
  const busy = ['checking', 'downloading', 'restarting'].includes(view.state);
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
        action={action}
      />
      <Field
        htmlFor={policyId}
        label="Local server updates (preview)"
        hint={hint(view)}
      >
        <Select
          id={policyId}
          value={view.policy}
          disabled={
            pending ||
            view.state === 'restarting' ||
            (!view.supported && disabled)
          }
          onChange={(event) =>
            void request(
              event.target.value === 'idle'
                ? 'enable'
                : event.target.value === 'ask'
                  ? 'ask'
                  : 'disable',
            )
          }
        >
          <option value="disabled">Off</option>
          <option value="idle" disabled={!view.supported}>
            Restart when idle
          </option>
          <option value="ask" disabled={!view.supported}>
            Ask me
          </option>
        </Select>
      </Field>
      {view.error && <ErrorState variant="compact" title={view.error} />}
    </>
  );
}
