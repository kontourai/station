import { DatabaseSync } from 'node:sqlite';
import { afterEach, expect, test, vi } from 'vitest';
import { DELEGATION_RESULT_DELIVERY_SCHEMA } from '../delegation-result-delivery.js';
import {
  createPeerDelegationAttemptStore,
  type PeerAttemptObservation,
  PeerDelegationRecovery,
  type PeerDispatchAttempt,
} from '../peer-delegation-recovery.js';

const TICK = 15_000;
const WEEK = 7 * 24 * 60 * 60 * 1_000;
const accepted = {
  kind: 'accepted',
  taskId: 'remote-child',
  turnId: 'initial',
} as const;

function setup(
  lookup: (
    attempt: PeerDispatchAttempt,
  ) => Promise<PeerAttemptObservation | undefined>,
) {
  vi.useFakeTimers({ now: Date.UTC(2026, 11, 1) });
  const db = new DatabaseSync(':memory:');
  db.exec(DELEGATION_RESULT_DELIVERY_SCHEMA);
  const store = createPeerDelegationAttemptStore(db);
  const ports = {
    parentIsCurrent: vi.fn(() => true),
    lookup: vi.fn(lookup),
    arm: vi.fn(() => 'armed' as const),
    warn: vi.fn(),
  };
  const recovery = new PeerDelegationRecovery(store, ports);
  let sequence = 0;
  function submit(environmentId: string) {
    vi.setSystemTime(Date.now() + 1);
    return store.reserve(
      {
        actor: { userId: 'owner', attribution: 'verified-bound' },
        parentConversationId: 'parent',
        clientTurnId: String(++sequence),
      },
      { environmentId, grantBinding: 'bound', intentDigest: 'digest' },
    ).attempt;
  }
  const calls = () => ports.lookup.mock.calls.map(([attempt]) => attempt);
  return { db, ports, recovery, submit, calls };
}

afterEach(() => vi.useRealTimers());

test('a stalled runner cannot occupy the other recovery slots or block their next tick', async () => {
  let release!: (reply: PeerAttemptObservation) => void;
  const slow = new Promise<PeerAttemptObservation>((resolve) => {
    release = resolve;
  });
  const { db, ports, recovery, submit, calls } = setup(async (attempt) =>
    attempt.environmentId === 'offline' ? slow : { kind: 'refused' },
  );
  try {
    const first = submit('offline');
    submit('offline');
    submit('offline');
    submit('offline');
    const others = ['b', 'c', 'd', 'e', 'f', 'g', 'h'].map(submit);
    recovery.start();
    expect(calls()).toEqual([first, ...others.slice(0, 3)]);
    await vi.advanceTimersByTimeAsync(TICK);
    expect(calls()).toEqual([first, ...others.slice(0, 6)]);
    await vi.advanceTimersByTimeAsync(TICK);
    expect(calls()).toEqual([first, ...others]);
    expect(
      recovery.store.list('owner', 'parent').attempts.slice(0, 7),
    ).toMatchObject(
      [...others].reverse().map(({ attemptId }) => ({
        attemptId,
        evidence: { state: 'refused' },
      })),
    );
    recovery.stop();
    release(accepted);
    await recovery.idle();
    expect(ports.arm).not.toHaveBeenCalled();
    expect(ports.warn).not.toHaveBeenCalled();
  } finally {
    recovery.stop();
    release(accepted);
    await recovery.idle();
    db.close();
  }
});

test('the least recently checked runner gets the next turn even behind fresh work on four other runners', async () => {
  const { db, recovery, submit, calls, ports } = setup(async (attempt) =>
    attempt.environmentId === 'retry' ? undefined : { kind: 'refused' },
  );
  try {
    const retry = submit('retry');
    const backlog = ['b', 'c', 'd', 'e'].flatMap((runner) => [
      submit(runner),
      submit(runner),
      submit(runner),
    ]);
    recovery.start();
    await recovery.idle();
    expect(calls()).toEqual([retry, backlog[0], backlog[3], backlog[6]]);
    await vi.advanceTimersByTimeAsync(TICK);
    expect(calls()[4]).toEqual(backlog[9]);
    await vi.advanceTimersByTimeAsync(TICK);
    expect(calls()[8]).toEqual(retry);
    expect(ports.warn).not.toHaveBeenCalled();
  } finally {
    recovery.stop();
    await recovery.idle();
    db.close();
  }
});

test('a lone runner drains up to four checks in order and skips a pending check settled by a direct reply', async () => {
  let release!: () => void;
  const waiting = new Promise<void>((resolve) => {
    release = resolve;
  });
  const { db, recovery, submit, calls, ports } = setup(async () => {
    await waiting;
    return { kind: 'refused' };
  });
  try {
    const jobs = Array.from({ length: 5 }, () => submit('runner'));
    recovery.start();
    expect(calls()).toEqual([jobs[0]]);
    recovery.confirm(jobs[1], 'remote-child', 'initial');
    release();
    await recovery.idle();
    expect(calls()).toEqual([jobs[0], jobs[2], jobs[3]]);
    expect(ports.arm).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        remoteEnvironmentId: 'runner',
        remoteAttempt: {
          attemptId: jobs[1].attemptId,
          grantBinding: 'bound',
          turnId: 'initial',
        },
      }),
    );
    await vi.advanceTimersByTimeAsync(TICK);
    expect(calls().at(-1)).toEqual(jobs[4]);
    expect(ports.warn).not.toHaveBeenCalled();
  } finally {
    recovery.stop();
    release();
    await recovery.idle();
    db.close();
  }
});

test('queued lookups expire and a late reply cannot arm a result for a lost parent', async () => {
  let release!: (reply: PeerAttemptObservation) => void;
  const slow = new Promise<PeerAttemptObservation>((resolve) => {
    release = resolve;
  });
  const { db, recovery, submit, calls, ports } = setup(() => slow);
  try {
    const first = submit('runner');
    submit('runner');
    recovery.start();
    vi.setSystemTime(Date.now() + WEEK + 1);
    ports.parentIsCurrent.mockReturnValueOnce(false);
    release(accepted);
    await recovery.idle();
    expect(calls()).toEqual([first]);
    expect(ports.arm).not.toHaveBeenCalled();
    expect(ports.warn).not.toHaveBeenCalled();
  } finally {
    recovery.stop();
    release(accepted);
    await recovery.idle();
    db.close();
  }
});
