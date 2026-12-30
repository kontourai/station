// @vitest-environment jsdom
import { setClientCredentialResolver } from '@kontourai/station-sdk/client';
import type { TrackChangesOffer } from '@kontourai/station-sdk/track-changes';
import {
  QueryClient,
  QueryClientProvider,
  useQuery,
} from '@tanstack/react-query';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { installationHost } from '../../../__tests__/installation-host-fixture';
import { TrackChangesCard } from '../TrackChangesCard';
import { TrackedFolder } from '../TrackedFolder';

const chooseFolder = vi.fn();
const scope = {
  apiBase: 'https://track-changes.test',
  authorityKey: 'owner',
  isCurrent: () => true,
};
vi.mock('../../../contexts/ApiBaseContext', () => ({
  useHostRequestAuthorityScope: () => scope,
}));
vi.mock('../../../hooks/useDevicePresentation', () => ({
  useDevicePresentation: () => ({
    hostName: 'Studio Mac',
    deviceClass: 'host',
  }),
}));

type Offer = Extract<TrackChangesOffer, { state: 'offer' }>;
const READY: Offer = {
  state: 'offer',
  files: 214,
  fingerprint: 'a'.repeat(64),
  leavesOut: ['.env', 'deploy.pem', 'dist/', 'node_modules/', 'x.log'],
};

/** A host as its routes answer. `state.offer` is how the folder looks now. */
function host(offer: TrackChangesOffer, status = 200) {
  const state = {
    offer,
    ready: false,
    presses: [] as unknown[],
    /** What the host says to "Stop tracking". */
    undo: { state: 'undone', kept: '.station-history-2026' } as unknown,
    installation: installationHost({ names: { git: 'Git' } }),
    /** Answers other than "saving" to the next presses. */
    answers: [] as unknown[],
    /** The press is done, but its answer never arrives. */
    lost: false,
  };
  // Apple's installer is over once its window is open.
  const { installation } = state;
  installation.beforeRead = () => {
    if (installation.record.state === 'running')
      installation.finish({ exitCode: 0 });
  };
  setClientCredentialResolver(() => ({
    origin: scope.apiBase,
    requestAuthority: scope,
    transport: async (url, init) => {
      const { pathname } = new URL(String(url));
      const post = init?.method === 'POST';
      const reply = (data: unknown, code = 200) =>
        new Response(
          JSON.stringify(
            code === 200
              ? { success: true, data }
              : { success: false, error: 'refused' },
          ),
          { status: code, headers: { 'content-type': 'application/json' } },
        );
      if (pathname.endsWith('/git/ready'))
        return reply({
          ready: state.ready,
          ...(!state.ready && state.offer.state === 'offer'
            ? { install: state.offer.install }
            : {}),
        });
      const answered = await state.installation.answer(
        pathname,
        init?.method ?? 'GET',
        init?.body,
      );
      if (answered) return answered;
      if (!pathname.endsWith('/git/track-changes'))
        throw new Error(`unmodeled ${pathname}`);
      if (init?.method === 'DELETE') return reply(state.undo);
      if (!post) return reply(state.offer, status);
      state.presses.push(JSON.parse(String(init?.body)));
      const answer = state.answers.shift();
      if (answer) return reply(answer);
      state.offer = { state: 'saving' };
      if (state.lost) throw new TypeError('connection lost');
      return reply({ state: 'saving' });
    },
  }));
  return state;
}

const folderReads = vi.fn(async () => 'read');
function Folder() {
  useQuery({ queryKey: ['git-status', '/work/site'], queryFn: folderReads });
  return null;
}
const mount = () =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <Folder />
      <TrackChangesCard
        projectSlug="site"
        workingDir="/work/site"
        onChooseFolder={chooseFolder}
        fallback={<p>No repository here</p>}
      />
    </QueryClientProvider>,
  );
const tick = (ms = 50) => act(() => vi.advanceTimersByTimeAsync(ms));
const press = async (name: string) => {
  fireEvent.click(screen.getByRole('button', { name }));
  await tick();
};

beforeEach(() => {
  vi.useFakeTimers();
  folderReads.mockClear();
  chooseFolder.mockClear();
});
afterEach(() => {
  cleanup();
  setClientCredentialResolver(undefined);
  vi.useRealTimers();
});

