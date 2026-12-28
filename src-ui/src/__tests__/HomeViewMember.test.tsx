/** @vitest-environment jsdom */

import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';

/**
 * The Home a Project member really gets, from the root on: what is shared with
 * them, and nothing only the owner of the Station may do. Which Home stands
 * there for whom is in `HomeViewInvited.test.tsx`.
 */
const seam = vi.hoisted(() => ({
  shared: [] as { id: string; slug: string; name: string }[],
  chats: vi.fn(() => null as React.ReactNode),
}));
vi.mock('../contexts/AuthorityPersistenceContext', () => ({
  useAuthorityPersistence: () => ({
    observation: {
      schemaVersion: 'station.authority-observation/v1',
      environmentId: 'station',
      principal: {
        kind: 'human',
        id: 'human:tailscale-serve:ben@example.test',
      },
      grant: { kind: 'device', deviceId: 'd1', grantedScopes: [] },
    },
  }),
}));
vi.mock('../contexts/ApiBaseContext', async (original) => ({
  ...(await original<typeof import('../contexts/ApiBaseContext')>()),
  useApiBase: () => ({ apiBase: 'https://station.example.test' }),
  useHostRequestAuthorityScope: () => null,
}));
vi.mock('@kontourai/station-connect', async (original) => ({
  ...(await original<typeof import('@kontourai/station-connect')>()),
  useConnections: () => ({ activeConnection: null }),
}));
// Their chats come from the list every page reads; their own test is beside it.
vi.mock('../views/home/invited/YourChats', () => ({ YourChats: seam.chats }));
vi.mock('../views/home/HomeWorkspacePane', () => ({
  HomeWorkspacePaneBindingProvider: () => null,
  HomeWorkspacePane: () => <div data-testid="owners-home" />,
}));
vi.mock('../components/notifications/person-mentions', () => ({
  usePersonMentions: () => ({
    available: true,
    feed: { isError: false, refetch: vi.fn() },
    mentions: [],
    open: vi.fn(),
  }),
}));
vi.mock('../views/home/invited/useSharedWithMe', () => ({
  useSharedWithMe: () => ({
    ready: true,
    stands: 1,
    lookNow: vi.fn(),
    shared: seam.shared,
    more: 0,
    total: seam.shared.length,
    nameOf: () => undefined,
    failed: false,
    retry: vi.fn(),
  }),
}));

import { NavigationProvider } from '../contexts/NavigationContext';
import { HomeView } from '../views/HomeView';

afterEach(() => {
  cleanup();
  localStorage.clear();
});

test.each([
  ['with a Project', [{ id: 'p', slug: 'web', name: 'Acme Web' }]],
  ['without one', []],
])(
  'a member %s can open what is shared, and nothing of the owner is offered',
  async (_, shared) => {
    seam.shared = shared;
    const { container } = render(
      <NavigationProvider>
        <HomeView continuation={null} onNavigate={vi.fn()} />
      </NavigationProvider>,
    );
    await screen.findByRole('heading', {
      name: shared.length
        ? 'Shared with you'
        : 'Nothing is shared with you here yet',
    });
    expect(
      screen.queryAllByRole('button').map((button) => button.textContent),
    ).toEqual(shared.map(() => 'Open'));
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.queryByRole('form')).toBeNull();
    // However it is written: main says "New Project", Home "New project".
    expect(container.textContent).not.toMatch(
      /new project|start|engine|needs you|last 14 days/i,
    );
    expect(screen.queryByTestId('owners-home')).toBeNull();
    // Last on the page, with a Project and without one.
    expect(seam.chats).toHaveBeenCalled();
  },
);
