/**
 * @vitest-environment jsdom
 *
 * A Project's schedules say their state in the Automations words: a paused
 * schedule reads Paused (never "Off"), and a one-time schedule that has run
 * reads Done. A paused one is turned back on from its row (Project
 * schedules graduated by pausing the ones that had never run).
 */
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';

const jobs = vi.hoisted(() => ({ data: [] as unknown[] }));
const toggle = vi.hoisted(() => ({
  mutate: vi.fn(),
  isPending: false,
  variables: undefined as { target: string } | undefined,
}));

vi.mock('@kontourai/station-sdk', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useSchedulerJobs: () => ({
    data: jobs.data,
    isPending: false,
    isError: false,
    refetch: vi.fn(),
  }),
  useProjectSchedulesCapability: () => ({ data: true }),
  useToggleJob: () => toggle,
}));

import { ProjectSchedulesSection } from '../views/project-settings/ProjectSchedulesSection';

afterEach(cleanup);

describe('ProjectSchedulesSection status words', () => {
  test('paused reads Paused, a one-time schedule that ran reads Done', () => {
    const past = Date.now() - 86_400_000;
    jobs.data = [
      {
        name: 'paused-digest',
        displayName: 'Paused digest',
        provider: 'built-in',
        prompt: 'x',
        projectId: 'p1',
        enabled: false,
        schedule: { kind: 'cron', expr: '0 9 * * 1' },
      },
      {
        name: 'one-off',
        displayName: 'One-off review',
        provider: 'built-in',
        prompt: 'x',
        projectId: 'p1',
        enabled: true,
        schedule: { kind: 'at', timeMs: past },
        lastRun: new Date(past + 1_000).toISOString(),
      },
    ];
    render(
      <ProjectSchedulesSection
        projectId="p1"
        projectName="Atlas"
        held={false}
      />,
    );
    const row = (name: string) =>
      screen.getByText(name).closest('.page-row') as HTMLElement;
    expect(within(row('Paused digest')).getByText('Paused')).toBeTruthy();
    expect(within(row('One-off review')).getByText('Done')).toBeTruthy();
    expect(screen.queryByText('Off')).toBeNull();
    expect(
      within(row('Paused digest')).getByRole('button', { name: 'Turn on' }),
    ).toBeTruthy();
    expect(
      within(row('One-off review')).queryByRole('button', { name: 'Turn on' }),
    ).toBeNull();
  });

  test('Turn on resumes that schedule, and a refusal is said on its row', () => {
    toggle.mutate.mockReset();
    jobs.data = [
      {
        name: 'weekly-review',
        displayName: 'Weekly review',
        provider: 'built-in',
        prompt: 'x',
        projectId: 'p1',
        enabled: false,
        schedule: { kind: 'cron', expr: '0 9 * * 1' },
        unattendedPrincipal: { jobId: 'job-1' },
      },
    ];
    render(
      <ProjectSchedulesSection
        projectId="p1"
        projectName="Atlas"
        held={false}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Turn on' }));
    expect(toggle.mutate).toHaveBeenCalledWith(
      { target: 'weekly-review', enabled: true, jobId: 'job-1' },
      expect.anything(),
    );
    const [, { onError }] = toggle.mutate.mock.calls[0] as [
      unknown,
      { onError: (error: Error) => void },
    ];
    act(() => onError(new Error('Only the operator can change this.')));
    expect(screen.getByText('Not turned on')).toBeTruthy();
  });
});