test('names what stays out, saves with one press, and hands over to the view', async () => {
  const state = host(READY);
  mount();
  await tick();
  expect(screen.getByText('.env, deploy.pem, dist/')).toBeTruthy();
  expect(screen.getByText(/and 2 more/)).toBeTruthy();
  // Said before the press, not after it.
  expect(screen.getByText(/isn’t recognized. It would be saved/)).toBeTruthy();
  expect(screen.getByText(/synced or shared, so is the history/)).toBeTruthy();
  await press('What will happen');
  expect(screen.getByText(/often hold secrets/)).toBeTruthy();
  expect(screen.getByText(/Saves the 214 files here/)).toBeTruthy();
  expect(screen.getByText('x.log')).toBeTruthy();
  await press('Track changes');
  expect(state.presses).toEqual([
    {
      projectSlug: 'site',
      path: '/work/site',
      fingerprint: READY.fingerprint,
    },
  ]);
  expect(screen.getByText('Saving the first snapshot')).toBeTruthy();
  await tick(5_000);
  expect(folderReads).toHaveBeenCalledOnce();
  state.offer = { state: 'none' };
  await tick(2_000);
  // The views of the folder read again; until then nothing says there is no
  // repository, and there is nothing left to press.
  expect(folderReads).toHaveBeenCalledTimes(2);
  expect(screen.queryByText('No repository here')).toBeNull();
  expect(screen.getByRole('button', { name: 'Saving…' })).toBeTruthy();
});

test('a card opened while it runs follows it, also after the first one was closed', async () => {
  const state = host(READY);
  const first = mount();
  await tick();
  await press('Track changes');
  first.unmount();
  mount();
  await tick();
  expect(screen.getByText('Saving the first snapshot')).toBeTruthy();
  state.offer = { ...READY, failed: 'no-room' };
  await tick(2_000);
  expect(screen.getByText('The disk is full')).toBeTruthy();
  await press('Track changes');
  expect(state.presses).toHaveLength(2);
  expect(screen.queryByText('The disk is full')).toBeNull();
});

test('an answer that got lost: the folder says what came of the press', async () => {
  const state = host(READY);
  state.lost = true;
  mount();
  await tick();
  await press('Track changes');
  expect(screen.getByText('Saving the first snapshot')).toBeTruthy();
  expect(screen.queryByText('Station didn’t answer')).toBeNull();
});

test('waits for an agent in the folder, and Stop ends the waiting', async () => {
  const state = host(READY);
  state.answers = [{ state: 'busy' }, { state: 'busy', unknown: true }];
  mount();
  await tick();
  await press('Track changes');
  expect(screen.getByText('An agent is working in this folder')).toBeTruthy();
  await tick(5_100);
  expect(
    screen.getByText('Station can’t tell whether an agent works here'),
  ).toBeTruthy();
  await press('Stop');
  await tick(20_000);
  expect(state.presses).toHaveLength(2);
  expect(screen.getByRole('button', { name: 'Track changes' })).toBeTruthy();
});

test('without Git that comes first, and then the person sees the list', async () => {
  const state = host({
    state: 'offer',
    leavesOut: [],
    install: { how: 'run', command: 'xcode-select --install', asks: 'apple' },
  });
  mount();
  await tick();
  expect(screen.queryByRole('button', { name: 'Track changes' })).toBeNull();
  expect(
    screen.getByText(
      'First install Git, then Station shows you what it would track.',
    ),
  ).toBeTruthy();
  await press('Install Git');
  expect(state.installation.launches).toBe(1);
  state.ready = true;
  state.offer = READY;
  await tick(4_000);
  await tick();
  // Nothing is saved that nobody has seen.
  expect(state.presses).toEqual([]);
  expect(screen.getByText('.env, deploy.pem, dist/')).toBeTruthy();
  await press('Track changes');
  expect(state.presses).toMatchObject([{ fingerprint: READY.fingerprint }]);
});

test('waiting for an agent, it goes on for what the person saw, not for what is there by then', async () => {
  const state = host(READY);
  state.answers = [{ state: 'busy' }];
  mount();
  await tick();
  await press('Track changes');
  state.offer = { ...READY, fingerprint: 'b'.repeat(64) };
  await tick(5_100);
  expect(state.presses).toMatchObject([
    { fingerprint: READY.fingerprint },
    { fingerprint: READY.fingerprint },
  ]);
});

test('somebody began a history meanwhile: Station leaves it alone, and the views read again', async () => {
  const state = host(READY);
  state.answers = [{ state: 'look-again', offer: { state: 'none' } }];
  mount();
  await tick();
  await press('Track changes');
  expect(
    screen.getByText('This folder already has a version history'),
  ).toBeTruthy();
  expect(screen.getByText('Station leaves it alone.')).toBeTruthy();
  expect(folderReads).toHaveBeenCalledTimes(2);
});

