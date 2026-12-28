/** @vitest-environment jsdom */
import { setClientCredentialResolver } from '@kontourai/station-sdk/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { GitHubSignOut, useGitHubAccount } from '../components/GitHubAccount';

const authority = {
  apiBase: 'http://station.test',
  authorityKey: 'operator',
  isCurrent: () => true,
};
let onlyForStation: true | undefined;
let refusal: { status: number; code: string; error: string } | undefined;
let sent: unknown[];
let account: string | null | undefined;
const client = new QueryClient({
  defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
});

beforeEach(() => {
  // The running page sets one; without it the SDK sends nothing for a scope.
  setClientCredentialResolver(() => ({
    origin: authority.apiBase,
    requestAuthority: authority,
  }));
  onlyForStation = undefined;
  refusal = undefined;
  sent = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith('/github/account'))
        return account === undefined
          ? Response.json({ success: false, error: 'no' }, { status: 503 })
          : Response.json({ success: true, data: { login: account } });
      if (url.endsWith('/github/sign-out')) {
        sent.push(JSON.parse(String(init?.body)));
        if (refusal)
          return Response.json(
            { success: false, code: refusal.code, error: refusal.error },
            { status: refusal.status },
          );
      } else if (!url.endsWith('/github/sign-in') || init?.method === 'POST')
        throw new Error(`Unexpected request: ${url}`);
      return Response.json({
        success: true,
        data: { signIn: null, gitKeepsOwnSignIn: false, onlyForStation },
      });
    }),
  );
});
afterEach(() => {
  cleanup();
  client.clear();
  setClientCredentialResolver(undefined);
  vi.unstubAllGlobals();
});

function open() {
  const onSignedOut = vi.fn();
  render(
    <QueryClientProvider client={client}>
      <GitHubSignOut
        authority={authority}
        stationName="Kontour Station"
        login="maya"
        onSignedOut={onSignedOut}
      />
    </QueryClientProvider>,
  );
  fireEvent.click(
    screen.getByRole('button', { name: 'Sign maya out of GitHub' }),
  );
  return onSignedOut;
}
const pressSignOut = async (words: string) => {
  await screen.findByText(words);
  const button = screen.getByRole('button', { name: 'Sign out' });
  await waitFor(() => expect(button).toHaveProperty('disabled', false));
  fireEvent.click(button);
};
const EVERYWHERE =
  "This signs GitHub's tool out everywhere on Kontour Station.";

test("with the person's own tool it says before the press that this reaches everywhere", async () => {
  const onSignedOut = open();
  await screen.findByText(EVERYWHERE);
  expect(sent).toEqual([]);
  await pressSignOut(EVERYWHERE);
  await waitFor(() => expect(onSignedOut).toHaveBeenCalledOnce());
  expect(sent).toEqual([{ account: 'maya' }]);
  await waitFor(() => expect(screen.queryByText(EVERYWHERE)).toBeNull());
});

test("with Station's own copy it says what Station can't do afterwards", async () => {
  onlyForStation = true;
  open();
  expect(
    await screen.findByText(
      "Station can't clone or push private repositories until you sign in again.",
    ),
  ).toBeTruthy();
});

// What `repository-acquisition-routes.ts` answers.
test.each([
  {
    status: 503,
    code: 'github_sign_out_failed',
    says: "GitHub's tool couldn't sign out. Check the internet connection of Kontour Station, then try again.",
  },
  {
    status: 409,
    code: 'github_account_changed',
    says: 'Another GitHub account is active now.',
  },
  {
    status: 403,
    code: 'repository_operator_required',
    says: 'Station refused to sign out of GitHub.',
  },
])(
  'a sign-out that failed with $code stays open with the reason, and the page reads again',
  async ({ status, code, says }) => {
    refusal = { status, code, error: 'Words of the server.' };
    const onSignedOut = open();
    await pressSignOut(EVERYWHERE);
    expect(await screen.findByText(says)).toBeTruthy();
    expect(onSignedOut).toHaveBeenCalledOnce();
  },
);

test('Cancel signs nobody out', async () => {
  const onSignedOut = open();
  await screen.findByText(EVERYWHERE);
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  await waitFor(() => expect(screen.queryByText(EVERYWHERE)).toBeNull());
  expect(sent).toEqual([]);
  expect(onSignedOut).not.toHaveBeenCalled();
});

function Who() {
  const { isPending, login, refresh } = useGitHubAccount(authority);
  return (
    <button type="button" onClick={refresh}>
      {isPending
        ? 'asking'
        : login === undefined
          ? 'unknown'
          : (login ?? 'nobody')}
    </button>
  );
}

test('who is signed in: a name, nobody, or not known, and it reads again when asked', async () => {
  account = null;
  render(
    <QueryClientProvider client={client}>
      <Who />
    </QueryClientProvider>,
  );
  const who = screen.getByRole('button');
  await waitFor(() => expect(who.textContent).toBe('nobody'));
  for (const [next, words] of [
    ['maya', 'maya'],
    [undefined, 'unknown'],
  ] as const) {
    account = next;
    fireEvent.click(who);
    await waitFor(() => expect(who.textContent).toBe(words));
  }
});
