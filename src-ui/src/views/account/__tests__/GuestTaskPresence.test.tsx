// @vitest-environment jsdom
import type { ProjectSharedTaskSummary } from '@kontourai/station-contracts/project-shared-task';
import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { GuestTaskPresence } from '../GuestTaskPresence';
import {
  type GuestPresenceView,
  observeGuestPresence,
} from '../guest-task-presence';

const principalId = `human:deployment:${'1'.repeat(64)}`;
const shared = {
  version: 'station.shared-project-task/v1',
  shareId: '11111111-1111-4111-8111-111111111111',
  project: {
    stationId: 'station',
    localProjectId: 'project',
    localProjectSlug: 'demo',
    portableProjectId: 'portable',
  },
  task: {
    id: 'task',
    createdAt: '2026-12-12T00:00:00.000Z',
    status: 'ready',
    title: 'Demo',
  },
  sharedAt: '2026-12-12T01:00:00.000Z',
} satisfies ProjectSharedTaskSummary;
const leaseId = '44444444-4444-4444-8444-444444444444';
const other = {
  key: '55555555-5555-4555-8555-555555555555',
  label: 'Participant 726478903',
};
const generation = '22222222-2222-4222-8222-222222222222';
const roster = {
  version: 'station.shared-task-presence/v1',
  shareId: shared.shareId,
  generation,
  canPublish: true,
  selfLabel: 'Participant 5121212',
  people: [] as (typeof other)[],
};
const ok = (data: unknown) => Response.json({ success: true, data });
let observer: ReturnType<typeof observeGuestPresence>;
let latest: GuestPresenceView | undefined;
let account: string;
let reads: number;
let commands: { command: string; visitId: string; leaseId?: string }[];
let read: () => Response | Promise<Response>;
let change: (command: string) => Response | Promise<Response>;
function delayedResponse() {
  let resolve!: (response: Response) => void;
  const promise = new Promise<Response>((complete) => {
    resolve = complete;
  });
  return { promise, resolve };
}

