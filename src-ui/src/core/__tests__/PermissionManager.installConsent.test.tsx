/** @vitest-environment jsdom */

import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { beforeEach, expect, test, vi } from 'vitest';

/**
 * archive#4288 — the pre-install decision.
 *
 * `requestInstallConsent` is asked about a plugin that does NOT exist yet, so
 * approving it cannot record anything: a grant binds to the content of an
 * installed tree, and there is no tree. The claim under test is that it
 * therefore reaches no server surface at all — not the grant route, not the
 * host-approval route — and produces only the answer, which the caller
 * carries into `POST /install`.
 */

const fetchMock = vi.hoisted(() => vi.fn());
vi.mock('@kontourai/station-sdk', () => ({
  authenticatedFetch: (...args: unknown[]) => fetchMock(...args),
}));

vi.mock('../../contexts/ApiBaseContext', () => ({
  useApiBase: () => ({ apiBase: 'http://localhost:3141' }),
}));

vi.mock('../../platform/native/useNativeConsentBroker', () => ({
  useNativeConsentBroker: () => null,
}));

import { PermissionManager, usePermissions } from '../PermissionManager';
import type { ReviewedPermission } from '../permission-vocabulary';

const TRUSTED_AND_ACTIVE = [
  { permission: 'network.fetch', tier: 'active' as const },
  { permission: 'plugin.server', tier: 'trusted' as const },
];

const TRUSTED_ONLY = [
  { permission: 'plugin.server', tier: 'trusted' as const },
];

function Harness({
  onResult,
  permissions,
  action,
}: {
  onResult: (granted: boolean) => void;
  permissions: ReviewedPermission[];
  action?: 'recover' | 'reinstall';
}) {
  const { requestInstallConsent } = usePermissions();
  return (
    <button
      type="button"
      onClick={() => {
        void requestInstallConsent(
          'demo-plugin',
          'Demo Plugin',
          permissions,
          ...(action ? [{ action }] : []),
        ).then(onResult);
      }}
    >
      Ask
    </button>
  );
}

function ask(
  permissions: ReviewedPermission[] = TRUSTED_AND_ACTIVE,
  action?: 'recover' | 'reinstall',
) {
  const results: boolean[] = [];
  render(
    <PermissionManager>
      <Harness
        onResult={(granted) => results.push(granted)}
        permissions={permissions}
        action={action}
      />
    </PermissionManager>,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Ask' }));
  return results;
}

beforeEach(() => {
  fetchMock.mockReset();
  // Any call at all is the defect: if the prompt reached a server surface it
  // would be granting against a plugin that is not installed.
  fetchMock.mockImplementation(() => {
    throw new Error('the pre-install prompt must not call the server');
  });
});

test('shows the pre-install decision immediately without loading another UI module', async () => {
  const results = ask();
  const prompt = screen.getByRole('dialog', { name: 'Install this plugin?' });
  expect(prompt).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Deny' }));
  await waitFor(() => expect(results).toEqual([false]));
  expect(fetchMock).not.toHaveBeenCalled();
});

test('names the plugin as not yet installed, and offers Install rather than Approve', async () => {
  ask();

  expect(
    await screen.findByRole('dialog', { name: 'Install this plugin?' }),
  ).toBeTruthy();
  expect(screen.getByText('Install this plugin?')).toBeTruthy();
  expect(
    screen.getByText(/has not been installed yet\. Installing it requires:/),
  ).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Install' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Review trusted access' })).toBe(
    null,
  );
  // The trusted note says where that tier is actually decided, which is not
  // here: this prompt cannot authorize it.
  expect(
    screen.getByText(
      /reviewed separately after install, and plugin code can’t approve them/,
    ),
  ).toBeTruthy();
});

test('approving resolves the decision and reaches no server surface', async () => {
  const results = ask();

  fireEvent.click(await screen.findByRole('button', { name: 'Install' }));

  await waitFor(() => expect(results).toEqual([true]));
  expect(fetchMock).not.toHaveBeenCalled();
  expect(screen.queryByText('Install this plugin?')).toBe(null);
});

test('declining resolves false and reaches no server surface', async () => {
  const results = ask();

  fireEvent.click(await screen.findByRole('button', { name: 'Deny' }));

  await waitFor(() => expect(results).toEqual([false]));
  expect(fetchMock).not.toHaveBeenCalled();
});

