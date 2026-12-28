/** @vitest-environment jsdom */
import type { GitHubSignIn } from '@kontourai/station-contracts/project';
import { setClientCredentialResolver } from '@kontourai/station-sdk/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

const opened = vi.hoisted(() => vi.fn(async (_url: string) => {}));
vi.mock('../platform/openExternalLink', () => ({ openExternalLink: opened }));
const copied = vi.hoisted(() => vi.fn(async (_text: string) => true));
vi.mock('../lib/clipboard', () => ({ copyToClipboard: copied }));

import { GitHubSignInCard } from '../components/GitHubSignInCard';

const authority = {
  apiBase: 'http://station.test',
  authorityKey: 'operator',
  isCurrent: () => true,
};
const expiresAt = '2026-12-27T20:00:00.000Z';
const waiting: GitHubSignIn = {
  phase: 'awaiting-approval',
  expiresAt,
  userCode: '4F2A-91CD',
};
/** What the Station answers now. */
let station: GitHubSignIn | null;
/** What pressing Sign in makes of it. */
let begins: GitHubSignIn;
let requests: string[];
let keepsOwn: boolean;
let onlyForStation: true | undefined;
const clients: QueryClient[] = [];

beforeEach(() => {
  // The running page sets one; without it the SDK sends nothing for a scope.
  setClientCredentialResolver(() => ({
    origin: authority.apiBase,
    requestAuthority: authority,
  }));
  station = null;
  begins = { phase: 'starting', expiresAt };
  requests = [];
  keepsOwn = false;
  onlyForStation = undefined;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      if (!url.endsWith('/api/projects/repository-providers/github/sign-in'))
        throw new Error(`Unexpected request: ${url}`);
      const method = init?.method ?? 'GET';
      if (method !== 'GET') requests.push(method);
      if (method === 'POST') station = begins;
      if (method === 'DELETE') station = { phase: 'cancelled', expiresAt };
      return Response.json({
        success: true,
        data: { signIn: station, gitKeepsOwnSignIn: keepsOwn, onlyForStation },
      });
    }),
  );
});
afterEach(() => {
  cleanup();
  for (const client of clients.splice(0)) client.clear();
  setClientCredentialResolver(undefined);
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

function mount(props: { forRefusedCopy?: boolean; startNow?: boolean } = {}) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  clients.push(client);
  const onSignedIn = vi.fn();
  render(
    <QueryClientProvider client={client}>
      <GitHubSignInCard
        authority={authority}
        stationName="Kontour Station"
        title="Your GitHub repositories"
        onSignedIn={onSignedIn}
        {...props}
      />
    </QueryClientProvider>,
  );
  /** The next poll, without waiting for its timer. */
  const poll = () =>
    act(async () => {
      await client.refetchQueries({ queryKey: ['github-sign-in'] });
      // The answer reaches the page one turn later.
      await new Promise((done) => setTimeout(done, 0));
    });
  return { onSignedIn, poll };
}
const main = () => screen.getAllByRole('button')[0];

test('one press shows the code, one more copies it and opens GitHub, and the rest goes by itself', async () => {
  const { onSignedIn, poll } = mount();
  expect(
    await screen.findByText(
      'Git on Kontour Station will use this sign-in for GitHub.',
    ),
  ).toBeTruthy();
  const button = main();
  fireEvent.click(button);
  // Cancel is there once the Station has answered the press.
  await screen.findByRole('button', { name: 'Cancel' });
  expect(button.textContent).toBe('Getting a code…');
  station = waiting;
  await poll();
  expect(await screen.findByText('4F2A-91CD')).toBeTruthy();
  expect(screen.getByText('Enter this code at GitHub')).toBeTruthy();
  // The same button all the way, so the keyboard keeps its place.
  expect(main()).toBe(button);
  expect(button.textContent).toBe('Copy and open GitHub');
  fireEvent.click(button);
  expect(copied).toHaveBeenCalledWith('4F2A-91CD');
  expect(opened).toHaveBeenCalledWith('https://github.com/login/device');
  expect(requests).toEqual(['POST']);
  expect(onSignedIn).not.toHaveBeenCalled();
  station = { phase: 'completed', expiresAt };
  await poll();
  expect(onSignedIn).toHaveBeenCalledOnce();
  expect(screen.queryByText('4F2A-91CD')).toBeNull();
});

test('a page that was reloaded meanwhile shows the waiting code again', async () => {
  station = waiting;
  const { onSignedIn, poll } = mount();
  expect(await screen.findByText('4F2A-91CD')).toBeTruthy();
  station = { phase: 'completed', expiresAt };
  await poll();
  expect(onSignedIn).toHaveBeenCalledOnce();
});

test.each<GitHubSignIn>([
  { phase: 'completed', expiresAt },
  { phase: 'failed', reason: 'expired', expiresAt },
])(
  'the end of an earlier sign-in ($phase) is not answered here',
  async (earlier) => {
    station = earlier;
    const { onSignedIn, poll } = mount();
    await poll();
    expect(onSignedIn).not.toHaveBeenCalled();
    expect(screen.queryByText(/ran out/)).toBeNull();
    expect(main().textContent).toBe('Sign in to GitHub');
  },
);

test('Cancel ends it at the Station and leads back to the start', async () => {
  begins = waiting;
  mount();
  fireEvent.click(main());
  fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }));
  await waitFor(() => expect(main().textContent).toBe('Sign in to GitHub'));
  expect(requests).toEqual(['POST', 'DELETE']);
  expect(screen.queryByText('4F2A-91CD')).toBeNull();
});

