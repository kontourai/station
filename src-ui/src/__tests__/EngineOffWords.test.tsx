// @vitest-environment jsdom
import { setClientCredentialResolver } from '@kontourai/station-sdk/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';

const scope = {
  apiBase: 'https://off.example.test',
  authorityKey: 'operator-test',
  isCurrent: () => true,
};
vi.mock('../contexts/NavigationContext', () => ({
  useNavigation: () => ({ navigate: vi.fn() }),
}));
vi.mock('../contexts/ApiBaseContext', () => ({
  useHostRequestAuthorityScope: () => scope,
}));
vi.mock('../platform/openExternalLink', () => ({
  openExternalLink: vi.fn(),
}));

import { CredentialProfileAccess } from '../views/CredentialProfileLoginProfiles';
import {
  EngineAccountCard,
  EngineActivity,
} from '../views/EngineAccountOverview';

/** The account card and the Activity section, as the engine page stacks them. */
function EngineAccountOverview(props: {
  connectionId: string;
  engine: 'claude' | 'codex' | 'muse';
  engineOn?: boolean;
}) {
  return (
    <>
      <EngineAccountCard {...props} />
      <EngineActivity {...props} />
    </>
  );
}

afterEach(() => {
  cleanup();
  setClientCredentialResolver(undefined);
});

/**
 * What a turned-off engine's page says. Station does not run an engine that is
 * off, so none of these rows may read as an engine that was asked and did not
 * answer, or as one that is broken: they say it is off.
 */
function serve(
  grant: unknown,
  data: {
    accounts?: unknown;
    profiles?: unknown;
  },
) {
  const reply = (body: unknown) =>
    new Response(JSON.stringify(body), {
      headers: { 'Content-Type': 'application/json' },
    });
  setClientCredentialResolver(() => ({
    origin: scope.apiBase,
    requestAuthority: scope,
    transport: async (url) => {
      const path = new URL(String(url)).pathname;
      if (path === '/api/auth/authority')
        return reply({
          schemaVersion: 'station.authority-observation/v1',
          environmentId: 'test',
          principal: { kind: 'human', id: 'human:local:operator' },
          grant,
        });
      if (path.endsWith('/accounts'))
        return reply({ success: true, data: data.accounts });
      if (path.endsWith('/device-code-profiles'))
        return reply({ success: true, data: data.profiles });
      if (path.endsWith('/account-login'))
        return reply({ success: true, data: null });
      return reply({ success: false, error: 'not served' });
    },
  }));
}

const client = () =>
  new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });

const accounts = (authState: string) => ({
  engine: 'codex',
  activeProfileRef: 'work',
  accounts: [
    {
      ref: null,
      label: 'Default account',
      authState: 'unknown',
      login: 'unavailable',
    },
    { ref: 'work', label: 'Work', authState, login: 'unavailable' },
  ],
});

function renderAccounts(engineOn: boolean) {
  return render(
    <QueryClientProvider client={client()}>
      <EngineAccountOverview
        connectionId="codex"
        engine="codex"
        engineOn={engineOn}
      />
    </QueryClientProvider>,
  );
}

test('accounts of an off engine: no Sign in button, "Turn this engine on to sign in.", unknown reads "Not checked"', async () => {
  serve({ kind: 'operator' }, { accounts: accounts('unknown') });
  renderAccounts(false);
  expect(await screen.findByText('Not checked')).toBeTruthy();
  expect(screen.getByText('Turn this engine on to sign in.')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Sign in' })).toBeNull();
  expect(screen.queryByText('Status unavailable')).toBeNull();
  expect(screen.queryByText('Update the engine to enable sign-in.')).toBeNull();
  expect(
    screen.queryByText(
      'Choose Refresh to check the account status before signing in.',
    ),
  ).toBeNull();
});

test('the default account of an off engine says to turn the engine on, and one that is on no longer says "Add an account to sign in here." (Station signs the default account in)', async () => {
  const defaultOnly = {
    engine: 'codex',
    activeProfileRef: null,
    accounts: [
      {
        ref: null,
        label: 'Default account',
        authState: 'unauthenticated',
        login: 'unavailable',
      },
    ],
  };
  serve({ kind: 'operator' }, { accounts: defaultOnly });
  const off = renderAccounts(false);
  expect(
    await screen.findByText('Turn this engine on to sign in.'),
  ).toBeTruthy();
  expect(screen.queryByText('Add an account to sign in here.')).toBeNull();
  off.unmount();

  // On, the default account is served by the sign-in routes (slice 1.9), so
  // the old "Add an account" line is gone; this fixture has no login mechanism.
  const on = renderAccounts(true);
  expect(
    await screen.findByText('Update the engine to enable sign-in.'),
  ).toBeTruthy();
  expect(screen.queryByText('Add an account to sign in here.')).toBeNull();
  expect(screen.queryByText('Turn this engine on to sign in.')).toBeNull();
  on.unmount();
});

test('accounts of an off, signed-out engine offer no Sign in either', async () => {
  serve({ kind: 'operator' }, { accounts: accounts('unauthenticated') });
  renderAccounts(false);
  expect(await screen.findByText('Signed out')).toBeTruthy();
  expect(screen.getByText('Turn this engine on to sign in.')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Sign in' })).toBeNull();
});

test('an engine that is on and has no login mechanism still says "Update the engine to enable sign-in."', async () => {
  serve({ kind: 'operator' }, { accounts: accounts('unauthenticated') });
  renderAccounts(true);
  expect(
    await screen.findByText('Update the engine to enable sign-in.'),
  ).toBeTruthy();
  expect(screen.queryByText('Turn this engine on to sign in.')).toBeNull();
});

test('sign-in profiles of an off engine say "Turn this engine on to sign in."', async () => {
  serve(
    {
      kind: 'device',
      deviceId: 'login-device',
      grantedScopes: ['engine:login'],
    },
    {
      profiles: {
        profiles: [
          { ref: 'work', label: 'Work', authState: 'unknown', mechanisms: [] },
        ],
      },
    },
  );
  render(
    <QueryClientProvider client={client()}>
      <CredentialProfileAccess connectionId="codex" engineOn={false}>
        <p>Management</p>
      </CredentialProfileAccess>
    </QueryClientProvider>,
  );
  expect(
    await screen.findByText('Turn this engine on to sign in.'),
  ).toBeTruthy();
  expect(screen.queryByText('Sign in on the Station.')).toBeNull();
});

test('sign-in profiles of an engine that is on keep "Sign in on the Station."', async () => {
  serve(
    {
      kind: 'device',
      deviceId: 'login-device',
      grantedScopes: ['engine:login'],
    },
    {
      profiles: {
        profiles: [
          { ref: 'work', label: 'Work', authState: 'unknown', mechanisms: [] },
        ],
      },
    },
  );
  render(
    <QueryClientProvider client={client()}>
      <CredentialProfileAccess connectionId="codex">
        <p>Management</p>
      </CredentialProfileAccess>
    </QueryClientProvider>,
  );
  expect(await screen.findByText('Sign in on the Station.')).toBeTruthy();
});