/**
 * archive#4288, review 4. A plugin whose ONLY pending permission is
 * trusted still opens this prompt — the decision it takes is "install these
 * bytes", which the trusted tier has nothing to do with. So the pre-install
 * copy has to render here too, and the button must not read "Review trusted
 * access": that label belongs to the post-install prompt, which is the one
 * that can open the host review. A same-origin click cannot authorize the
 * trusted tier, and this prompt does not claim to.
 */
test('renders the pre-install copy when the only pending permission is trusted', async () => {
  const results = ask(TRUSTED_ONLY);

  expect(
    await screen.findByRole('dialog', { name: 'Install this plugin?' }),
  ).toBeTruthy();
  expect(screen.getByText('Install this plugin?')).toBeTruthy();
  expect(
    screen.getByText(/has not been installed yet\. Installing it requires:/),
  ).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Install' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Review trusted access' })).toBe(
    null,
  );
  // The boundary fact: plugin code cannot approve trusted access itself.
  expect(
    screen.getByText(
      /Installing does not grant them.*plugin code can’t approve them/,
    ),
  ).toBeTruthy();

  fireEvent.click(screen.getByRole('button', { name: 'Install' }));
  await waitFor(() => expect(results).toEqual([true]));
  // Approving an install decision grants nothing — least of all the trusted
  // tier this prompt just said it cannot decide.
  expect(fetchMock).not.toHaveBeenCalled();
});

test.each([
  ['install', false],
  ['recovery', true],
])(
  'describes a dependency permission by what it does during %s, and keeps a real custom permission custom',
  async (_action, recovery) => {
    ask(
      [
        { permission: 'tools.invoke', tier: 'active' },
        {
          permission: 'tools.invoke',
          tier: 'active',
          dependency: 'shared-tools',
        },
        {
          permission: 'acme.widget',
          tier: 'trusted',
          dependency: 'shared-tools',
        },
      ],
      recovery ? 'recover' : undefined,
    );
    const rows = within(await screen.findByRole('dialog')).getAllByRole(
      'listitem',
    );
    expect(rows.map((row) => row.textContent)).toEqual([
      'ActiveUse MCP toolstools.invoke',
      'ActiveUse MCP toolsDependency shared-tools: tools.invoke',
      'TrustedCustom permissionDependency shared-tools: acme.widget',
    ]);
  },
);

test('Escape denies the pending decision without granting permission', async () => {
  const results = ask();
  fireEvent.keyDown(
    await screen.findByRole('dialog', { name: 'Install this plugin?' }),
    { key: 'Escape' },
  );
  await waitFor(() => expect(results).toEqual([false]));
  expect(fetchMock).not.toHaveBeenCalled();
});

test('installing again is called that from the question to its answer', async () => {
  const results = ask(TRUSTED_AND_ACTIVE, 'reinstall');
  expect(
    await screen.findByRole('dialog', { name: 'Install this plugin again?' }),
  ).toBeTruthy();
  expect(
    screen.getByText(
      /will use the code and data Station kept\. Installing it again requires:/,
    ),
  ).toBeTruthy();
  expect(screen.queryByText(/recover/i)).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Install again' }));
  await waitFor(() => expect(results).toEqual([true]));
  expect(fetchMock).not.toHaveBeenCalled();
});

test.each([
  ['install', undefined, /Installing it needs no new approval\./],
  ['recovery', 'recover', /Recovery needs no new approval\./],
  ['reinstall', 'reinstall', /Installing it again needs no new approval\./],
] as const)(
  'an %s with nothing to approve says so',
  async (_name, action, says) => {
    ask([], action);
    expect(await screen.findByText(says)).toBeTruthy();
    expect(screen.queryByText(/requires:/)).toBeNull();
    // Nobody is asking for anything, so there is nothing to deny.
    expect(screen.queryByRole('button', { name: 'Deny' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeTruthy();
  },
);

test('recovery review names retained activation and returns only a decision without granting trusted access', async () => {
  const results = ask(TRUSTED_AND_ACTIVE, 'recover');
  expect(await screen.findByText('Recover this plugin?')).toBeTruthy();
  expect(
    screen.getByText(/has retained files awaiting activation/),
  ).toBeTruthy();
  expect(screen.queryByText(/has not been installed yet/)).toBeNull();
  expect(
    screen.getByText(
      /This decision does not grant them.*plugin code can’t approve them/,
    ),
  ).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Recover plugin' }));
  await waitFor(() => expect(results).toEqual([true]));
  expect(fetchMock).not.toHaveBeenCalled();
});
