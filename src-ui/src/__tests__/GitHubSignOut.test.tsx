/** @vitest-environment jsdom */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { GitHubSignOut } from '../components/GitHubSignOut';

const authority = {
  apiBase: 'http://station.test',
  authorityKey: 'operator',
  isCurrent: () => true,
};
let onlyForStation: true | undefined;
let refusal: { status: number; error: string } | undefined;
let sent: unknown[];
const client = new QueryClient({
  defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
});

beforeEach(() => {
  onlyForStation = undefined;
  refusal = undefined;
  sent = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith('/github/sign-out')) {
        sent.push(JSON.parse(String(init?.body)));
        if (refusal)
          return Response.json(
            { success: false, error: refusal.error },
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
  vi.unstubAllGlobals();
});

function open() {
  const onSignedOut = vi.fn();
  render(
    <QueryClientProvider client={client}>
      <GitHubSignOut
        authority={authority}
        stationName="Kontour Station"
        account="maya"
        onSignedOut={onSignedOut}
      />
    </QueryClientProvider>,
  );
  fireEvent.click(
    screen.getByRole('button', { name: 'Sign maya out of GitHub' }),
  );
  return onSignedOut;
}
const confirm = async (words: string) => {
  await screen.findByText(words);
  const button = screen.getByRole('button', { name: 'Sign out' });
  await waitFor(() => expect(button).toHaveProperty('disabled', false));
  fireEvent.click(button);
};
const EVERYWHERE =
  "This signs maya out of GitHub's tool everywhere on Kontour Station, in your terminals too.";

test("with the person's own tool it says before the press that this reaches everywhere", async () => {
  const onSignedOut = open();
  await screen.findByText(EVERYWHERE);
  expect(sent).toEqual([]);
  await confirm(EVERYWHERE);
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

test('a sign-out that failed stays open with the reason, and the page reads again', async () => {
  refusal = { status: 503, error: "GitHub's tool couldn't sign out." };
  const onSignedOut = open();
  await confirm(EVERYWHERE);
  expect(
    await screen.findByText(/GitHub's tool couldn't sign out/),
  ).toBeTruthy();
  expect(onSignedOut).toHaveBeenCalledOnce();
});

test('Cancel signs nobody out', async () => {
  const onSignedOut = open();
  await screen.findByText(EVERYWHERE);
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  await waitFor(() => expect(screen.queryByText(EVERYWHERE)).toBeNull());
  expect(sent).toEqual([]);
  expect(onSignedOut).not.toHaveBeenCalled();
});
