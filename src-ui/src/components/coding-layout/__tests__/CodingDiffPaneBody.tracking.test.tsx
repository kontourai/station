// @vitest-environment jsdom
/** The whole pane on one cache, from no history to the first change. */

import { _setApiBase } from '@kontourai/station-sdk';
import { setClientCredentialResolver } from '@kontourai/station-sdk/client';
import type { TrackChangesOffer } from '@kontourai/station-sdk/track-changes';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { CodingDiffPaneBody } from '../CodingDiffPaneBody';
// Loaded before the clock stands still, which a lazy import does not follow.
import '../TrackChangesCard';

const scope = {
  apiBase: 'https://tracking-pane.test',
  authorityKey: 'owner',
  isCurrent: () => true,
};
vi.mock('../../../contexts/ApiBaseContext', () => ({
  useHostRequestAuthorityScope: () => scope,
}));
vi.mock('../../../contexts/NavigationContext', () => ({
  useNavigationActions: () => ({ navigate: () => undefined }),
}));
vi.mock('../../../hooks/useDevicePresentation', () => ({
  useDevicePresentation: () => ({ hostName: 'Studio Mac' }),
}));
vi.mock('../BranchToolbar', () => ({ BranchToolbar: () => null }));
vi.mock('../DiffPanel', () => ({ DiffPanel: () => <p>The changes</p> }));
vi.mock('../PullRequestsPanel', () => ({
  PullRequestsPanel: () => null,
  CurrentBranchPullRequestLine: () => null,
}));

const FOLDER = '/work/site';
/** A host with one folder; what it answers follows from `history`. */
const host = {
  history: 'none' as 'none' | 'saving' | 'there',
  /** Reads of the folder that fail from now on. */
  failing: 0,
  presses: 0,
};
function answer(pathname: string, method: string): unknown {
  if (pathname === '/api/coding/repos') {
    const there = host.history === 'there';
    return {
      workspace: FOLDER,
      workspaceIsRepo: there,
      repos: there
        ? [{ root: FOLDER, name: 'site', relativePath: '.', branch: 'main' }]
        : [],
    };
  }
  if (pathname !== '/api/coding/git/track-changes')
    throw new Error(`unmodeled ${method} ${pathname}`);
  if (method === 'POST') {
    host.presses += 1;
    host.history = 'saving';
    return { state: 'saving' };
  }
  return (
    {
      none: {
        state: 'offer',
        files: 3,
        fingerprint: 'a'.repeat(64),
        leavesOut: [],
      },
      saving: { state: 'saving' },
      there: { state: 'none', undo: true, leavesOut: [] },
    } satisfies Record<string, TrackChangesOffer>
  )[host.history];
}

beforeEach(() => {
  vi.useFakeTimers();
  Object.assign(host, { history: 'none', failing: 0, presses: 0 });
  _setApiBase(scope.apiBase);
  const respond = async (url: unknown, init?: RequestInit) => {
    const { pathname } = new URL(String(url));
    if (host.failing > 0 && pathname === '/api/coding/repos') {
      host.failing -= 1;
      throw new TypeError('connection lost');
    }
    const data = answer(pathname, init?.method ?? 'GET');
    return new Response(JSON.stringify({ success: true, data }), {
      headers: { 'content-type': 'application/json' },
    });
  };
  vi.stubGlobal('fetch', respond);
  setClientCredentialResolver(() => ({
    origin: scope.apiBase,
    requestAuthority: scope,
    transport: respond,
  }));
});
afterEach(() => {
  cleanup();
  setClientCredentialResolver(undefined);
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const tick = (ms = 50) => act(() => vi.advanceTimersByTimeAsync(ms));
const cache = () =>
  new QueryClient({ defaultOptions: { queries: { staleTime: 60_000 } } });
const open = (client: QueryClient) =>
  render(
    <QueryClientProvider client={client}>
      <CodingDiffPaneBody projectSlug="site" workingDir={FOLDER} />
    </QueryClientProvider>,
  );
const shows = async (text: string) => {
  for (let wait = 0; wait < 40 && !screen.queryByText(text); wait += 1)
    await tick(100);
  expect(screen.getByText(text)).toBeTruthy();
};

test('one press, and the pane shows changes by itself', async () => {
  open(cache());
  await shows('Track changes here?');
  fireEvent.click(screen.getByRole('button', { name: 'Track changes' }));
  await shows('Saving the first snapshot');
  host.history = 'there';
  await shows('The changes');
  expect(host.presses).toBe(1);
});

test('closed while it saves and opened after: an old “no repository” is not believed', async () => {
  const client = cache();
  const first = open(client);
  await shows('Track changes here?');
  fireEvent.click(screen.getByRole('button', { name: 'Track changes' }));
  await shows('Saving the first snapshot');
  first.unmount();
  host.history = 'there';
  await tick(5_000);
  open(client);
  await shows('The changes');
  expect(screen.queryByText('This folder has no Git repository')).toBeNull();
  expect(host.presses).toBe(1);
});
