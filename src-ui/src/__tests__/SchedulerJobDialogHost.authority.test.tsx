/** @vitest-environment jsdom */
import type { EnrichedAgentProjection } from '@kontourai/station-contracts/enriched-agent';
import type { SchedulerJob } from '@kontourai/station-contracts/scheduler';
import type { useAgentsQuery } from '@kontourai/station-sdk';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { SchedulerJobDialogHost } from '../components/scheduler/SchedulerJobDialogHost';
import { bannerStore } from '../contexts/banner-store';
import { NavigationProvider } from '../contexts/NavigationContext';
import { navigationStore } from '../contexts/navigation-store';
import { schedulerJobDialogStore } from '../contexts/scheduler-job-dialog-store';

type RefetchCatalogResult = Pick<
  Awaited<ReturnType<ReturnType<typeof useAgentsQuery>['refetch']>>,
  'data'
>;

const inputs = vi.hoisted(() => ({
  agents: [] as EnrichedAgentProjection[],
  reconciling: false,
  readRevision: 0,
  authority: {
    apiBase: 'https://station-a.example',
    authorityKey: 'a',
    isCurrent: () => true,
  },
  add: vi.fn(),
  edit: vi.fn(),
  refetch: vi.fn(
    async (): Promise<RefetchCatalogResult> => ({ data: { agents: [] } }),
  ),
}));
vi.mock('@kontourai/station-sdk', () => ({
  // A host that has not advertised chat automations: the form's file run.
  useScheduledConversationTargetCapability: () => ({ data: false }),
  useSchedulerJobDisplayNameCapability: () => ({ data: true }),
  useProjectsQuery: () => ({ data: [], isSuccess: true }),
  useFeaturePreviewsQuery: () => ({ data: [] }),
  useAgentsQuery: () => ({
    data: inputs.agents,
    isSuccess: true,
    isError: false,
    isFetching: false,
    catalogState: inputs.reconciling ? 'reconciling' : undefined,
    dataUpdatedAt: inputs.readRevision,
    refetch: inputs.refetch,
  }),
}));
vi.mock('../hooks/useAutomationChat', () => ({
  automationChatId: () => undefined,
  useAutomationChat: () => ({
    slug: undefined,
    title: undefined,
    pending: false,
  }),
}));
vi.mock('../contexts/ApiBaseContext', () => ({
  useHostRequestAuthorityScope: () => inputs.authority,
}));
vi.mock('../contexts/AgentsContext', () => ({
  useAgents: () => inputs.agents,
  useAgentCatalogRead: () => ({
    loaded: true,
    settled: true,
    failed: false,
    retrying: false,
    retry: inputs.refetch,
  }),
}));
vi.mock('../hooks/useScheduler', () => ({
  useSchedulerProviders: () => ({ data: [] }),
  useAddJob: () => ({ isPending: false, mutate: inputs.add }),
  useEditJob: () => ({ isPending: false, mutate: inputs.edit }),
  usePreviewSchedule: () => ({ data: [], isLoading: false }),
  useSchedulerJobs: () => ({ data: [] }),
}));

const ready = {
  slug: 'b',
  name: 'Agent B',
  available: true,
} as EnrichedAgentProjection;
const broken = {
  slug: 'a',
  name: 'Agent A',
  available: false,
  unavailableReason: 'Connect a Model',
  unavailableFix: { kind: 'model-connection' },
} as EnrichedAgentProjection;
beforeEach(() => {
  inputs.agents = [ready];
  inputs.reconciling = false;
  inputs.readRevision = 0;
  inputs.authority = {
    apiBase: 'https://station-a.example',
    authorityKey: 'a',
    isCurrent: () => true,
  };
  inputs.add.mockReset();
  inputs.edit.mockReset();
  inputs.refetch.mockClear();
  inputs.refetch.mockImplementation(async () => ({
    data: { agents: inputs.agents },
  }));
  navigationStore.navigate('/automations', { dock: null, maximize: null });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  const request = schedulerJobDialogStore.getSnapshot();
  if (request) schedulerJobDialogStore.close(request);
  for (const banner of bannerStore.getSnapshot())
    bannerStore.dismiss(banner.id);
});