test('opened right after it was saved, with an old answer about the folder: that is read again, once', async () => {
  host({ state: 'none', undo: true, leavesOut: [] });
  mount();
  await tick(10_000);
  expect(folderReads).toHaveBeenCalledTimes(2);
});

test('the folder looks different by now: the person sees how, and decides again', async () => {
  const state = host(READY);
  state.answers = [
    {
      state: 'look-again',
      offer: {
        ...READY,
        fingerprint: 'b'.repeat(64),
        leavesOut: ['new.pem'],
      },
    },
  ];
  mount();
  await tick();
  await press('Track changes');
  expect(screen.getByText('The folder has changed')).toBeTruthy();
  expect(screen.getByText('new.pem')).toBeTruthy();
  await tick(20_000);
  expect(state.presses).toHaveLength(1);
  await press('Track changes');
  expect(state.presses[1]).toMatchObject({ fingerprint: 'b'.repeat(64) });
});

test.each([
  ['not-a-project-folder', 'Choose the folder of one project.', true],
  ['station-folder', 'Choose another folder.', true],
  ['repositories-inside', 'Choose one of them to see its changes.', true],
  ['other-version-control', 'Station shows changes from Git only.', false],
  ['needs-other-tools', 'A file needs a tool such as Git LFS.', false],
] as const)(
  'where it makes no sense it says why, and offers no tracking: %s',
  async (reason, text, choose) => {
    host({ state: 'refused', reason });
    mount();
    await tick();
    expect(screen.getByText(text)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Track changes' })).toBeNull();
    if (choose) await press('Choose folder');
    expect(chooseFolder).toHaveBeenCalledTimes(choose ? 1 : 0);
  },
);

test('too many files: it says how many there are', async () => {
  host({
    state: 'refused',
    reason: 'too-many-files',
    found: 61_234,
    limit: 50_000,
  });
  mount();
  await tick();
  expect(
    screen.getByText(
      'There are 61,234, and up to 50,000 can be saved. Choose the folder of one project.',
    ),
  ).toBeTruthy();
});

test.each([
  ['changed', 'Files changed while they were saved'],
  ['not-private', 'This disk can’t keep a history private'],
  ['not-allowed', 'The Project or your access changed meanwhile'],
] as const)('says why nothing was saved: %s', async (failed, text) => {
  host({ ...READY, failed });
  mount();
  await tick();
  expect(screen.getByText(text)).toBeTruthy();
  if (failed === 'not-private')
    expect(
      screen.getByText(/on the Station computer.*another disk/),
    ).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Track changes' })).toBeTruthy();
});

test('right after the first snapshot: what stayed out, and the way back', async () => {
  const state = host({
    state: 'none',
    undo: true,
    leavesOut: ['.env', 'a.pem', 'b.pem', 'dist/'],
    leavesOutMore: 20,
  });
  render(
    <QueryClientProvider client={new QueryClient()}>
      <Folder />
      <TrackedFolder projectSlug="site" workingDir="/work/site" />
    </QueryClientProvider>,
  );
  await tick();
  expect(screen.getByText(/^Tracked from now on/)).toBeTruthy();
  expect(screen.getByText('.env, a.pem, b.pem')).toBeTruthy();
  expect(screen.getByText(/and 21 more/)).toBeTruthy();
  await press('What was saved, and how to undo it');
  expect(screen.getByText('dist/')).toBeTruthy();
  expect(screen.getByText(/A password in an ordinary file/)).toBeTruthy();
  // It only looks: the folder's views are not read again for it.
  await tick(5_000);
  expect(folderReads).toHaveBeenCalledOnce();
  state.undo = { state: 'not-possible' };
  await press('Stop tracking');
  expect(screen.getByText('Tracking wasn’t stopped')).toBeTruthy();
  state.undo = { state: 'undone', kept: '.station-history-2026' };
  folderReads.mockClear();
  await press('Stop tracking');
  expect(screen.queryByText('Tracking wasn’t stopped')).toBeNull();
  expect(folderReads).toHaveBeenCalled();
});

test('once something else was saved there is no way back to offer', async () => {
  host({ state: 'none' });
  render(
    <QueryClientProvider client={new QueryClient()}>
      <TrackedFolder projectSlug="site" workingDir="/work/site" />
    </QueryClientProvider>,
  );
  await tick();
  expect(screen.queryByRole('button')).toBeNull();
});

test('anyone but the Station operator keeps the plain line', async () => {
  host(READY, 403);
  mount();
  await tick();
  expect(screen.getByText('No repository here')).toBeTruthy();
  expect(screen.queryByRole('button')).toBeNull();
});
