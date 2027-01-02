/** @vitest-environment jsdom */

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { useProjectSettingsCapabilities } from '../../../hooks/useProjectSettingsCapabilities';
import { InstalledAppActions } from '../InstalledAppActions';
import { InstalledAppViews } from '../InstalledAppViews';
import { useInstalledAppPlacements } from '../useInstalledAppPlacements';

const fixture = vi.hoisted(() => ({
  scope: {
    apiBase: 'https://station.test',
    authorityKey: 'owner',
    isCurrent: vi.fn(() => true),
  },
  personal: vi.fn(),
  layouts: vi.fn(),
  navigate: vi.fn(),
  setLayout: vi.fn(),
  projects: [
    { id: 'p1', slug: 'alpha', name: 'Alpha' },
    { id: 'p2', slug: 'beta', name: 'Beta' },
    { id: 'p3', slug: 'shared', name: 'Shared', kind: 'member-project' },
  ],
}));

vi.mock('../../../contexts/ApiBaseContext', () => ({
  useHostRequestAuthorityScope: () => fixture.scope,
}));
vi.mock('../../../contexts/NavigationContext', () => ({
  useNavigation: () => ({
    navigate: fixture.navigate,
    setLayout: fixture.setLayout,
  }),
}));
vi.mock('../../../contexts/ProjectsContext', () => ({
  useScopedProjectsQuery: () => ({ data: fixture.projects, isSuccess: true }),
}));
vi.mock('@kontourai/station-sdk', async (original) => {
  const { useQuery } = await import('@tanstack/react-query');
  return {
    ...(await original<typeof import('@kontourai/station-sdk')>()),
    usePersonalLayoutsQuery: () =>
      useQuery({ queryKey: ['me', 'layouts'], queryFn: fixture.personal }),
  };
});
vi.mock('@kontourai/station-sdk/client', async (original) => ({
  ...(await original<typeof import('@kontourai/station-sdk/client')>()),
  listProjectLayouts: fixture.layouts,
  readProjectSettingsCapabilities: async () => ({
    views: true,
    instructions: true,
  }),
}));

const app = {
  name: 'notes',
  displayName: 'Notes',
  version: '1',
  hasBundle: true,
  layout: { slug: 'notes' },
};
const mine = {
  plugin: 'notes',
  id: 'one',
  name: 'My notebook',
  slug: 'private-notes',
};
const saved = {
  plugin: 'notes',
  id: 'two',
  name: 'Team notebook',
  slug: 'team-notes',
};

function Views() {
  const { apps, projectViews, placement } = useInstalledAppPlacements(
    app,
    true,
  );
  const projectSettings = useProjectSettingsCapabilities(
    fixture.scope.apiBase,
    true,
  );
  return (
    <>
      <InstalledAppViews
        placement={{ ...placement, projectSettings }}
        projectViews={projectViews}
      />
      <InstalledAppActions
        plugin={app}
        apps={apps}
        isCurrent={placement.isCurrent}
      />
    </>
  );
}

let client: QueryClient;
beforeEach(() => {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  fixture.scope.isCurrent.mockReturnValue(true);
  fixture.personal.mockReset().mockResolvedValue([mine]);
  fixture.layouts.mockReset().mockResolvedValue([saved]);
});
afterEach(() => {
  cleanup();
  client.clear();
  vi.clearAllMocks();
});

async function chooseBeta() {
  fireEvent.click(
    screen.getByRole('button', { name: /Project views, Choose a project/ }),
  );
  const beta = await screen.findByRole('menuitemradio', { name: 'Beta' });
  expect(screen.queryByText('Shared')).toBeNull();
  fireEvent.click(beta);
}

test('only the chosen project is read and each action opens its saved slug on the current Station', async () => {
  render(
    <QueryClientProvider client={client}>
      <Views />
    </QueryClientProvider>,
  );
  const personal = await screen.findByRole('button', {
    name: 'Open My notebook',
  });
  expect(fixture.layouts).not.toHaveBeenCalled();
  fireEvent.click(personal);
  expect(fixture.navigate).toHaveBeenCalledExactlyOnceWith(
    '/boards/private-notes',
  );
  await chooseBeta();
  const view = await screen.findByRole('button', { name: 'Open in Beta' });
  expect(fixture.layouts).toHaveBeenCalledExactlyOnceWith(
    fixture.scope.apiBase,
    'beta',
    { requestScope: fixture.scope },
  );
  expect(fixture.setLayout).not.toHaveBeenCalled();
  fireEvent.click(view);
  expect(fixture.setLayout).toHaveBeenCalledExactlyOnceWith(
    'beta',
    'team-notes',
  );
  fixture.scope.isCurrent.mockReturnValue(false);
  fireEvent.click(view);
  fireEvent.click(personal);
  expect(fixture.navigate).toHaveBeenCalledTimes(1);
  expect(fixture.setLayout).toHaveBeenCalledTimes(1);
});

test('a failed refresh withdraws cached actions and each retry recovers its own views', async () => {
  render(
    <QueryClientProvider client={client}>
      <Views />
    </QueryClientProvider>,
  );
  await chooseBeta();
  await screen.findByRole('button', { name: 'Open in Beta' });
  await screen.findByRole('button', { name: 'Open My notebook' });
  fixture.personal.mockRejectedValueOnce(new Error('denied'));
  fixture.layouts.mockRejectedValueOnce(new Error('denied'));
  await act(async () => {
    await client.invalidateQueries();
  });
  await waitFor(() => expect(screen.getAllByRole('alert')).toHaveLength(2));
  expect(screen.queryByRole('button', { name: 'Open in Beta' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Open My notebook' })).toBeNull();
  expect(screen.queryByText(/No views/)).toBeNull();
  for (const alert of screen.getAllByRole('alert'))
    fireEvent.click(within(alert).getByRole('button', { name: 'Retry' }));
  await screen.findByRole('button', { name: 'Open in Beta' });
  await screen.findByRole('button', { name: 'Open My notebook' });
  expect(fixture.setLayout).not.toHaveBeenCalled();
  expect(fixture.navigate).not.toHaveBeenCalled();
});
