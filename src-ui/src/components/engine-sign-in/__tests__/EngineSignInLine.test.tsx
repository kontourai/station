/** @vitest-environment jsdom */
import type { AgentConnectionView } from '@kontourai/station-contracts/tool';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { useState } from 'react';
import { createPortal } from 'react-dom';
import { afterEach, expect, test, vi } from 'vitest';

const { accounts } = vi.hoisted(() => ({
  accounts: { mayNot: false },
}));
vi.mock('@kontourai/station-sdk/engine-accounts', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useEngineAccountsQuery: () => ({
    data: { allowed: { signIn: !accounts.mayNot }, accounts: [] },
    error: null,
  }),
}));
vi.mock('../../../contexts/ApiBaseContext', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useHostRequestAuthorityScope: () => ({
    apiBase: 'http://station.test',
    authorityKey: 'operator',
    isCurrent: () => true,
  }),
}));
vi.mock('../../../contexts/NavigationContext', () => ({
  useNavigationActions: () => ({ navigate: vi.fn() }),
}));
// Like the real window: outside the box in the page, inside it for React.
vi.mock('../ChatSignIn', () => ({
  ChatSignIn: ({
    messageKept,
    onSignedIn,
  }: {
    messageKept: boolean;
    onSignedIn: () => void;
  }) =>
    createPortal(
      <form
        aria-label="Sign in to Claude Code"
        onSubmit={(event) => {
          event.preventDefault();
          onSignedIn();
        }}
      >
        {messageKept && <p>Your message is kept.</p>}
        <button type="submit">Submit code</button>
      </form>,
      document.body,
    ),
}));

const { StartComposer } = await import('../../chat-start/StartComposer');
const { engineSignInLine } = await import('../engine-sign-in-line');

afterEach(() => {
  cleanup();
  accounts.mayNot = false;
});

const NEEDS = 'Claude Code needs you to sign in.';

const engine = (change: Partial<AgentConnectionView> = {}) =>
  ({
    id: 'claude',
    name: 'Claude Code',
    enabled: true,
    config: {},
    prerequisites: [
      { id: 'claude-cli', status: 'installed' },
      { id: 'claude-auth', status: 'missing' },
    ],
    ...change,
  }) as unknown as AgentConnectionView;

const onStart = vi.fn();
const client = new QueryClient();
const invalidate = vi.spyOn(client, 'invalidateQueries');

function Box({ claude }: { claude: AgentConnectionView }) {
  const [prompt, setPrompt] = useState('Say hi in 5 words');
  return (
    <QueryClientProvider client={client}>
      <StartComposer
        prompt={prompt}
        onPromptChange={setPrompt}
        agent={{ status: 'ready', needsSetup: false }}
        onOpenAgents={() => undefined}
        project={{ status: 'ready', label: 'No project', isGlobal: true }}
        onOpenProject={() => undefined}
        canStart
        pending={false}
        onStart={onStart}
        note={engineSignInLine([claude], 'claude', Boolean(prompt.trim()))}
      />
    </QueryClientProvider>
  );
}
const field = () =>
  screen.getByRole<HTMLTextAreaElement>('textbox', {
    name: 'What would you like done?',
  });

test('a start box says that its engine needs a sign-in, and stops once it is there', async () => {
  const { rerender } = render(<Box claude={engine()} />);
  expect(await screen.findByText(NEEDS, { exact: false })).toBeTruthy();
  // They may have signed in somewhere else, so nothing keeps them from starting.
  expect(screen.getByRole('button', { name: 'Start' })).toHaveProperty(
    'disabled',
    false,
  );
  rerender(<Box claude={engine({ prerequisites: [] })} />);
  await waitFor(() =>
    expect(screen.queryByText(NEEDS, { exact: false })).toBeNull(),
  );
  expect(field().value).toBe('Say hi in 5 words');
});

test('signing in from the box starts nothing and keeps what was written', async () => {
  render(<Box claude={engine()} />);
  fireEvent.click(
    await screen.findByRole('button', { name: 'Sign in to Claude Code' }),
  );
  await screen.findByText('Your message is kept.');
  fireEvent.click(screen.getByRole('button', { name: 'Submit code' }));
  await waitFor(() =>
    expect(
      screen.queryByRole('form', { name: 'Sign in to Claude Code' }),
    ).toBeNull(),
  );
  expect(onStart).not.toHaveBeenCalled();
  expect(field().value).toBe('Say hi in 5 words');
  // What says that the sign-in is missing is read again.
  for (const queryKey of [['connections'], ['model-picker-catalog']])
    expect(invalidate).toHaveBeenCalledWith({ queryKey });
  fireEvent.click(screen.getByRole('button', { name: 'Start' }));
  expect(onStart).toHaveBeenCalledTimes(1);
});

test('somebody who may not sign the engine in reads who can', async () => {
  accounts.mayNot = true;
  render(<Box claude={engine()} />);
  await screen.findByText(/Claude Code needs a sign-in\. .*Whoever runs/);
  expect(screen.queryByRole('button', { name: /Sign in/ })).toBeNull();
});

test.each<[string, Partial<AgentConnectionView>, boolean]>([
  ['refused its login', { config: { signInRefused: true } }, true],
  [
    'is known to need one, from a list without prerequisites',
    { config: { signInNeeded: true }, prerequisites: [] },
    true,
  ],
  ['is turned off', { enabled: false }, false],
  ['uses a proxy’s key', { config: { proxyConnectionId: 'p' } }, false],
  [
    'is not installed',
    {
      prerequisites: [
        { id: 'claude-cli', status: 'missing' },
        { id: 'claude-auth', status: 'missing' },
      ] as AgentConnectionView['prerequisites'],
    },
    false,
  ],
])('an engine that %s', (_what, change, says) => {
  expect(Boolean(engineSignInLine([engine(change)], 'claude'))).toBe(says);
});