function mount() {
  observer = observeGuestPresence(
    'https://station.example',
    principalId,
    shared,
    (view) => {
      latest = view;
    },
  );
}
const tick = (ms = 0) => vi.advanceTimersByTimeAsync(ms);
beforeEach(() => {
  latest = undefined;
  commands = [];
  account = principalId;
  reads = 0;
  read = () => ok(roster);
  change = (command) =>
    ok(command === 'hide' ? roster : { ...roster, leaseId });
  vi.useFakeTimers();
  vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
    if (input.endsWith('/api/account-auth/session'))
      return ok({
        principal: { id: account, kind: 'human', display: 'Guest' },
        issuer: 'station:test',
        expiresAt: '2099-01-01T00:00:00.000Z',
        contacts: [],
      });
    if (init?.method === 'POST') {
      const command = JSON.parse(String(init.body));
      commands.push(command);
      return change(command.command);
    }
    reads++;
    return read();
  });
});
afterEach(() => {
  observer?.close();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

test('never publishes on mount, only renews an approved visit and hides on pagehide without restoring consent', async () => {
  mount();
  await tick(30_000);
  expect(commands).toEqual([]);
  expect(latest?.visible).toBe(false);
  const show = latest!.show;
  show();
  show();
  await tick();
  expect(latest?.visible).toBe(true);
  await tick(10_000);
  expect(commands.map((command) => command.command)).toEqual(['show', 'renew']);
  window.dispatchEvent(new Event('pagehide'));
  expect(latest).toBeUndefined();
  await tick(40_000);
  expect(commands[2]).toEqual({ ...commands[0], command: 'hide', leaseId });
  window.dispatchEvent(new Event('pageshow'));
  await tick(10_000);
  expect(latest?.visible).toBe(false);
  expect(commands).toHaveLength(3);
  latest!.show();
  await tick();
  expect(commands[3]?.visitId).not.toEqual(commands[0]?.visitId);
  observer.close();
  await tick();
  expect(commands[4]).toEqual({ ...commands[3], command: 'hide', leaseId });
});
test('clears an expired roster and refuses a stale consent action when the generation changes', async () => {
  read = () => ok({ ...roster, people: [other] });
  mount();
  await tick();
  const first = latest!;
  await tick(25_001);
  expect(latest).toBeUndefined();
  read = () => ok({ ...roster, generation: leaseId });
  await observer.refresh();
  first.show();
  await tick();
  expect(commands).toEqual([]);
  expect(latest?.roster.generation).toBe(leaseId);
});
test('coalesces bursts behind a single read without showing a stale or revoked projection', async () => {
  const delayed = delayedResponse();
  read = () => delayed.promise;
  mount();
  await tick();
  for (let index = 0; index < 10; index++) void observer.refresh();
  expect(reads).toBe(1);
  read = () => ok({ ...roster, people: [other] });
  delayed.resolve(ok(roster));
  await tick();
  expect(reads).toBe(2);
  expect(latest?.roster.people).toEqual([other]);
  read = () => {
    account = `human:deployment:${'2'.repeat(64)}`;
    return ok(roster);
  };
  await observer.refresh();
  expect(latest).toBeUndefined();
  expect(commands).toEqual([]);
});

test('losing visibility cancels an in-flight show and never adopts the old lease', async () => {
  let hidden = false;
  vi.spyOn(document, 'hidden', 'get').mockImplementation(() => hidden);
  const delayed = delayedResponse();
  change = () => delayed.promise;
  mount();
  await tick();
  latest!.show();
  await tick();
  expect(commands[0]?.command).toBe('show');
  hidden = true;
  document.dispatchEvent(new Event('visibilitychange'));
  expect(latest).toBeUndefined();
  hidden = false;
  document.dispatchEvent(new Event('visibilitychange'));
  await tick();
  delayed.resolve(ok({ ...roster, leaseId }));
  await tick(40_000);
  expect(latest?.visible).toBe(false);
  expect(commands.some((command) => command.command === 'renew')).toBe(false);
});

test('read-only visitors get no empty trigger and can inspect a roster without a publish action', async () => {
  read = () => ok({ ...roster, selfLabel: undefined, canPublish: false });
  mount();
  await tick();
  expect(latest).toBeUndefined();
  read = () =>
    ok({ ...roster, selfLabel: undefined, canPublish: false, people: [other] });
  await observer.refresh();
  render(<GuestTaskPresence view={latest!} />);
  fireEvent.click(screen.getByRole('button', { name: 'Here now · 1' }));
  expect(screen.getByText(other.label)).toBeTruthy();
  expect(screen.queryByText('Show me here')).toBeNull();
  expect(commands).toEqual([]);
});

test('denial while renewing clears the lease and the roster without retrying show', async () => {
  mount();
  await tick();
  latest!.show();
  await tick();
  expect(latest?.visible).toBe(true);
  change = () => new Response(null, { status: 403 });
  await tick(40_000);
  expect(latest).toBeUndefined();
  expect(commands.map((row) => row.command)).toEqual(['show', 'renew', 'hide']);
});

test('a late read after closing the watch cannot render participants', async () => {
  const delayed = delayedResponse();
  read = () => delayed.promise;
  mount();
  await tick();
  expect(reads).toBe(1);
  observer.close();
  delayed.resolve(ok({ ...roster, people: [other] }));
  await tick();
  expect(latest).toBeUndefined();
  expect(commands).toEqual([]);
});

test('network loss clears the roster, invalidates old actions and reconnects as an observer only', async () => {
  read = () => ok({ ...roster, people: [other] });
  mount();
  await tick();
  const stale = latest!;
  stale.show();
  await tick();
  window.dispatchEvent(new Event('offline'));
  expect(latest).toBeUndefined();
  await observer.refresh();
  expect(reads).toBe(1);
  window.dispatchEvent(new Event('online'));
  await tick();
  expect(latest?.visible).toBe(false);
  expect(latest?.roster.people).toEqual([other]);
  stale.show();
  await tick(15_000);
  expect(commands.map((row) => row.command)).toEqual(['show', 'hide']);
});

async function typingVisit(consent = true) {
  const allowed = { ...roster, canType: true };
  read = () => ok(allowed);
  change = (command) =>
    ok(command === 'hide' ? allowed : { ...allowed, leaseId });
  mount();
  await tick();
  latest!.show(consent);
  await tick();
  expect(latest?.visible).toBe(true);
}
test('typing is separately opt-in per visit, throttled across roster updates and stopped on idle', async () => {
  await typingVisit(false);
  expect(latest?.onTyping).toBeUndefined();
  latest!.setTyping(true);
  const activity = latest!.onTyping!;
  expect(commands).toHaveLength(1);
  for (let i = 0; i < 6; i++) {
    activity(true);
    await tick(500);
  }
  await observer.refresh();
  expect(latest!.onTyping).toBe(activity);
  await tick(2000);
  const base = {
    command: 'typing',
    leaseId,
    generation,
    visitId: commands[0].visitId,
  };
  expect(commands.slice(1)).toEqual([
    { ...base, typing: true, sequence: 1 },
    { ...base, typing: true, sequence: 2 },
    { ...base, typing: false, sequence: 3 },
  ]);
  latest!.hide();
  await tick();
  latest!.show();
  await tick();
  activity(true);
  await tick(4000);
  expect(latest?.onTyping).toBeUndefined();
  expect(commands.map((item) => item.command)).toEqual([
    'show',
    'typing',
    'typing',
    'typing',
    'hide',
    'show',
  ]);
});
test('the latest stop supersedes delayed activity and stays independent of reply and visibility', async () => {
  await typingVisit();
  const delayed = delayedResponse();
  const activity = latest!.onTyping!;
  change = () => delayed.promise;
  activity(true);
  await tick();
  change = () => new Response(null, { status: 404 });
  activity(false);
  await tick();
  delayed.resolve(new Response(null, { status: 404 }));
  await tick(4000);
  expect(commands.slice(1)).toMatchObject([
    { typing: true, sequence: 1 },
    { typing: false, sequence: 2 },
  ]);
  expect(latest!.visible).toBe(true);
  expect(latest!.onTyping).toBe(activity);
});
test.each(['permission', 'disable', 'blur'])(
  'stops on %s, preserving presence and ignoring stale typing callbacks after revocation',
  async (reason) => {
    await typingVisit();
    const activity = latest!.onTyping!;
    activity(true);
    await tick();
    if (reason === 'permission') {
      read = () => ok(roster);
      await observer.refresh();
    } else if (reason === 'disable') latest!.setTyping(false);
    else window.dispatchEvent(new Event('blur'));
    if (reason !== 'blur') activity(true);
    await tick(5000);
    expect(commands.slice(1)).toMatchObject([
      { typing: true, sequence: 1 },
      { typing: false, sequence: 2 },
    ]);
    expect(latest!.visible).toBe(true);
    if (reason !== 'blur') expect(latest!.onTyping).toBeUndefined();
  },
);
test('ending a visit hides it immediately and never renews typing on resume', async () => {
  await typingVisit();
  const activity = latest!.onTyping!;
  activity(true);
  await tick();
  window.dispatchEvent(new Event('pagehide'));
  window.dispatchEvent(new Event('pageshow'));
  activity(true);
  await tick(15000);
  expect(commands.map((item) => item.command)).toEqual([
    'show',
    'typing',
    'hide',
  ]);
  expect(latest?.onTyping).toBeUndefined();
});
test('a missing remote stop expires locally after five seconds without erasing the roster', async () => {
  read = () => ok({ ...roster, people: [{ ...other, typing: true }] });
  mount();
  await tick(4999);
  expect(latest?.roster.people[0]?.typing).toBe(true);
  await tick(1);
  expect(latest?.roster.people).toEqual([other]);
  expect(commands).toEqual([]);
});