test.each([
  ['tool-missing', "GitHub's tool isn't installed on Kontour Station."],
  ['git-missing', "Git isn't installed on Kontour Station."],
  ['no-code', 'No code came from GitHub.'],
  ['expired', 'The code ran out before it was used.'],
  ['not-confirmed', "GitHub didn't confirm the sign-in."],
] as const)(
  '%s is said beside the button, which starts again',
  async (reason, text) => {
    begins = { phase: 'failed', reason, expiresAt };
    const { onSignedIn } = mount();
    fireEvent.click(main());
    expect(await screen.findByText(text)).toBeTruthy();
    expect(onSignedIn).not.toHaveBeenCalled();
    begins = waiting;
    fireEvent.click(main());
    expect(await screen.findByText('4F2A-91CD')).toBeTruthy();
    expect(screen.queryByText(text)).toBeNull();
  },
);

test("Git's own sign-in for GitHub is named before the press, and stays", async () => {
  keepsOwn = true;
  mount();
  expect(
    await screen.findByText(
      'Git already has its own sign-in for GitHub on Kontour Station. It stays as it is.',
    ),
  ).toBeTruthy();
  expect(main().textContent).toBe('Sign in to GitHub');
});

test("where Git was refused with its own sign-in, this one isn't offered as the help", async () => {
  keepsOwn = true;
  mount({ forRefusedCopy: true });
  expect(
    await screen.findByText(/already has its own sign-in for GitHub/),
  ).toBeTruthy();
  expect(screen.queryByRole('button')).toBeNull();
});

test("with Station's own copy of the tool it says who can use the sign-in", async () => {
  onlyForStation = true;
  mount();
  expect(
    await screen.findByText(
      "Station can clone and push with this sign-in. Agents can't use it in their own commands.",
    ),
  ).toBeTruthy();
  expect(requests).toEqual([]);
});

test('right after Station got its own copy the code comes without a press, once', async () => {
  onlyForStation = true;
  begins = waiting;
  const { poll } = mount({ startNow: true });
  expect(await screen.findByText('4F2A-91CD')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  await waitFor(() => expect(main().textContent).toBe('Sign in to GitHub'));
  await poll();
  expect(requests).toEqual(['POST', 'DELETE']);
});

test("with the person's own tool nothing starts before a press, because Git's settings change", async () => {
  const { poll } = mount({ startNow: true });
  expect(
    await screen.findByText(
      'Git on Kontour Station will use this sign-in for GitHub.',
    ),
  ).toBeTruthy();
  await poll();
  expect(requests).toEqual([]);
});