test('changing captured authority closes the mounted draft and does not reopen it', async () => {
  schedulerJobDialogStore.open({ authority: inputs.authority });
  const view = render(<SchedulerJobDialogHost />, {
    wrapper: NavigationProvider,
  });
  fireEvent.change(await screen.findByLabelText('Name'), {
    target: { value: 'private draft' },
  });
  inputs.authority = { ...inputs.authority, authorityKey: 'b' };
  view.rerender(<SchedulerJobDialogHost />);
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(schedulerJobDialogStore.getSnapshot()).toBeNull();
  inputs.authority = { ...inputs.authority, authorityKey: 'a' };
  view.rerender(<SchedulerJobDialogHost />);
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(inputs.add).not.toHaveBeenCalled();
});

test('a late save callback from the old mounted form cannot close a newer draft', async () => {
  schedulerJobDialogStore.open({
    authority: inputs.authority,
    prefill: { name: 'old', prompt: 'old instructions' },
  });
  render(<SchedulerJobDialogHost />, { wrapper: NavigationProvider });
  fireEvent.click(
    await screen.findByRole('button', { name: 'Create automation' }),
  );
  expect(inputs.add).toHaveBeenCalledOnce();
  const oldSuccess = inputs.add.mock.calls[0]?.[1].onSuccess;
  act(() =>
    schedulerJobDialogStore.open({
      authority: inputs.authority,
      prefill: { name: 'new', prompt: 'new instructions' },
    }),
  );
  // A create is a confirmed write: its success settles a promise, so each
  // callback is awaited, and the old form's late answer has fully landed
  // before the newer draft is checked.
  await act(async () => oldSuccess());
  expect(screen.getByLabelText('Name')).toHaveProperty('value', 'new');
  expect(screen.getByLabelText('What should it do?')).toHaveProperty(
    'value',
    'new instructions',
  );
  fireEvent.click(screen.getByRole('button', { name: 'Create automation' }));
  expect(inputs.add).toHaveBeenCalledTimes(2);
  await act(async () => inputs.add.mock.calls[1]?.[1].onSuccess());
  expect(screen.queryByRole('dialog')).toBeNull();
});

