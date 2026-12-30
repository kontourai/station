/** @vitest-environment jsdom */

import {
  agentId,
  engineConnectionId,
} from '@kontourai/station-contracts/agent-identity';
import type { EnrichedAgentProjection } from '@kontourai/station-contracts/enriched-agent';
import { StationHttpError } from '@kontourai/station-sdk';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

const agentCatalog = vi.hoisted(() => ({
  agents: [] as EnrichedAgentProjection[],
  /** The READ's state, not the rows: `[]` means both "arriving" and "failed". */
  read: { loaded: true, settled: true, failed: false, retrying: false },
  retry: () => {},
  /** Render the REAL picker, for the cases that are about the picker. */
  useRealPicker: false,
}));

const navigate = vi.hoisted(() => vi.fn());
vi.mock('../contexts/NavigationContext', async (original) => ({
  ...(await original<typeof import('../contexts/NavigationContext')>()),
  useNavigation: () => ({ navigate }),
}));

vi.mock('../contexts/AgentsContext', () => ({
  useAgents: () => agentCatalog.agents,
  useAgentsLoaded: () => agentCatalog.read.loaded,
  useAgentCatalogRead: () => ({
    ...agentCatalog.read,
    retry: agentCatalog.retry,
  }),
}));

import { JobFormModal } from '../components/scheduler/JobFormModal';
import {
  formatSchedule,
  scheduleForJob,
  WEEKDAY_MORNING_CRON,
} from '../components/scheduler/scheduleValue';

const addMutate = vi.fn();
const editMutate = vi.fn();
const mutationState = vi.hoisted(() => ({
  addError: null as unknown,
  editError: null as unknown,
  /** Jobs the host already has, as the jobs list answers. */
  jobs: [] as { name: string; displayName?: string }[],
  refetch: undefined as undefined | (() => Promise<unknown>),
}));

/** The host's `scheduledConversationTarget` answer; `undefined` is unanswered. */
const hostCapability = vi.hoisted(() => ({
  conversationTarget: false as boolean | null | undefined,
  /** The question is on its way for the first time. */
  asking: false,
  /** How often it failed. */
  failures: 0,
  /** `schedulerJobDisplayName`; `undefined` is unanswered. */
  displayName: true as boolean | null | undefined,
}));

vi.mock('@kontourai/station-sdk', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@kontourai/station-sdk')>()),
  useScheduledConversationTargetCapability: () => ({
    data: hostCapability.conversationTarget,
    isLoading: hostCapability.asking,
    errorUpdateCount: hostCapability.failures,
  }),
  useSchedulerJobDisplayNameCapability: () => ({
    data: hostCapability.displayName,
  }),
}));

const created = vi.hoisted(() => ({ noted: vi.fn() }));
vi.mock('../components/scheduler/justCreated', () => ({
  noteJustCreated: created.noted,
}));

vi.mock('../hooks/useScheduler', () => ({
  useAddJob: () => ({
    isPending: false,
    mutate: addMutate,
    error: mutationState.addError,
  }),
  useEditJob: () => ({
    isPending: false,
    mutate: editMutate,
    error: mutationState.editError,
  }),
  usePreviewSchedule: () => ({ data: [], isLoading: false }),
  useSchedulerJobs: () => ({
    data: mutationState.jobs,
    refetch: mutationState.refetch,
  }),
}));

/**
 * The stub keeps the other cases' assertions about the FORM readable — but it
 * is also why #1536 D2 passed here while the real picker span forever, so the
 * failed-read case below renders the real one (`unmockAgentPicker`).
 */
vi.mock('../components/scheduler/AgentPicker', async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import('../components/scheduler/AgentPicker')
    >();
  return {
    ...actual,
    AgentPicker: (props: {
      value: string;
      onChange: (slug: string) => void;
    }) =>
      agentCatalog.useRealPicker ? (
        <actual.AgentPicker {...props} />
      ) : (
        <input
          aria-label="Agent"
          value={props.value}
          onChange={(event) => props.onChange(event.target.value)}
        />
      ),
  };
});

