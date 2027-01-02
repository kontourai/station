/** @vitest-environment jsdom */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import type { HomeLaneItem } from '../../home-lane-model';
import type { WorkFacts } from '../../work-facts';
import { YourChats } from '../YourChats';

const seam = vi.hoisted(() => ({
  now: Date.now(),
  lanes: {} as Record<string, unknown>,
  facts: new Map() as Map<string, unknown>,
  continueWork: vi.fn(),
  navigate: vi.fn(),
}));
vi.mock('../../useHomeViewModel', () => ({
  useHomeViewModel: () => ({
    workItems: [],
    workFacts: seam.facts,
    continueWork: seam.continueWork,
  }),
}));
vi.mock('../../useHomeWorkLanes', () => ({
  useHomeWorkLanes: () => ({
    needsYou: [],
    running: [],
    idle: [],
    recentlyFinished: [],
    settled: [],
    now: seam.now,
    ...seam.lanes,
  }),
}));
vi.mock('../../../../contexts/ApiBaseContext', async (original) => ({
  ...(await original<typeof import('../../../../contexts/ApiBaseContext')>()),
  useApiBase: () => ({ apiBase: 'https://station.test' }),
  useHostRequestAuthorityScope: () => ({
    apiBase: 'https://station.test',
    authorityKey: 'ben',
    isCurrent: () => true,
  }),
}));
vi.mock('../../../../contexts/NavigationContext', async (original) => ({
  ...(await original<
    typeof import('../../../../contexts/NavigationContext')
  >()),
  useNavigation: () => ({ navigate: seam.navigate }),
  useNavigationActions: () => ({ navigate: seam.navigate }),
}));

afterEach(() => {
  cleanup();
  localStorage.clear();
  seam.lanes = {};
  seam.facts = new Map();
  vi.clearAllMocks();
});

const chat = (
  id: string,
  minutes: number,
  extra: Partial<HomeLaneItem> = {},
): HomeLaneItem =>
  ({
    id,
    stableId: id,
    kind: 'orchestration',
    kindLabel: 'Session',
    title: id,
    projectLabel: 'Acme Web',
    projectSlug: 'web',
    agentLabel: 'Codex',
    modelLabel: '',
    updatedAt: seam.now - minutes * 60_000,
    lifecycleLabel: 'Recent',
    orchestrationThreadId: id,
    ...extra,
  }) as HomeLaneItem;
const page = (look = 1) => (
  <QueryClientProvider client={new QueryClient()}>
    <YourChats look={look} onNavigate={vi.fn()} />
  </QueryClientProvider>
);
const titles = () =>
  screen
    .getAllByRole('listitem')
    .map((row) => row.querySelector('.need-row__title')?.textContent);

test('without a chat of their own there is nothing, not even a heading', () => {
  seam.lanes = { idle: [chat('a Task', 1, { kind: 'task' })] };
  const { container } = render(page());
  expect(container.innerHTML).toBe('');
});

test('the newest three stand there with where they are and how they stand, and lead on', () => {
  const asks = chat('Pick a colour', 2, { lifecycleLabel: 'Needs attention' });
  seam.lanes = {
    needsYou: [asks],
    running: [chat('Tidy the footer', 1, { lifecycleLabel: 'Running' })],
    idle: [chat('Opening hours', 30), chat('nightly', 3)],
    settled: [chat('An old one', 9_000)],
  };
  seam.facts = new Map([
    ['nightly', { startedByAutomation: 'nightly' } as unknown as WorkFacts],
  ]);
  render(page());
  const mine = within(screen.getByRole('region', { name: 'Your chats' }));
  expect(titles()).toEqual([
    'Tidy the footer',
    'Pick a colour',
    'Opening hours',
  ]);
  const [working, asking, idle] = mine
    .getAllByRole('listitem')
    .map((row) => row.querySelector('.need-row__detail')?.textContent);
  expect(working).toBe('Acme Web · Working');
  expect(asking).toMatch(/^Acme Web · (Question|Needs approval|Needs you)$/);
  expect(idle).toBe('Acme Web · Codex');
  expect(
    mine.getByRole('link', { name: 'Show all chats' }).getAttribute('href'),
  ).toBe('/chats');
  fireEvent.click(mine.getByRole('button', { name: /^Pick a colour/ }));
  expect(seam.continueWork).toHaveBeenCalledWith(asks);
});

test('no way to all of them where all of them stand', () => {
  seam.lanes = { idle: [chat('one', 1), chat('two', 2)] };
  render(page());
  expect(screen.queryByRole('link')).toBeNull();
});

test('rows keep their places until the next look, whatever happens in them', () => {
  seam.lanes = { idle: [chat('one', 1), chat('two', 2)] };
  const view = render(page());
  seam.lanes = { idle: [chat('two', 0), chat('three', 0), chat('one', 1)] };
  view.rerender(page());
  expect(titles()).toEqual(['one', 'two']);
  expect(screen.getByRole('link', { name: 'Show all chats' })).toBeTruthy();
  view.rerender(page(2));
  expect(titles()).toEqual(['two', 'three', 'one']);
});