test('editing broken A stays in repair while ready B exists, then restores A and the draft', async () => {
  inputs.agents = [broken, ready];
  const job: SchedulerJob = {
    name: 'edit-a',
    provider: 'built-in',
    agent: 'a',
    prompt: 'retained instructions',
    schedule: { kind: 'every', everyMs: 300_000 },
    enabled: true,
  };
  schedulerJobDialogStore.open({ authority: inputs.authority, job });
  const view = render(<SchedulerJobDialogHost />, {
    wrapper: NavigationProvider,
  });
  fireEvent.change(await screen.findByLabelText('What should it do?'), {
    target: { value: 'edited instructions' },
  });
  fireEvent.click(
    await screen.findByRole('button', { name: 'Repair this agent’s setup' }),
  );
  await waitFor(() =>
    expect(navigationStore.getSnapshot().pathname).toBe('/customize/providers'),
  );
  await act(async () => {});
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(inputs.refetch).not.toHaveBeenCalled();
  inputs.agents = [{ ...broken, available: true }, ready];
  inputs.reconciling = true;
  view.rerender(<SchedulerJobDialogHost />);
  await act(async () => {});
  expect(navigationStore.getSnapshot().pathname).toBe('/customize/providers');
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(inputs.refetch).not.toHaveBeenCalled();
  inputs.reconciling = false;
  view.rerender(<SchedulerJobDialogHost />);
  await screen.findByRole('button', { name: 'Save changes' });
  expect(navigationStore.getSnapshot().pathname).toBe('/automations');
  expect(screen.getByLabelText('What should it do?')).toHaveProperty(
    'value',
    'edited instructions',
  );
  expect(screen.getByRole('button', { name: /Agent A/ })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
  expect(inputs.edit.mock.calls[0]?.[0]).toEqual({
    target: 'edit-a',
    prompt: 'edited instructions',
  });
});

test('a reconciling final read refreshes unchanged snapshots until a current catalog arrives', async () => {
  inputs.agents = [broken];
  schedulerJobDialogStore.open({
    authority: inputs.authority,
    prefill: { name: 'new-a', prompt: 'retained instructions' },
  });
  const view = render(<SchedulerJobDialogHost />, {
    wrapper: NavigationProvider,
  });
  fireEvent.click(
    await screen.findByRole('button', { name: 'Repair this agent’s setup' }),
  );
  await waitFor(() =>
    expect(navigationStore.getSnapshot().pathname).toBe('/customize/providers'),
  );
  vi.useFakeTimers();
  inputs.refetch.mockImplementationOnce(async () => {
    inputs.reconciling = true;
    inputs.readRevision++;
    return { data: { agents: inputs.agents, catalogState: 'reconciling' } };
  });
  inputs.agents = [{ ...broken, available: true }];
  view.rerender(<SchedulerJobDialogHost />);
  await act(async () => {});
  expect(screen.getByRole('alert').textContent).toContain('agent setup');
  expect(
    screen.getByRole('button', { name: 'Create automation' }),
  ).toHaveProperty('disabled', true);
  expect(screen.getByLabelText('What should it do?')).toHaveProperty(
    'value',
    'retained instructions',
  );
  expect(inputs.add).not.toHaveBeenCalled();
  inputs.refetch.mockImplementationOnce(async () => {
    inputs.readRevision++;
    view.rerender(<SchedulerJobDialogHost />);
    return { data: { agents: inputs.agents, catalogState: 'reconciling' } };
  });
  await act(async () => {
    vi.advanceTimersByTime(1000);
  });
  expect(inputs.refetch).toHaveBeenCalledTimes(2);
  expect(
    screen.getByRole('button', { name: 'Create automation' }),
  ).toHaveProperty('disabled', true);
  inputs.refetch.mockImplementationOnce(async () => {
    inputs.reconciling = false;
    inputs.readRevision++;
    view.rerender(<SchedulerJobDialogHost />);
    return { data: { agents: inputs.agents } };
  });
  await act(async () => {
    vi.advanceTimersByTime(1000);
  });
  expect(inputs.refetch).toHaveBeenCalledTimes(3);
  expect(screen.queryByRole('alert')).toBeNull();
  expect(
    screen.getByRole('button', { name: 'Create automation' }),
  ).toHaveProperty('disabled', false);
  await act(async () => {
    vi.advanceTimersByTime(60_000);
  });
  expect(inputs.refetch).toHaveBeenCalledTimes(3);
});

test('an edit cannot save while its setup destination is waiting for navigation admission', async () => {
  inputs.agents = [broken, ready];
  const job: SchedulerJob = {
    name: 'edit-pending',
    provider: 'built-in',
    agent: 'a',
    prompt: 'retained instructions',
    schedule: { kind: 'every', everyMs: 300000 },
    enabled: true,
  };
  schedulerJobDialogStore.open({ authority: inputs.authority, job });
  render(<SchedulerJobDialogHost />, { wrapper: NavigationProvider });
  const unregister = navigationStore.registerNavigationGuard(
    Symbol('hold setup'),
    () => {},
  );
  try {
    fireEvent.click(
      await screen.findByRole('button', { name: 'Repair this agent’s setup' }),
    );
    const save = screen.getByRole('button', { name: 'Save changes' });
    expect((save as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(save);
    expect(inputs.edit).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog')).toBeTruthy();
  } finally {
    unregister();
  }
});