describe('JobFormModal schedule compatibility', () => {
  beforeEach(() => {
    addMutate.mockReset();
    editMutate.mockReset();
    mutationState.addError = null;
    mutationState.editError = null;
    mutationState.jobs = [];
    mutationState.refetch = undefined;
    agentCatalog.agents = [
      { slug: 'station', name: 'Station' } as EnrichedAgentProjection,
    ];
    agentCatalog.read = {
      loaded: true,
      settled: true,
      failed: false,
      retrying: false,
    };
    agentCatalog.retry = () => {};
    agentCatalog.useRealPicker = false;
    hostCapability.conversationTarget = false;
    hostCapability.asking = false;
    hostCapability.displayName = true;
  });

  test.each(['missing', 'external'])(
    'does not offer to repair another agent when an edited job names %s',
    (slug) => {
      agentCatalog.agents = [
        {
          slug: agentId('station'),
          name: 'Station',
          available: false,
          unavailableReason: 'Connect a model.',
          unavailableFix: { kind: 'model-connection' },
        },
        {
          slug: agentId('external'),
          name: 'External',
          available: true,
          execution: { agentConnectionId: engineConnectionId('codex') },
        },
      ];
      render(
        <JobFormModal
          job={{
            name: 'existing-check',
            provider: 'built-in',
            schedule: { kind: 'every', everyMs: 60_000 },
            prompt: 'Check my service',
            agent: slug,
            enabled: true,
          }}
          onClose={vi.fn()}
          onSetupAgent={vi.fn()}
        />,
      );
      expect(screen.getByLabelText('Agent')).toHaveProperty('value', slug);
      expect(
        screen.queryByRole('button', { name: 'Repair this agent’s setup' }),
      ).toBeNull();
      expect(
        screen.queryByRole('button', { name: 'Set up a scheduled-job agent' }),
      ).toBeNull();
    },
  );

  test('opens an exact-interval job without converting its schedule to text', () => {
    const job = {
      name: 'monitor-health',
      provider: 'built-in',
      schedule: { kind: 'every' as const, everyMs: 300_000 },
      prompt: 'Check service health',
      agent: 'station',
      enabled: true,
    };

    render(<JobFormModal job={job} onClose={vi.fn()} />);

    expect(
      screen
        .getByRole('button', { name: 'Exact interval' })
        .getAttribute('aria-pressed'),
    ).toBe('true');
    expect(screen.getByLabelText('Interval value')).toHaveProperty(
      'value',
      '5',
    );
    expect(screen.getByLabelText('Interval unit')).toHaveProperty(
      'value',
      'minutes',
    );

    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(editMutate).toHaveBeenCalledWith(
      { target: 'monitor-health' },
      expect.any(Object),
    );
  });

  test('submits a changed one-time schedule as the shared schedule contract', () => {
    const job = {
      name: 'wake-later',
      provider: 'built-in',
      cron: '0 9 * * *',
      prompt: 'Wake up',
      agent: 'station',
      enabled: true,
    };

    render(<JobFormModal job={job} onClose={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Once' }));
    fireEvent.change(screen.getByLabelText('Run once at'), {
      target: { value: '2030-01-02T03:04' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));

    const submitted = editMutate.mock.calls[0]?.[0];
    expect(submitted.target).toBe('wake-later');
    expect(submitted.schedule).toEqual({
      kind: 'at',
      timeMs: new Date('2030-01-02T03:04').getTime(),
      deleteAfterRun: false,
    });
  });

  test('preserves sub-minute one-time precision when another field changes', () => {
    const preciseTime = new Date('2030-01-02T03:04:56.789').getTime();
    const job = {
      name: 'wake-precisely',
      provider: 'built-in',
      schedule: {
        kind: 'at' as const,
        timeMs: preciseTime,
        deleteAfterRun: true,
      },
      prompt: 'Wake up precisely',
      agent: 'station',
      enabled: true,
    };

    render(<JobFormModal job={job} onClose={vi.fn()} />);
    fireEvent.change(screen.getByLabelText('What should it do?'), {
      target: { value: 'Wake up precisely with a status check' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));

    expect(editMutate).toHaveBeenCalledWith(
      {
        target: 'wake-precisely',
        prompt: 'Wake up precisely with a status check',
      },
      expect.any(Object),
    );
  });

  test('preserves sub-minute precision when only deletion behavior changes', () => {
    const preciseTime = new Date('2030-01-02T03:04:56.789').getTime();
    const job = {
      name: 'wake-and-keep',
      provider: 'built-in',
      schedule: {
        kind: 'at' as const,
        timeMs: preciseTime,
        deleteAfterRun: true,
      },
      prompt: 'Wake up precisely',
      agent: 'station',
      enabled: true,
    };

    render(<JobFormModal job={job} onClose={vi.fn()} />);
    fireEvent.click(
      screen.getByRole('checkbox', {
        name: 'Remove it after it runs',
      }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));

    expect(editMutate).toHaveBeenCalledWith(
      {
        target: 'wake-and-keep',
        schedule: {
          kind: 'at',
          timeMs: preciseTime,
          deleteAfterRun: false,
        },
      },
      expect.any(Object),
    );
  });

  test('offers no retries, output file, pull request watch or Run with, and editing an automation that has them keeps them unsent', () => {
    const job = {
      name: 'old-check',
      provider: 'fixture-provider',
      cron: '0 9 * * *',
      prompt: 'Observe',
      agent: 'station',
      enabled: true,
      retryCount: 3,
      retryDelaySecs: 60,
      monitor: {
        kind: 'github-pull-request' as const,
        objective: 'review-ready' as const,
        target: 'https://github.com/example/example/pull/1',
        projectId: 'fixture-project',
        agentId: 'review-agent',
        budget: { maxTurns: 2, maxTokens: 200, maxRuntimeMs: 300 },
      },
    };
    const { rerender } = render(<JobFormModal onClose={vi.fn()} />);
    for (const field of [
      'Retries',
      'Monitor type',
      'Run with',
      'Station engine, output file',
    ])
      expect(screen.queryByLabelText(field)).toBeNull();
    rerender(<JobFormModal key="edit" job={job} onClose={vi.fn()} />);
    expect(
      screen.getByRole('region', { name: 'Also set' }).textContent,
    ).toContain(
      'Retries 3 times, 60 s apart · Watches a pull request · Runs on fixture-provider',
    );
    expect(screen.getByText('review-agent')).toBeTruthy();
    expect(screen.getByText('A review Task')).toBeTruthy();
    expect(screen.queryByText('An output file')).toBeNull();
    fireEvent.change(screen.getByLabelText('What should it do?'), {
      target: { value: 'Check again' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(editMutate).toHaveBeenCalledWith(
      { target: 'old-check', prompt: 'Check again' },
      expect.any(Object),
    );
  });

  test('updates the cadence immediately and submits the same schedule', () => {
    render(<JobFormModal onClose={vi.fn()} />);
    fireEvent.change(screen.getByLabelText('What should it do?'), {
      target: { value: 'Review the service' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Every day' }));
    expect(screen.getByText(/^Every day at 8:00 AM/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Create automation' }));
    expect(addMutate.mock.calls[0]?.[0].schedule.expr).toBe('0 8 * * *');
  });

  test('legacy zero-delay retries and the file destination each have one accurate read-back', () => {
    const job = {
      name: 'legacy-check',
      provider: 'built-in',
      prompt: 'Observe',
      enabled: true,
      retryCount: 1,
    };
    render(<JobFormModal job={job} onClose={vi.fn()} />);
    expect(
      screen.getByRole('region', { name: 'Also set' }).textContent,
    ).toContain('Retries once');
    expect(screen.queryByText(/60 s apart|Saves output to a file/)).toBeNull();
    expect(screen.getByText('Retries once').className).toBe(
      'schedule__readonly-value',
    );
    expect(screen.getByText('An output file').className).toBe(
      'schedule__readonly-value',
    );
  });

  test('the Customize Agents link records the setup return only on in-place navigation', () => {
    const onSetupAgent = vi.fn();
    navigate.mockClear();
    render(<JobFormModal onClose={vi.fn()} onSetupAgent={onSetupAgent} />);
    const link = screen.getByRole('link', {
      name: 'Change in Customize › Agents',
    });
    expect(link.getAttribute('href')).toBe('/agents');
    expect(link.classList.contains('inline-link')).toBe(true);
    fireEvent.click(link, { metaKey: true });
    expect(onSetupAgent).not.toHaveBeenCalled();
    fireEvent.click(link);
    expect(onSetupAgent).toHaveBeenCalledOnce();
    expect(onSetupAgent).toHaveBeenCalledWith('/agents');
    expect(navigate).not.toHaveBeenCalled();
  });

  test('keeps fixed chat and Project destinations in the same read-only value style', () => {
    hostCapability.conversationTarget = true;
    const { rerender } = render(<JobFormModal onClose={vi.fn()} />);
    expect(screen.getByText('Its own chat').className).toBe(
      'schedule__readonly-value',
    );
    rerender(
      <JobFormModal
        key="project"
        onClose={vi.fn()}
        project={{ id: 'p', name: 'Fixture Project' }}
      />,
    );
    expect(screen.getByText('A new task in Fixture Project').className).toBe(
      'schedule__readonly-value',
    );
  });

  test('shows the selected chat agent once when it shares the engine name', () => {
    hostCapability.conversationTarget = true;
    render(
      <JobFormModal
        onClose={vi.fn()}
        prefill={{
          conversationId: 'fixture-chat',
          chatAgent: { name: 'Station', engine: 'Station' },
        }}
      />,
    );
    expect(screen.getByText('Uses this chat’s agent: Station')).toBeTruthy();
    expect(screen.queryByText(/Station · Station/)).toBeNull();
  });

  test('sends the chat edit’s captured Station and job identity with the update', () => {
    const job = {
      name: 'daily-check',
      provider: 'built-in',
      prompt: 'Check status',
      agent: 'station',
      enabled: true,
    };
    const scope = {
      apiBase: 'http://station.test',
      authorityKey: 'fixture',
      isCurrent: vi.fn(() => false),
    };
    render(
      <JobFormModal
        job={job}
        onClose={vi.fn()}
        editIdentity={{ jobId: 'captured-id', scope }}
      />,
    );
    fireEvent.change(screen.getByLabelText('What should it do?'), {
      target: { value: 'New instructions' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(editMutate).not.toHaveBeenCalled();
    scope.isCurrent.mockReturnValue(true);
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(editMutate).toHaveBeenCalledWith(
      {
        target: 'daily-check',
        prompt: 'New instructions',
        jobId: 'captured-id',
        requestScope: scope,
      },
      expect.any(Object),
    );
  });

  test('focuses instructions and presents the agent, destination, schedule and name in order', () => {
    render(<JobFormModal onClose={vi.fn()} />);
    const instructions = screen.getByLabelText('What should it do?');
    expect(document.activeElement).toBe(instructions);
    const fields = [
      instructions,
      ...['Who runs it', 'Where results go', 'When'].map((name) =>
        screen.getByRole('region', { name }),
      ),
      screen.getByLabelText('Name'),
    ];
    for (let index = 1; index < fields.length; index++)
      expect(
        fields[index - 1].compareDocumentPosition(fields[index]) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
  });

  test('Name follows the instructions until the person types, and can follow again', () => {
    render(<JobFormModal onClose={vi.fn()} />);
    const prompt = screen.getByLabelText('What should it do?');
    const name = screen.getByLabelText('Name');
    fireEvent.change(prompt, {
      target: {
        value: 'Please summarise yesterday’s merged pulls. List blocked work.',
      },
    });
    expect(name).toHaveProperty('value', 'Summarise yesterday’s merged pulls');
    fireEvent.change(name, { target: { value: 'Morning recap' } });
    fireEvent.change(prompt, { target: { value: 'Look for stale reviews' } });
    expect(name).toHaveProperty('value', 'Morning recap');
    fireEvent.change(name, { target: { value: '' } });
    expect(name).toHaveProperty('value', 'Look for stale reviews');
  });

  test.each([false, true])(
    'proposal submission preserves the exact payload or makes a plain copy (edited=%s)',
    async (edited) => {
      const record = {
        id: 'proposal-1',
        conversationId: 'fixture-chat',
        state: 'open' as const,
        createdAt: '2030-01-01T00:00:00.000Z',
        updatedAt: '2030-01-01T00:00:00.000Z',
        job: {
          displayName: 'Morning report',
          prompt: 'Report status',
          agent: 'mentioned-agent',
          target: {
            kind: 'conversation' as const,
            conversationId: 'fixture-chat',
          },
          schedule: { kind: 'every' as const, everyMs: 60000 },
        },
      };
      hostCapability.conversationTarget = true;
      const create = vi.fn().mockResolvedValue({
        output: 'created',
        name: 'morning-report',
        jobId: 'receipt-id',
      });
      const onCreated = vi.fn();
      const client = new QueryClient();
      render(
        <QueryClientProvider client={client}>
          <JobFormModal
            prefill={{
              name: record.job.displayName,
              conversationId: record.conversationId,
              schedule: record.job.schedule,
              agent: record.job.agent,
              prompt: record.job.prompt,
              chatAgent: {
                name: 'Fixture assistant',
                engine: 'Example engine',
              },
              proposal: {
                record,
                scope: {
                  apiBase: 'http://station.test',
                  authorityKey: 'fixture',
                  isCurrent: () => true,
                },
                isCurrent: () => true,
                create,
                readReceipt: vi.fn(),
                onCreated,
              },
            }}
            onClose={vi.fn()}
          />
        </QueryClientProvider>,
      );
      expect(
        screen.getByText(
          'Uses this chat’s agent: Fixture assistant · Example engine',
        ),
      ).toBeTruthy();
      if (edited) {
        fireEvent.change(screen.getByLabelText('What should it do?'), {
          target: { value: 'Report failures' },
        });
        expect(
          screen.getByText('The original proposal stays open.').className,
        ).toBe('station-dialog__subtitle');
      }
      fireEvent.click(
        screen.getByRole('button', {
          name: edited ? 'Create edited copy' : 'Create automation',
        }),
      );
      const submitted = create.mock.calls[0]?.[0];
      if (edited) {
        expect(submitted).toMatchObject({
          prompt: 'Report failures',
          target: record.job.target,
          requestKey: expect.any(String),
        });
        expect(submitted).not.toHaveProperty('proposalId');
        expect(submitted).not.toHaveProperty('agent');
      } else {
        expect(submitted).toEqual({
          ...record.job,
          proposalId: record.id,
          requestKey: expect.any(String),
        });
      }
      await waitFor(() =>
        expect(onCreated).toHaveBeenCalledWith(
          expect.objectContaining({ jobId: 'receipt-id' }),
          edited,
        ),
      );
    },
  );

  test('a project automation shows its project read only', () => {
    render(
      <JobFormModal
        project={{ id: 'sample', name: 'Sample' }}
        job={{
          name: 'check',
          provider: 'built-in',
          projectId: 'sample',
          cron: '0 8 * * *',
          prompt: 'Check',
          enabled: true,
          agent: 'station',
        }}
        onClose={vi.fn()}
      />,
    );
    expect(screen.getByText('A new task in Sample')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Its own chat' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(editMutate).toHaveBeenCalledWith(
      { target: 'check' },
      expect.any(Object),
    );
  });

  test('formats every and one-time jobs instead of leaking object coercion', () => {
    expect(
      formatSchedule(
        scheduleForJob({
          name: 'monitor',
          provider: 'built-in',
          schedule: { kind: 'every', everyMs: 7_200_000 },
          prompt: 'Observe',
          enabled: true,
        }),
      ),
    ).toBe('Every 2 hours');
    // `toLocaleString` output depends on the runner's locale and zone, so
    // assert locale-independent invariants. Mid-June keeps the year 2030 in
    // every zone.
    const once = formatSchedule({
      kind: 'at',
      timeMs: Date.UTC(2030, 5, 15, 12, 0),
    });
    expect(once).toMatch(/^Once at /);
    expect(once).toContain('2030');
    expect(once).not.toContain('Invalid Date');
    expect(once).not.toContain('[object Object]');
  });

  function submitNew(prompt = 'Duplicate') {
    fireEvent.change(screen.getByLabelText('What should it do?'), {
      target: { value: prompt },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Create automation' }));
  }

  test('a taken name reads Name taken · Use {name} 2 in danger, marks the field, and fills a free name', async () => {
    mutationState.jobs = [
      { name: 'daily-report', displayName: 'Daily report' },
      { name: 'daily-report-2', displayName: 'Daily report 2' },
    ];
    addMutate.mockImplementation((_: unknown, options: any) =>
      options.onError(
        new StationHttpError(409, "Job 'daily-report' already exists", {
          code: 'job_name_taken',
          persisted: false,
        }),
      ),
    );

    render(
      <JobFormModal
        prefill={{ name: 'Daily report', prompt: 'Duplicate' }}
        onClose={vi.fn()}
      />,
    );
    submitNew();

    const chip = await screen.findByText('Name taken');
    expect(chip.className).toContain('status-pill--negative');
    expect(
      screen.getByTitle('It said: Another automation already uses this name.'),
    ).toBeTruthy();
    const field = screen.getByLabelText('Name') as HTMLInputElement;
    expect(field.getAttribute('aria-invalid')).toBe('true');
    expect(field.getAttribute('aria-describedby')).toBe(
      'schedule-create-outcome',
    );
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    expect(screen.queryByText(/try again/i)).toBeNull();
    // The first free name among the automations loaded.
    fireEvent.click(screen.getByRole('button', { name: 'Use Daily report 3' }));
    expect(field.value).toBe('Daily report 3');
    expect(document.activeElement).toBe(field);
    expect(screen.queryByText('Name taken')).toBeNull();
    expect(field.getAttribute('aria-invalid')).toBeNull();
  });

  test("an automation for a chat with a part of somebody else's says why it was not made, and asks for no check", async () => {
    const words =
      'Somebody else started all or part of this chat, so you can’t write in it. Start a new one instead.';
    addMutate.mockImplementation((_: unknown, options: any) =>
      options.onError(
        new StationHttpError(403, words, { code: 'chat-part-somebody-elses' }),
      ),
    );
    render(
      <JobFormModal
        prefill={{ name: 'Daily report', prompt: 'Duplicate' }}
        onClose={vi.fn()}
      />,
    );
    submitNew();
    expect((await screen.findByRole('alert')).textContent).toContain(words);
    expect(screen.queryByRole('button', { name: /Retry|Check/ })).toBeNull();
    expect(screen.queryByText(/try again/i)).toBeNull();
  });

  test('focus stays in the dialog while Create is pending, and a taken name moves it to the Name field', async () => {
    let refuse: (() => void) | undefined;
    addMutate.mockImplementation((_: unknown, options: any) => {
      refuse = () =>
        options.onError(
          new StationHttpError(409, "Job 'daily-report' already exists", {
            code: 'job_name_taken',
            persisted: false,
          }),
        );
    });
    render(
      <JobFormModal
        prefill={{ name: 'Daily report', prompt: 'Duplicate' }}
        onClose={vi.fn()}
      />,
    );
    const create = screen.getByRole('button', {
      name: 'Create automation',
    }) as HTMLButtonElement;
    create.focus();
    expect(document.activeElement).toBe(create);
    fireEvent.click(create);

    // The button is unavailable while the write is pending, and keeps the
    // focus: natively disabled, it would take no keys and Escape would do
    // nothing.
    await waitFor(() =>
      expect(create.getAttribute('aria-disabled')).toBe('true'),
    );
    expect(document.activeElement).toBe(create);
    expect(create.disabled).toBe(false);
    fireEvent.click(create);
    expect(addMutate).toHaveBeenCalledTimes(1);

    act(() => refuse?.());
    const field = (await screen.findByLabelText('Name')) as HTMLInputElement;
    await waitFor(() => expect(document.activeElement).toBe(field));
    expect(field.getAttribute('aria-invalid')).toBe('true');
  });

  test('a 409 that is not Station’s own taken-name answer is not believed to be one', async () => {
    addMutate.mockImplementation((_: unknown, options: any) =>
      options.onError(new StationHttpError(409, 'Conflict')),
    );
    render(
      <JobFormModal
        prefill={{ name: 'daily-report', prompt: 'Duplicate' }}
        onClose={vi.fn()}
      />,
    );
    submitNew();
    expect(
      await screen.findByText("Couldn't confirm", undefined, { timeout: 4000 }),
    ).toBeTruthy();
    expect(screen.queryByText('Name taken')).toBeNull();
  });

  // #2708: the scheduler fetcher's refusal carries `details`; the form shows
  // the server's reason, not "Validation failed: prompt …".
  test('a validation refusal shows the server reason, not the field key', async () => {
    const { createJob } = await import('@kontourai/station-sdk/client');
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            success: false,
            error: 'Validation failed',
            details: {
              formErrors: [],
              fieldErrors: { prompt: ['A job needs a prompt.'] },
            },
            // The create route marks a refusal it made before storing.
            persisted: false,
          }),
          { status: 400, headers: { 'content-type': 'application/json' } },
        ),
      ),
    );
    const refusal = await createJob('http://localhost', {
      name: 'daily-report',
      prompt: '',
    } as never).catch((caught: unknown) => caught);
    vi.unstubAllGlobals();
    addMutate.mockImplementation((_: unknown, options: any) =>
      options.onError(refusal),
    );

    render(
      <JobFormModal
        prefill={{ name: 'daily-report', prompt: 'x' }}
        onClose={vi.fn()}
      />,
    );
    submitNew('x');

    expect((await screen.findByRole('alert')).textContent).toBe(
      'A job needs a prompt.',
    );
  });

  test('a 400 with details but no refusal marker is not believed: Couldn’t confirm, never the words or Not saved', async () => {
    addMutate.mockImplementation((_: unknown, options: any) =>
      options.onError(
        new StationHttpError(400, 'Validation failed', {
          details: { formErrors: [], fieldErrors: { prompt: ['Not mine.'] } },
        }),
      ),
    );
    render(
      <JobFormModal
        prefill={{ name: 'daily-report', prompt: 'x' }}
        onClose={vi.fn()}
      />,
    );
    submitNew('x');

    expect(
      await screen.findByText("Couldn't confirm", undefined, { timeout: 4000 }),
    ).toBeTruthy();
    expect(screen.queryByText('Not saved')).toBeNull();
    expect(screen.queryByText('Not mine.')).toBeNull();
  });

  const replaying = [
    {
      id: 'built-in',
      displayName: 'Built-in',
      capabilities: ['request-key-replay'],
    },
  ];
  const typeAndSubmit = () => {
    fireEvent.change(screen.getByLabelText('Name'), {
      target: { value: 'Daily briefing' },
    });
    submitNew('Summarize my day');
  };

  test('a create that timed out is sent again by Check under the same key, on a Station that replays keys', async () => {
    const onClose = vi.fn();
    addMutate
      .mockImplementationOnce((_: unknown, options: any) =>
        options.onError(new StationHttpError(504, 'Gateway Timeout')),
      )
      .mockImplementationOnce((_: unknown, options: any) =>
        options.onSuccess({ output: 'created', name: 'daily-briefing' }),
      );
    render(<JobFormModal onClose={onClose} providers={replaying as never} />);
    typeAndSubmit();

    expect(
      await screen.findByText("Couldn't confirm", undefined, { timeout: 4000 }),
    ).toBeTruthy();
    expect(
      screen.getByTitle("Station couldn't confirm whether it was saved."),
    ).toBeTruthy();
    expect(onClose).not.toHaveBeenCalled();
    // The form's own Create is off while the outcome is unknown.
    expect(
      (
        screen.getByRole('button', {
          name: 'Create automation',
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
    expect(addMutate).toHaveBeenCalledTimes(1);
    const firstKey = addMutate.mock.calls[0]![0].requestKey;
    expect(firstKey).toEqual(expect.any(String));

    fireEvent.click(screen.getByRole('button', { name: 'Check' }));
    await vi.waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(addMutate).toHaveBeenCalledTimes(2);
    expect(addMutate.mock.calls[1]![0].requestKey).toBe(firstKey);
  });

  test('a confirmed create marks the built-in job using the name confirmed by the Station', async () => {
    created.noted.mockClear();
    addMutate.mockImplementationOnce((_: unknown, options: any) =>
      options.onSuccess({ output: 'created', name: 'daily-briefing-2' }),
    );
    const onClose = vi.fn();
    render(
      <JobFormModal
        onClose={onClose}
        providers={
          [
            { id: 'cloud-scheduler', displayName: 'Cloud', capabilities: [] },
            { id: 'built-in', displayName: 'Built-in', capabilities: [] },
          ] as never
        }
      />,
    );
    await act(async () => typeAndSubmit());
    await vi.waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(addMutate).toHaveBeenCalledWith(
      expect.objectContaining({
        displayName: 'Daily briefing',
        provider: 'built-in',
      }),
      expect.anything(),
    );
    expect(created.noted).toHaveBeenCalledTimes(1);
    expect(created.noted).toHaveBeenCalledWith({
      provider: 'built-in',
      name: 'daily-briefing-2',
    });
  });

  test('on a Station that does not replay keys a lost create is never sent again: Check only reads, and Create stays off', async () => {
    mutationState.refetch = vi.fn(() => Promise.resolve({ isError: true }));
    addMutate.mockImplementation((_: unknown, options: any) =>
      options.onError(new StationHttpError(504, 'Gateway Timeout')),
    );
    // The built-in provider says nothing about keys: an older Station.
    render(
      <JobFormModal
        onClose={vi.fn()}
        providers={
          [
            { id: 'built-in', displayName: 'Built-in', capabilities: [] },
          ] as never
        }
      />,
    );
    typeAndSubmit();
    await screen.findByText("Couldn't confirm", undefined, { timeout: 4000 });
    fireEvent.click(screen.getByRole('button', { name: 'Check' }));
    await vi.waitFor(() =>
      expect(mutationState.refetch).toHaveBeenCalledTimes(
        // the automatic reads, then the person's Check
        4,
      ),
    );
    expect(addMutate).toHaveBeenCalledTimes(1);
    const create = await screen.findByRole('button', {
      name: 'Create automation',
    });
    expect((create as HTMLButtonElement).disabled).toBe(true);
  });

  test('an automation with the same name made just before is not taken for the unsent create', async () => {
    const onClose = vi.fn();
    mutationState.refetch = () =>
      Promise.resolve({
        isError: false,
        data: [
          {
            name: 'daily-briefing',
            displayName: 'Daily briefing',
            createdAt: new Date(Date.now() + 1000).toISOString(),
          },
        ],
      });
    addMutate.mockImplementation((_: unknown, options: any) =>
      options.onError(new StationHttpError(504, 'Gateway Timeout')),
    );
    render(<JobFormModal onClose={onClose} />);
    typeAndSubmit();
    expect(
      await screen.findByText("Couldn't confirm", undefined, { timeout: 4000 }),
    ).toBeTruthy();
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.queryByText('Saved')).toBeNull();
  });

  const pendingWords = (footer: Element) =>
    footer.textContent?.match(/(Saving|Checking|Creating|Deleting)…/g) ?? [];

  test('the chip has the footer’s first place, so the buttons stay together', async () => {
    addMutate.mockImplementation((_: unknown, options: any) =>
      options.onError(new StationHttpError(504, 'Gateway Timeout')),
    );
    render(<JobFormModal onClose={vi.fn()} />);
    typeAndSubmit();
    await screen.findByText("Couldn't confirm", undefined, { timeout: 4000 });
    const chip = document.getElementById('schedule-create-outcome')!;
    expect(chip.classList.contains('write-outcome--lead')).toBe(true);
    // That place is there before the chip is, so nothing moves for it.
    const footer = chip.closest('.station-dialog__footer')!;
    expect(chip.parentElement).toBe(footer.firstElementChild);
  });

  test('a create that is pending is said once, by the chip: the button keeps its label, off and busy', async () => {
    addMutate.mockImplementation(() => undefined);
    render(<JobFormModal onClose={vi.fn()} />);
    typeAndSubmit();
    await screen.findByText('Saving…');
    const footer = document.querySelector('.station-dialog__footer')!;
    expect(pendingWords(footer)).toEqual(['Saving…']);
    const button = screen.getByRole('button', {
      name: 'Create automation',
    }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(button.getAttribute('aria-busy')).toBe('true');
    expect(button.querySelector('.button__spinner')).toBeNull();
  });

  test('while Station reads to learn whether it landed it is Checking… once, and the button still says Create automation', async () => {
    addMutate.mockImplementation((_: unknown, options: any) =>
      options.onError(new StationHttpError(504, 'Gateway Timeout')),
    );
    // The read that learns whether the create landed never answers.
    mutationState.refetch = () => new Promise(() => undefined);
    render(<JobFormModal onClose={vi.fn()} />);
    typeAndSubmit();
    const footer = document.querySelector(
      '.station-dialog__footer',
    ) as HTMLElement;
    await vi.waitFor(() => expect(pendingWords(footer)).toEqual(['Checking…']));
    expect(
      screen.getByRole('button', { name: 'Create automation' }),
    ).toBeTruthy();
  });

  test('a different request under a used key is refused by Station and reads Not saved', async () => {
    addMutate.mockImplementation((_: unknown, options: any) =>
      options.onError(
        new StationHttpError(409, 'That request key was already used', {
          code: 'request_key_reused',
          persisted: false,
        }),
      ),
    );
    render(<JobFormModal onClose={vi.fn()} providers={replaying as never} />);
    typeAndSubmit();
    expect(await screen.findByText('Not saved')).toBeTruthy();
    expect(screen.queryByText('Name taken')).toBeNull();
  });

  test('editing the form after a refusal is a new submission with its own key', async () => {
    addMutate.mockImplementation((_: unknown, options: any) =>
      options.onError(
        new StationHttpError(400, 'Validation failed', {
          persisted: false,
          details: { formErrors: [], fieldErrors: {} },
        }),
      ),
    );
    render(<JobFormModal onClose={vi.fn()} providers={replaying as never} />);
    typeAndSubmit();
    await screen.findByText('Not saved');
    const firstKey = addMutate.mock.calls[0]![0].requestKey;
    fireEvent.change(screen.getByLabelText('What should it do?'), {
      target: { value: 'Summarize my week' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Create automation' }));
    await vi.waitFor(() => expect(addMutate).toHaveBeenCalledTimes(2));
    expect(addMutate.mock.calls[1]![0].requestKey).not.toBe(firstKey);
  });

  test('defaults a new job to weekdays 8:00 AM local, not every minute', () => {
    render(<JobFormModal onClose={vi.fn()} />);

    fireEvent.change(screen.getByLabelText('Name'), {
      target: { value: 'daily-briefing' },
    });
    fireEvent.change(screen.getByLabelText('What should it do?'), {
      target: { value: 'Summarize my day' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Create automation' }));

    const submitted = addMutate.mock.calls[0]?.[0];
    // #1536 L1: sent as a SCHEDULE, because a bare `cron` string cannot carry
    // the zone the local expression depends on.
    expect(submitted.schedule).toMatchObject({
      kind: 'cron',
      expr: WEEKDAY_MORNING_CRON,
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    });
    expect(submitted.cron).toBeUndefined();
    expect(submitted.schedule.expr).not.toBe('* * * * *');
  });

  test('refuses a new job whose only agent cannot run it', () => {
    agentCatalog.agents = [
      {
        slug: 'claude',
        name: 'Claude Code',
        available: true,
        execution: { agentConnectionId: 'claude' },
      } as EnrichedAgentProjection,
    ];

    render(<JobFormModal onClose={vi.fn()} />);
    expect(
      screen.queryByText(
        "File-output runs use Station's own engine, so Agents bound to an external engine are not listed.",
      ),
    ).toBeNull();
    fireEvent.change(screen.getByLabelText('Name'), {
      target: { value: 'doomed-job' },
    });
    fireEvent.change(screen.getByLabelText('What should it do?'), {
      target: { value: 'Never runs' },
    });

    const submit = screen.getByRole('button', { name: 'Create automation' });
    expect((submit as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(submit);
    expect(addMutate).not.toHaveBeenCalled();
  });

  test('refuses a new job with no instructions', () => {
    render(<JobFormModal onClose={vi.fn()} />);
    fireEvent.change(screen.getByLabelText('Name'), {
      target: { value: 'empty-job' },
    });

    expect(
      (
        screen.getByRole('button', {
          name: 'Create automation',
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
  });

  test('explains why Create is disabled and removes the hint when ready', () => {
    render(<JobFormModal onClose={vi.fn()} />);
    const submit = screen.getByRole('button', { name: 'Create automation' });
    const reason = () =>
      document.getElementById(submit.getAttribute('aria-describedby') ?? '')
        ?.textContent;

    expect(submit).toHaveProperty('disabled', true);
    expect(reason()).toBe('Add instructions');

    fireEvent.change(screen.getByLabelText('What should it do?'), {
      target: { value: 'Summarize my day' },
    });
    expect(submit).toHaveProperty('disabled', false);
    expect(reason()).toBeUndefined();
  });

  test('a blank or pasted cron hour cannot move the weekday into the month or save a different rule', () => {
    editMutate.mockClear();
    const schedule = {
      kind: 'cron' as const,
      expr: '0 8 * * 1-5',
      timezone: 'America/Denver',
    };
    render(
      <JobFormModal
        job={{
          name: 'weekdays',
          provider: 'built-in',
          schedule,
          prompt: 'Summarize',
          agent: 'station',
          enabled: true,
        }}
        onClose={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Custom' }));
    const save = screen.getByRole('button', { name: 'Save changes' });
    const hour = () => screen.getByLabelText('hour');
    for (const value of ['', '9 10']) {
      fireEvent.change(hour(), { target: { value } });
      expect(hour()).toHaveProperty('value', value);
      expect(hour().getAttribute('aria-invalid')).toBe('true');
      expect(screen.getByLabelText('month')).toHaveProperty('value', '*');
      expect(screen.getByLabelText('weekday')).toHaveProperty('value', '1-5');
      expect(save).toHaveProperty('disabled', true);
      fireEvent.click(save);
      expect(editMutate).not.toHaveBeenCalled();
    }
    fireEvent.click(screen.getByRole('button', { name: 'Exact interval' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cron' }));
    expect(hour()).toHaveProperty('value', '9 10');
    expect(save).toHaveProperty('disabled', true);
    fireEvent.change(hour(), { target: { value: '9' } });
    fireEvent.click(save);
    expect(editMutate).toHaveBeenCalledTimes(1);
    expect(editMutate.mock.calls[0][0].schedule).toEqual({
      ...schedule,
      expr: '0 9 * * 1-5',
    });
  });

  test('switching an existing custom cron to Weekdays uses the weekday default in its zone', () => {
    editMutate.mockClear();
    render(
      <JobFormModal
        job={{
          name: 'monthly',
          provider: 'built-in',
          schedule: {
            kind: 'cron',
            expr: '5 3 1 * *',
            timezone: 'America/Denver',
          },
          prompt: 'Summarize',
          agent: 'station',
          enabled: true,
        }}
        onClose={vi.fn()}
      />,
    );
    expect(
      screen
        .getByRole('button', { name: 'Custom' })
        .getAttribute('aria-pressed'),
    ).toBe('true');

    fireEvent.click(screen.getByRole('button', { name: 'Weekdays' }));
    expect(screen.getByLabelText('Time in America/Denver')).toHaveProperty(
      'value',
      '8:00 AM',
    );
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(editMutate.mock.calls[0]?.[0].schedule).toEqual({
      kind: 'cron',
      expr: '0 8 * * 1-5',
      timezone: 'America/Denver',
    });
  });

  test('refuses a blank name', () => {
    render(<JobFormModal onClose={vi.fn()} />);
    fireEvent.change(screen.getByLabelText('Name'), {
      target: { value: '   ' },
    });
    fireEvent.change(screen.getByLabelText('What should it do?'), {
      target: { value: 'Summarize my day' },
    });
    const submit = screen.getByRole('button', { name: 'Create automation' });
    expect(submit).toHaveProperty('disabled', true);
    fireEvent.click(submit);
    expect(addMutate).not.toHaveBeenCalled();
  });

  test('saves a plain-words name as the display name and leaves the slug to the host', () => {
    mutationState.jobs = [{ name: 'daily-briefing' }];
    render(<JobFormModal onClose={vi.fn()} />);
    fireEvent.change(screen.getByLabelText('Name'), {
      target: { value: ' Daily briefing ' },
    });
    fireEvent.change(screen.getByLabelText('What should it do?'), {
      target: { value: 'Summarize my day' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Create automation' }));

    // The host sees every job, so it picks the unused slug.
    const submitted = addMutate.mock.calls[0]?.[0];
    expect(submitted).toMatchObject({ displayName: 'Daily briefing' });
    expect(submitted).not.toHaveProperty('name');
  });

  test.each([
    ['Daily briefing', 'daily-briefing-2'],
    ['Café crème', 'cafe-creme'],
    // ß has no compatibility decomposition, so it is a word break rather
    // than a locale-specific spelling; the slug is hidden and only has to
    // be valid and unused.
    ['Straße', 'stra-e'],
  ])(
    'on a host without display names, "%s" is sent with the slug %s',
    (typed, slug) => {
      hostCapability.displayName = false;
      mutationState.jobs = [{ name: 'daily-briefing' }];
      render(<JobFormModal onClose={vi.fn()} />);
      fireEvent.change(screen.getByLabelText('Name'), {
        target: { value: typed },
      });
      fireEvent.change(screen.getByLabelText('What should it do?'), {
        target: { value: 'Summarize my day' },
      });
      fireEvent.click(
        screen.getByRole('button', { name: 'Create automation' }),
      );

      expect(addMutate.mock.calls[0]?.[0]).toMatchObject({
        name: slug,
        displayName: typed,
      });
    },
  );

  test('"Once" defaults to tomorrow at 9:00 AM and keeps the automation', () => {
    render(<JobFormModal onClose={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Once' }));

    const tomorrow = new Date();
    tomorrow.setDate(tomorrow.getDate() + 1);
    tomorrow.setHours(9, 0, 0, 0);
    const runAt = screen.getByLabelText('Run once at') as HTMLInputElement;
    expect(new Date(runAt.value).getTime()).toBe(tomorrow.getTime());
    expect(runAt.value.endsWith('T09:00')).toBe(true);
    const remove = screen.getByRole('checkbox', {
      name: 'Remove it after it runs',
    }) as HTMLInputElement;
    expect(remove.checked).toBe(false);

    fireEvent.change(screen.getByLabelText('Name'), {
      target: { value: 'Renew the certificate' },
    });
    fireEvent.change(screen.getByLabelText('What should it do?'), {
      target: { value: 'Renew it' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Create automation' }));
    expect(addMutate.mock.calls[0]?.[0].schedule).toEqual({
      kind: 'at',
      timeMs: tomorrow.getTime(),
      deleteAfterRun: false,
    });
  });

  test('Edit has a Name field that renames the automation and keeps its slug', () => {
    render(
      <JobFormModal
        job={{
          name: 'repo-digest',
          displayName: 'Repo digest',
          provider: 'built-in',
          cron: '0 9 * * *',
          prompt: 'Summarize',
          agent: 'station',
          enabled: true,
        }}
        onClose={vi.fn()}
      />,
    );
    expect(
      screen.getByRole('dialog', { name: 'Edit Repo digest' }),
    ).toBeTruthy();
    const name = screen.getByLabelText('Name') as HTMLInputElement;
    expect(name.value).toBe('Repo digest');
    expect(name.readOnly).toBe(false);
    expect(name.getAttribute('aria-describedby')).toBeNull();
    fireEvent.change(name, { target: { value: 'Morning repo digest' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));

    expect(editMutate).toHaveBeenCalledWith(
      { target: 'repo-digest', displayName: 'Morning repo digest' },
      expect.any(Object),
    );
  });

  test('Edit says why the name is read-only on a host that cannot rename', () => {
    hostCapability.displayName = false;
    render(
      <JobFormModal
        job={{
          name: 'older-host-job',
          provider: 'built-in',
          cron: '0 9 * * *',
          prompt: 'Summarize',
          agent: 'station',
          enabled: true,
        }}
        onClose={vi.fn()}
      />,
    );
    const name = screen.getByLabelText('Name') as HTMLInputElement;
    expect(name.readOnly).toBe(true);
    expect(name.getAttribute('aria-describedby')).toBe('schedule-name-locked');
    expect(
      screen.getByText('Renaming needs a newer version of this Station.'),
    ).toBeTruthy();
    fireEvent.change(screen.getByLabelText('What should it do?'), {
      target: { value: 'Summarize more' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(editMutate).toHaveBeenCalledWith(
      { target: 'older-host-job', prompt: 'Summarize more' },
      expect.any(Object),
    );
  });

  test('Edit keeps the name read-only without a reason when the host has not answered', () => {
    hostCapability.displayName = null;
    render(
      <JobFormModal
        job={{
          name: 'unknown-host-job',
          provider: 'built-in',
          cron: '0 9 * * *',
          prompt: 'Summarize',
          agent: 'station',
          enabled: true,
        }}
        onClose={vi.fn()}
      />,
    );
    const name = screen.getByLabelText('Name') as HTMLInputElement;
    expect(name.readOnly).toBe(true);
    expect(name.getAttribute('aria-describedby')).toBeNull();
    expect(
      screen.queryByText('Renaming needs a newer version of this Station.'),
    ).toBeNull();
  });

  test('an older host’s 409 without a code is not believed to be a taken name', async () => {
    hostCapability.displayName = false;
    addMutate.mockImplementation((_: unknown, options: any) =>
      options.onError(
        new StationHttpError(409, "Job 'daily-report' already exists"),
      ),
    );
    render(
      <JobFormModal
        prefill={{ name: 'daily-report', prompt: 'Duplicate' }}
        onClose={vi.fn()}
      />,
    );
    submitNew();
    expect(
      await screen.findByText("Couldn't confirm", undefined, { timeout: 4000 }),
    ).toBeTruthy();
    expect(screen.queryByText('Name taken')).toBeNull();
  });

  test('Edit explains an empty name instead of only disabling Save', () => {
    render(
      <JobFormModal
        job={{
          name: 'repo-digest',
          displayName: 'Repo digest',
          provider: 'built-in',
          cron: '0 9 * * *',
          prompt: 'Summarize',
          agent: 'station',
          enabled: true,
        }}
        onClose={vi.fn()}
      />,
    );
    const name = screen.getByLabelText('Name') as HTMLInputElement;
    expect(name.getAttribute('aria-invalid')).toBeNull();
    fireEvent.change(name, { target: { value: '   ' } });

    expect(name.getAttribute('aria-invalid')).toBe('true');
    const error = document.getElementById(
      name.getAttribute('aria-describedby') ?? '',
    );
    expect(error?.textContent).toBe('Give the automation a name.');
    expect(
      (
        screen.getByRole('button', {
          name: 'Save changes',
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
  });

  test('Edit shows a job with no display name by its slug and sends no rename', () => {
    render(
      <JobFormModal
        job={{
          name: 'older-job',
          provider: 'built-in',
          cron: '0 9 * * *',
          prompt: 'Summarize',
          agent: 'station',
          enabled: true,
        }}
        onClose={vi.fn()}
      />,
    );
    expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe(
      'older-job',
    );
    fireEvent.change(screen.getByLabelText('What should it do?'), {
      target: { value: 'Summarize more' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(editMutate).toHaveBeenCalledWith(
      { target: 'older-job', prompt: 'Summarize more' },
      expect.any(Object),
    );
  });

  test('cannot submit the previous schedule after all weekdays are deselected', () => {
    render(
      <JobFormModal
        prefill={{ name: 'briefing', prompt: 'Summarize' }}
        onClose={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Weekly' }));
    for (const day of [
      'Monday',
      'Tuesday',
      'Wednesday',
      'Thursday',
      'Friday',
    ]) {
      fireEvent.click(screen.getByRole('button', { name: day }));
    }
    const submit = screen.getByRole('button', { name: 'Create automation' });
    expect(submit).toHaveProperty('disabled', true);
    fireEvent.click(submit);
    expect(addMutate).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Monday' }));
    expect(submit).toHaveProperty('disabled', false);
    fireEvent.click(submit);
    expect(addMutate.mock.calls[0]?.[0].schedule.expr).toBe('0 8 * * 1');
  });

  test('an empty catalog offers setup guidance instead of blaming a default agent ID', () => {
    agentCatalog.agents = [];
    const setup = vi.fn();
    render(<JobFormModal onClose={vi.fn()} onSetupAgent={setup} />);
    fireEvent.click(
      screen.getByRole('button', { name: 'Set up a scheduled-job agent' }),
    );
    expect(setup).toHaveBeenCalledOnce();
    expect(addMutate).not.toHaveBeenCalled();
    expect(
      screen.getByText(
        "Automations need an agent that runs on Station's engine.",
      ),
    ).toBeTruthy();
    expect(screen.queryByText(/No Agent named/)).toBeNull();
  });

  // A host that runs chat automations accepts any engine, so the setup
  // guidance must not claim Station's engine is required there.
  test('with chat automations available, setup guidance names readiness, not an engine', () => {
    hostCapability.conversationTarget = true;
    try {
      agentCatalog.agents = [];
      render(<JobFormModal onClose={vi.fn()} onSetupAgent={vi.fn()} />);
      expect(
        screen.getByText('Automations need an agent that is set up and ready.'),
      ).toBeTruthy();
      expect(screen.queryByText(/Station's engine/)).toBeNull();
    } finally {
      hostCapability.conversationTarget = false;
    }
  });

  test('adopts a runnable agent as the default instead of the station literal', () => {
    agentCatalog.agents = [
      {
        slug: 'station',
        name: 'Station',
        available: false,
        unavailableReason: 'No model resolves yet.',
      } as EnrichedAgentProjection,
      { slug: 'reviewer', name: 'Reviewer' } as EnrichedAgentProjection,
    ];

    render(<JobFormModal onClose={vi.fn()} />);

    expect(screen.getByLabelText('Agent')).toHaveProperty('value', 'reviewer');
  });

  /**
   * #1536 H1-2: `useAgents()` is `[]` while the catalog is arriving AND when it
   * failed, so a cold-open Add Job derived "No Agent named 'station'." from an
   * unanswered read and refused to submit — permanently once `/api/agents` had
   * failed, since the app's query defaults are `retry: 1` with no refetch. A
   * message blaming a missing Agent sends the reader to fix the wrong thing.
   */
  describe('an unanswered Agent catalog', () => {
    test('names no missing Agent, and leaves it to the picker to say it is loading', () => {
      agentCatalog.agents = [];
      agentCatalog.read = {
        loaded: false,
        settled: false,
        failed: false,
        retrying: false,
      };

      render(<JobFormModal onClose={vi.fn()} />);

      // The picker (a stand-in here, see AgentPicker.scheduler.test.tsx) says
      // it, once: a second placeholder below it went away with a jump.
      expect(screen.queryByLabelText('Loading agents')).toBeNull();
      expect(screen.queryByText(/No Agent named/)).toBeNull();
    });

    test('does not refuse a new job on a runnability nobody has computed', () => {
      agentCatalog.agents = [];
      agentCatalog.read = {
        loaded: false,
        settled: false,
        failed: false,
        retrying: false,
      };

      render(<JobFormModal onClose={vi.fn()} />);
      fireEvent.change(screen.getByLabelText('Name'), {
        target: { value: 'cold-open' },
      });
      fireEvent.change(screen.getByLabelText('What should it do?'), {
        target: { value: 'Do the thing' },
      });

      expect(
        (
          screen.getByRole('button', {
            name: 'Create automation',
          }) as HTMLButtonElement
        ).disabled,
      ).toBe(false);
    });

    test('names the failed READ, with its retry, when the catalog answered with an error', () => {
      const retry = vi.fn();
      agentCatalog.agents = [];
      agentCatalog.read = {
        loaded: false,
        settled: true,
        failed: true,
        retrying: false,
      };
      agentCatalog.retry = retry;
      // #1536 D2: the REAL picker. With the stub in its place this case passed
      // while the picker itself showed "Loading agents" forever beside this
      // very error — the defect the review found.
      agentCatalog.useRealPicker = true;

      render(<JobFormModal onClose={vi.fn()} />);

      const error = screen.getByText(/Couldn't load the Agent catalog/);
      expect(error).toBeTruthy();
      // #1536 R5: the picker's disabled trigger describes itself by this id, so
      // the id has to be here — a dangling `aria-describedby` announces nothing.
      expect(error.getAttribute('id')).toBe('schedule-agent-catalog-error');
      expect(screen.queryByText(/No Agent named/)).toBeNull();
      expect(screen.queryByLabelText('Loading agents')).toBeNull();
      expect(screen.queryByText('No runnable agents')).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
      expect(retry).toHaveBeenCalledTimes(1);
    });

    test('says the retry is in flight instead of inviting a second click', () => {
      // #1536 D7.
      agentCatalog.agents = [];
      agentCatalog.read = {
        loaded: false,
        settled: true,
        failed: true,
        retrying: true,
      };

      render(<JobFormModal onClose={vi.fn()} />);

      const retrying = screen.getByRole('button', { name: 'Retrying…' });
      expect((retrying as HTMLButtonElement).disabled).toBe(true);
      expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    });

    test('still refuses a new job once the catalog HAS answered and the agent cannot run', () => {
      // The guard must not swallow the real refusal it was narrowed around.
      agentCatalog.agents = [
        {
          slug: 'claude',
          name: 'Claude Code',
          available: true,
          execution: { agentConnectionId: 'claude' },
        } as EnrichedAgentProjection,
      ];

      render(<JobFormModal onClose={vi.fn()} />);
      fireEvent.change(screen.getByLabelText('Name'), {
        target: { value: 'doomed' },
      });
      fireEvent.change(screen.getByLabelText('What should it do?'), {
        target: { value: 'Never runs' },
      });

      expect(
        (
          screen.getByRole('button', {
            name: 'Create automation',
          }) as HTMLButtonElement
        ).disabled,
      ).toBe(true);
    });
  });
});

/**
 * #1536 R4/R5/R6/R7 — the zone the form holds, and how it says so.
 */
/** The schedule summary line, which ends in the zone it is evaluated in. */
const summaryInZone = (zone: string) => (text: string) =>
  text.endsWith(` · ${zone}`);

describe('the Calendar field states the zone it will be evaluated in', () => {
  test("mints the reader's zone when switching an interval job to Calendar", () => {
    // #1536 R4: `cronTimezone` read `initialSchedule` alone, so an `every` job
    // switched to the Calendar tab produced an expression with NO zone — saved,
    // previewed and labelled as UTC despite the reader typing a local hour.
    render(
      <JobFormModal
        job={{
          name: 'monitor-health',
          provider: 'built-in',
          schedule: { kind: 'every' as const, everyMs: 300_000 },
          prompt: 'Check service health',
          agent: 'station',
          enabled: true,
        }}
        onClose={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Weekdays' }));

    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    expect(screen.getByLabelText(`Time in ${zone}`)).toBeTruthy();
    expect(screen.getAllByText(summaryInZone(zone))).toHaveLength(1);
  });

  test("keeps an edited job's own zone rather than substituting the reader's", () => {
    render(
      <JobFormModal
        job={{
          name: 'briefing',
          provider: 'built-in',
          schedule: {
            kind: 'cron' as const,
            expr: '0 8 * * 1-5',
            timezone: 'Australia/Brisbane',
          },
          prompt: 'Summarize',
          agent: 'station',
          enabled: true,
        }}
        onClose={vi.fn()}
      />,
    );

    expect(screen.getByLabelText('Time in Australia/Brisbane')).toBeTruthy();
  });

  test('the cron editor names the schedule zone once in the summary', () => {
    render(
      <JobFormModal
        job={{
          name: 'briefing',
          provider: 'built-in',
          schedule: {
            kind: 'cron' as const,
            expr: '0 8 * * 1-5',
            timezone: 'Australia/Brisbane',
          },
          prompt: 'Summarize',
          agent: 'station',
          enabled: true,
        }}
        onClose={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Custom' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cron' }));

    // The zone is named once, in the summary; no second line repeats it, and
    // none of the editor reads in UTC.
    expect(screen.queryByText(/Times are in/)).toBeNull();
    expect(
      screen.getAllByText(summaryInZone('Australia/Brisbane')),
    ).toHaveLength(1);
    expect(screen.queryByText(/UTC/)).toBeNull();
  });

  test.each(['Australia/Brisbane', undefined])(
    'edits calendar wall time in the job zone (%s), regardless of the browser offset',
    (timezone) => {
      editMutate.mockClear();
      const offset = vi
        .spyOn(Date.prototype, 'getTimezoneOffset')
        .mockReturnValue(420);
      try {
        render(
          <JobFormModal
            job={{
              name: 'briefing',
              provider: 'built-in',
              schedule: {
                kind: 'cron',
                expr: '0 8 * * 1-5',
                ...(timezone ? { timezone } : {}),
              },
              prompt: 'Summarize',
              agent: 'station',
              enabled: true,
            }}
            onClose={vi.fn()}
          />,
        );
        const time = screen.getByLabelText(`Time in ${timezone ?? 'UTC'}`);
        expect(time).toHaveProperty('value', '8:00 AM');
        fireEvent.change(time, { target: { value: '9:30' } });
        fireEvent.blur(time);
        fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
        expect(editMutate.mock.calls[0]?.[0].schedule).toEqual({
          kind: 'cron',
          expr: '30 9 * * 1-5',
          ...(timezone ? { timezone } : {}),
        });
        expect(screen.queryByText(/stores UTC schedules/)).toBeNull();
      } finally {
        offset.mockRestore();
      }
    },
  );

  test('names the IANA zone, never a short abbreviation, in the panel text', () => {
    // #1536 R6: one vocabulary. The abbreviation belongs only to the instant
    // list, where it labels a moment in the reader's own zone.
    render(
      <JobFormModal
        job={{
          name: 'briefing',
          provider: 'built-in',
          schedule: {
            kind: 'cron' as const,
            expr: '0 8 * * 1-5',
            timezone: 'America/Denver',
          },
          prompt: 'Summarize',
          agent: 'station',
          enabled: true,
        }}
        onClose={vi.fn()}
      />,
    );

    const label = screen.getByText(summaryInZone('America/Denver'));
    expect(label.textContent).not.toMatch(/\bM[SD]T\b/);
  });
});

/**
 * #1536 S1 — the catalog-failure message and the reference to it, for BOTH Agent
 * fields. It used to live inside the non-monitor branch only, so a monitor job
 * with a failed read got no account of it at all and its trigger described
 * itself by an id that was not on the page.
 */
describe('a failed Agent catalog is reported once, for whichever field is shown', () => {
  const monitorJob = {
    name: 'pr-monitor',
    provider: 'built-in',
    cron: '0 9 * * *',
    prompt: 'Observe',
    agent: 'station',
    enabled: true,
    monitor: {
      kind: 'github-pull-request' as const,
      objective: 'review-ready' as const,
      target: 'https://github.com/kontourai/station/pull/4210',
      projectId: 'station',
      agentId: 'station',
      budget: { maxTurns: 2, maxTokens: 200, maxRuntimeMs: 300 },
    },
  };

  function failedCatalog() {
    agentCatalog.agents = [];
    agentCatalog.read = {
      loaded: false,
      settled: true,
      failed: true,
      retrying: false,
    };
    agentCatalog.useRealPicker = true;
  }

  test('states the failure ONCE, not once per Agent field', () => {
    failedCatalog();
    render(<JobFormModal job={monitorJob} onClose={vi.fn()} />);

    expect(screen.getAllByText(/Couldn't load the Agent catalog/)).toHaveLength(
      1,
    );
  });

  test('describes nothing when the catalog did not fail', () => {
    // A description that survives its subject is the dangling reference facing
    // the other way.
    agentCatalog.agents = [];
    agentCatalog.read = {
      loaded: false,
      settled: false,
      failed: false,
      retrying: false,
    };
    agentCatalog.useRealPicker = true;

    render(<JobFormModal job={monitorJob} onClose={vi.fn()} />);

    expect(screen.queryByText(/Couldn't load the Agent catalog/)).toBeNull();
    expect(
      document.querySelector(
        '[aria-describedby="schedule-agent-catalog-error"]',
      ),
    ).toBeNull();
  });
});

/**
 * An automation that runs in a chat reaches any engine through the chat's
 * inbox, but only on a host that advertises `scheduledConversationTarget`.
 * Without it the form stays the Station-engine file run, which refuses an
 * external-engine Agent.
 */
describe('Run in: external engines only where the host runs chat automations', () => {
  const external = {
    slug: 'claude',
    name: 'Claude Code',
    available: true,
    execution: { agentConnectionId: 'claude' },
  } as EnrichedAgentProjection;

  beforeEach(() => {
    addMutate.mockReset();
    agentCatalog.agents = [external];
    agentCatalog.read = {
      loaded: true,
      settled: true,
      failed: false,
      retrying: false,
    };
    agentCatalog.useRealPicker = false;
  });

  const fill = () => {
    fireEvent.change(screen.getByLabelText('Name'), {
      target: { value: 'repo-digest' },
    });
    fireEvent.change(screen.getByLabelText('What should it do?'), {
      target: { value: 'Summarize the repo' },
    });
  };

  test.each([false, null, undefined])(
    'a host answering %s keeps the file run and refuses the external Agent',
    (answer) => {
      hostCapability.conversationTarget = answer;
      render(<JobFormModal onClose={vi.fn()} />);
      expect(screen.queryByLabelText('Run in')).toBeNull();
      fill();
      const submit = screen.getByRole('button', { name: 'Create automation' });
      expect((submit as HTMLButtonElement).disabled).toBe(true);
    },
  );

  describe('while Station has not said yet whether it runs chats', () => {
    beforeEach(() => {
      hostCapability.conversationTarget = undefined;
      hostCapability.asking = true;
      agentCatalog.agents = [
        { slug: 'station', name: 'Station' } as EnrichedAgentProjection,
      ];
    });
    afterEach(() => {
      hostCapability.conversationTarget = false;
      hostCapability.asking = false;
      hostCapability.failures = 0;
    });
    const create = () =>
      screen.getByRole<HTMLButtonElement>('button', {
        name: 'Create automation',
      });

    test.each([
      {
        answer: 'yes',
        arrives: { conversationTarget: true, asking: false },
        shows: 'Its own chat',
        stores: { target: { kind: 'dedicated', agent: 'station' } },
      },
      {
        answer: 'no',
        arrives: { conversationTarget: false, asking: false },
        shows: 'An output file',
        stores: { agent: 'station' },
      },
      {
        // A read that could not reach Station answers `null`, not an error.
        answer: 'a failure',
        arrives: { conversationTarget: null, asking: false },
        shows: 'An output file',
        stores: { agent: 'station' },
      },
    ])(
      'a late answer, $answer: Create waits for it, and what the form shows is stored',
      ({ arrives, shows, stores }) => {
        const { rerender } = render(<JobFormModal onClose={vi.fn()} />);
        // Everything else can be filled in meanwhile.
        fill();
        expect(create().disabled).toBe(true);
        fireEvent.click(create());
        expect(addMutate).not.toHaveBeenCalled();
        expect(screen.getByLabelText('Loading where results go')).toBeTruthy();
        expect(screen.queryByText('An output file')).toBeNull();
        expect(screen.queryByText('Its own chat')).toBeNull();

        Object.assign(hostCapability, arrives);
        rerender(<JobFormModal onClose={vi.fn()} />);
        expect(screen.getByText(shows)).toBeTruthy();
        expect(create().disabled).toBe(false);
        fireEvent.click(create());
        const [body] = addMutate.mock.calls[0]!;
        expect(body).toMatchObject({
          displayName: 'repo-digest',
          prompt: 'Summarize the repo',
          ...stores,
        });
        if (!('target' in stores)) expect(body).not.toHaveProperty('target');
      },
    );

    test.each([
      {
        first: true,
        later: [null, false],
        shows: 'Its own chat',
        stores: { kind: 'dedicated', agent: 'station' },
      },
      {
        first: null,
        later: [true],
        shows: 'An output file',
        stores: undefined,
      },
    ])(
      'the first answer ($first) counts while the form is open, whatever comes later',
      ({ first, later, shows, stores }) => {
        const { rerender } = render(<JobFormModal onClose={vi.fn()} />);
        fill();
        for (const answer of [first, ...later]) {
          Object.assign(hostCapability, {
            conversationTarget: answer,
            asking: false,
          });
          rerender(<JobFormModal onClose={vi.fn()} />);
          expect(screen.getByText(shows)).toBeTruthy();
          expect(create().disabled).toBe(false);
        }
        fireEvent.click(create());
        expect(addMutate.mock.calls[0]![0].target).toEqual(stores);
      },
    );

    test('a question that failed with an error does not hold Create off while it is asked again', () => {
      hostCapability.failures = 1;
      render(<JobFormModal onClose={vi.fn()} />);
      fill();
      expect(screen.getByText('An output file')).toBeTruthy();
      expect(create().disabled).toBe(false);
    });

    test('a place the person has already picked needs no answer, and stays when one comes', () => {
      // A new element each time: React skips one it has already rendered.
      const form = () => (
        <JobFormModal
          onClose={vi.fn()}
          prefill={{ conversationId: 'conversation-1' }}
        />
      );
      const { rerender } = render(form());
      fireEvent.click(screen.getByRole('button', { name: 'Its own chat' }));
      fill();
      expect(create().disabled).toBe(false);

      Object.assign(hostCapability, {
        conversationTarget: false,
        asking: false,
      });
      rerender(form());
      expect(
        screen
          .getByRole('button', { name: 'Its own chat' })
          .getAttribute('aria-pressed'),
      ).toBe('true');
      fireEvent.click(create());
      expect(addMutate.mock.calls[0]![0]).toMatchObject({
        target: { kind: 'dedicated', agent: 'station' },
      });
    });
  });

  test('names no destination or Agent fault until the host has answered', () => {
    hostCapability.conversationTarget = undefined;
    hostCapability.asking = true;
    const { rerender } = render(<JobFormModal onClose={vi.fn()} />);
    fill();
    const guesses = /An output file|Its own chat|^Automations need an agent/;
    expect(screen.queryByText(guesses)).toBeNull();
    expect(
      screen.getByRole('status', { name: 'Loading where results go' }),
    ).toBeTruthy();
    const submit = () =>
      screen.getByRole<HTMLButtonElement>('button', {
        name: 'Create automation',
      });
    expect(submit().disabled).toBe(true);

    hostCapability.conversationTarget = true;
    hostCapability.asking = false;
    rerender(<JobFormModal onClose={vi.fn()} />);
    expect(screen.getByText('Its own chat')).toBeTruthy();
    expect(submit().disabled).toBe(false);
  });

  test('a capable host defaults to its own chat and runs the external Agent there', () => {
    hostCapability.conversationTarget = true;
    render(<JobFormModal onClose={vi.fn()} />);
    expect(screen.getByText('Its own chat')).toBeTruthy();
    fill();
    const submit = screen.getByRole('button', { name: 'Create automation' });
    expect((submit as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(submit);
    const [body] = addMutate.mock.calls[0]!;
    expect(body).toMatchObject({
      displayName: 'repo-digest',
      target: { kind: 'dedicated', agent: 'claude' },
    });
    // A run in a chat never replays, so it carries no retries or monitor.
    expect(body).not.toHaveProperty('retryCount');
    expect(body).not.toHaveProperty('monitor');
    expect(body).not.toHaveProperty('agent');
    expect(screen.queryByLabelText('Retries')).toBeNull();
  });

  test('another place for a saved automation is sent apart from its name', () => {
    hostCapability.conversationTarget = true;
    render(
      <JobFormModal
        onClose={vi.fn()}
        job={{
          name: 'check',
          provider: 'built-in',
          cron: '0 8 * * *',
          prompt: 'Check',
          enabled: true,
          agent: 'claude',
          target: { kind: 'conversation', conversationId: 'conversation-1' },
        }}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Its own chat' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(editMutate.mock.lastCall?.[0]).toMatchObject({
      target: 'check',
      changes: { target: { kind: 'dedicated' } },
    });
  });

  describe('one that starts its chat in a Project', () => {
    const inProject = {
      name: 'check',
      provider: 'built-in',
      cron: '0 8 * * *',
      prompt: 'Check',
      enabled: true,
      target: {
        kind: 'dedicated' as const,
        agent: 'claude',
        workspace: { kind: 'project' as const, projectSlug: 'site' },
        conversationId: 'conversation-1',
      },
    };
    const edit = (change: () => void) => {
      hostCapability.conversationTarget = true;
      render(<JobFormModal onClose={vi.fn()} job={inProject} />);
      change();
      fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
      return editMutate.mock.lastCall?.[0].changes;
    };

    test('keeps its Project and its chat when only its words change', () => {
      const changes = edit(() =>
        fireEvent.change(screen.getByLabelText('What should it do?'), {
          target: { value: 'Check again' },
        }),
      );
      expect(changes ?? {}).not.toHaveProperty('target');
    });

    test('keeps its Project with another agent', () => {
      const { workspace } = inProject.target;
      agentCatalog.agents = ['claude', 'reviewer'].map(
        (slug) => ({ slug, name: slug }) as EnrichedAgentProjection,
      );
      const changes = edit(() =>
        fireEvent.change(screen.getByLabelText('Agent'), {
          target: { value: 'reviewer' },
        }),
      );
      expect(changes).toEqual({
        target: { kind: 'dedicated', agent: 'reviewer', workspace },
      });
    });
  });

  describe('moved from a chat to its own', () => {
    const inChat = {
      name: 'check',
      provider: 'built-in',
      cron: '0 8 * * *',
      prompt: 'Check',
      enabled: true,
      target: {
        kind: 'conversation' as const,
        conversationId: 'conversation-1',
      },
    };
    beforeEach(() => {
      hostCapability.conversationTarget = true;
      agentCatalog.agents = [
        { slug: 'station', name: 'Station Assistant' },
        { slug: 'release-notes', name: 'Release notes' },
      ] as EnrichedAgentProjection[];
    });

    test("it goes on with that chat's Agent, and nothing is saved before it is known", () => {
      const form = (props: object) => (
        <JobFormModal onClose={vi.fn()} job={inChat} {...props} />
      );
      const { rerender } = render(form({ findingChatAgent: true }));
      fireEvent.click(screen.getByRole('button', { name: 'Its own chat' }));
      expect(screen.queryByLabelText('Agent')).toBeNull();
      expect(
        (
          screen.getByRole('button', {
            name: 'Save changes',
          }) as HTMLButtonElement
        ).disabled,
      ).toBe(true);

      rerender(form({ chatAgentSlug: 'release-notes' }));
      expect((screen.getByLabelText('Agent') as HTMLInputElement).value).toBe(
        'release-notes',
      );
      fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
      expect(editMutate.mock.lastCall?.[0]).toMatchObject({
        changes: { target: { kind: 'dedicated', agent: 'release-notes' } },
      });
    });

    test("while it stays in the chat, the form names that chat's Agent", () => {
      render(
        <JobFormModal
          onClose={vi.fn()}
          job={{ ...inChat, agent: 'station' }}
          chatAgentSlug="release-notes"
          chatName="Notes for 2.4"
        />,
      );
      expect(
        screen
          .getByRole('button', { name: '“Notes for 2.4”' })
          .getAttribute('aria-pressed'),
      ).toBe('true');
      expect(
        screen.getByText(/^Uses this chat’s agent: Release notes/),
      ).toBeTruthy();
    });

    test('an automation with its own chat keeps its own Agent', () => {
      render(
        <JobFormModal
          onClose={vi.fn()}
          job={{ ...inChat, target: { kind: 'dedicated', agent: 'station' } }}
          chatAgentSlug="release-notes"
        />,
      );
      expect((screen.getByLabelText('Agent') as HTMLInputElement).value).toBe(
        'station',
      );
    });
  });

  test('opened from a chat, it runs in that chat', () => {
    hostCapability.conversationTarget = true;
    render(
      <JobFormModal
        onClose={vi.fn()}
        prefill={{ conversationId: 'conversation-1' }}
      />,
    );
    expect(
      screen
        .getByRole('button', { name: 'This chat' })
        .getAttribute('aria-pressed'),
    ).toBe('true');
    expect(screen.queryByLabelText('Agent')).toBeNull();
    fill();
    fireEvent.click(screen.getByRole('button', { name: 'Create automation' }));
    expect(addMutate.mock.calls[0]![0]).toMatchObject({
      target: { kind: 'conversation', conversationId: 'conversation-1' },
    });
  });
});
