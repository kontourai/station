/** @vitest-environment jsdom */

import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';

/**
 * Which Home stands at the root: the owner's, or that of a person who isn't
 * this Station's owner. Only one of them ever mounts, so the reads of the
 * owner's Home do not start for anybody else.
 */
const seam = vi.hoisted(() => ({
  observation: null as unknown,
  ownersModel: vi.fn(() => ({ workItems: [], projects: [] })),
}));
vi.mock('../contexts/AuthorityPersistenceContext', () => ({
  useAuthorityPersistence: () => ({ observation: seam.observation }),
}));
vi.mock('../views/home/invited/InvitedHome', () => ({
  InvitedHome: () => <div data-testid="invited-home" />,
}));
vi.mock('../views/home/useHomeViewModel', () => ({
  useHomeViewModel: seam.ownersModel,
}));
vi.mock('../views/home/useWorkspaceHomeRole', () => ({
  useWorkspaceHomeRoleStatus: () => undefined,
  useRevokeWorkspaceHomeRole: () => vi.fn(),
}));
vi.mock('../components/refresh/WorkListsUpdatingProbe', () => ({
  WorkListsUpdatingProbe: () => null,
}));
vi.mock('../views/home/HomeWorkspacePane', () => ({
  HomeWorkspacePaneBindingProvider: ({
    children,
  }: {
    children: React.ReactNode;
  }) => <>{children}</>,
  HomeWorkspacePane: () => <div data-testid="owners-home" />,
}));
vi.mock('../contexts/ConfigContext', () => ({ useConfig: () => null }));

import { HomeView } from '../views/HomeView';

const observed = (id: string, grant: object) => ({
  schemaVersion: 'station.authority-observation/v1',
  environmentId: 'station',
  principal: { kind: 'human', id },
  grant,
});
const device = { kind: 'device', deviceId: 'd1', grantedScopes: [] };

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

test.each([
  [
    'the owner with the Station’s own key',
    observed('human:local:operator', { kind: 'operator' }),
  ],
  ['the owner on a paired device', observed('human:local:operator', device)],
  ['a Station that does not say who asks', null],
])('%s gets the Home of the owner', (_, observation) => {
  seam.observation = observation;
  render(<HomeView continuation={null} onNavigate={() => undefined} />);
  expect(screen.getByTestId('owners-home')).toBeTruthy();
  expect(screen.queryByTestId('invited-home')).toBeNull();
});

test('an invited person gets their own Home, and the reads of the owner’s never start', async () => {
  seam.observation = observed('human:account:lin', device);
  render(<HomeView continuation={null} onNavigate={() => undefined} />);
  expect(await screen.findByTestId('invited-home')).toBeTruthy();
  expect(screen.queryByTestId('owners-home')).toBeNull();
  expect(seam.ownersModel).not.toHaveBeenCalled();
});
