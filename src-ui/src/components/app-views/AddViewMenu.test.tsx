// @vitest-environment jsdom
import { StationHttpError } from '@kontourai/station-sdk/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { beforeEach, expect, test, vi } from 'vitest';

const station = vi.hoisted(() => ({
  hidden: [] as string[],
  updates: [] as {
    hidden: string[];
    resolve: () => void;
    reject: (error: Error) => void;
  }[],
}));
vi.mock('../../contexts/ApiBaseContext', () => ({
  useHostRequestAuthorityScope: () => ({
    apiBase: 'http://station.test',
    authorityKey: 'a',
    isCurrent: () => true,
  }),
}));
vi.mock('../../contexts/NavigationContext', async (original) => ({
  ...(await original<typeof import('../../contexts/NavigationContext')>()),
  useNavigation: () => ({ navigate: vi.fn() }),
}));
vi.mock('../../contexts/ProjectsContext', () => ({
  useScopedProjectQuery: () => ({
    data: { slug: 'trail', views: { hidden: ['notes', 'board'] } },
  }),
}));
vi.mock('@kontourai/station-sdk/client', async (original) => ({
  ...(await original<typeof import('@kontourai/station-sdk/client')>()),
  readProjectSettingsCapabilities: async () => ({ views: true }),
  getProject: async () => ({
    slug: 'trail',
    views: { hidden: [...station.hidden] },
  }),
}));
vi.mock('@kontourai/station-sdk', () => ({
  useAvailableProjectLayoutsQuery: () => ({ data: [] }),
  usePluginsQuery: () => ({ data: [] }),
  useProjectLayoutsQuery: () => ({
    isSuccess: true,
    data: [
      { slug: 'notes', name: 'Notes', type: 'notes' },
      { slug: 'board', name: 'Board', type: 'board' },
    ],
  }),
  useUpdateProjectMutation: () => ({
    mutateAsync: ({ views }: { views: { hidden: string[] } }) =>
      new Promise<void>((resolve, reject) => {
        station.updates.push({
          hidden: views.hidden,
          resolve: () => {
            station.hidden = views.hidden;
            resolve();
          },
          reject,
        });
      }),
  }),
}));

import AddViewMenu from './AddViewMenu';

const row = (name: string) =>
  screen.getByText(name).closest<HTMLElement>('.page-row')!;
const show = (name: string) =>
  within(row(name)).getByRole<HTMLButtonElement>('button', { name: 'Show' });

beforeEach(() => {
  station.hidden = ['notes', 'board'];
  station.updates = [];
});

async function open() {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <AddViewMenu
        project={{ slug: 'trail', name: 'Trail' }}
        mode="all"
        onClose={() => {}}
      />
    </QueryClientProvider>,
  );
  await waitFor(() => expect(show('Notes').disabled).toBe(false));
}

test('two views are shown side by side, and neither change is lost', async () => {
  await open();
  fireEvent.click(show('Notes'));
  await waitFor(() => expect(station.updates).toHaveLength(1));
  expect(show('Notes').disabled).toBe(true);
  // The other row is not locked. Its change waits for the first.
  expect(show('Board').disabled).toBe(false);
  fireEvent.click(show('Board'));
  await act(async () => {});
  expect(station.updates).toHaveLength(1);
  await act(async () => station.updates[0]!.resolve());
  await waitFor(() => expect(station.updates).toHaveLength(2));
  await act(async () => station.updates[1]!.resolve());
  expect(station.hidden).toEqual([]);
});

test('a refused view says why at its own row and leaves the other usable', async () => {
  await open();
  fireEvent.click(show('Notes'));
  await waitFor(() => expect(station.updates).toHaveLength(1));
  await act(async () =>
    station.updates[0]!.reject(
      new StationHttpError(403, 'Only the owner can change views', {
        persisted: false,
      }),
    ),
  );
  await waitFor(() =>
    expect(row('Notes').textContent).toContain(
      'Only the owner can change views',
    ),
  );
  expect(row('Board').textContent).not.toContain('Only the owner');
  expect(show('Notes').disabled).toBe(false);
  expect(show('Board').disabled).toBe(false);
});
