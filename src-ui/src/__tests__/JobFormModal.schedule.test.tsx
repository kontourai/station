/** @vitest-environment jsdom */

import {
  agentId,
  engineConnectionId,
} from '@kontourai/station-contracts/agent-identity';
import type { EnrichedAgentProjection } from '@kontourai/station-contracts/enriched-agent';
import { StationHttpError } from '@kontourai/station-sdk';
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { beforeEach, describe, expect, onTestFinished, test, vi } from 'vitest';

const agentCatalog = vi.hoisted(() => ({
  agents: [] as EnrichedAgentProjection[],
  /** The READ's state, not the rows: `[]` means both "arriving" and "failed". */
  read: { loaded: true, settled: true, failed: false, retrying: false },
  retry: () => {},
  /** Render the REAL picker, for the cases that are about the picker. */
  useRealPicker: false,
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
  /** `schedulerJobDisplayName`; `undefined` is unanswered. */
  displayName: true as boolean | null | undefined,
}));

vi.mock('@kontourai/station-sdk', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@kontourai/station-sdk')>()),
  useScheduledConversationTargetCapability: () => ({
    data: hostCapability.conversationTarget,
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
        <input aria-label="Agent" value={props.value} readOnly />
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
        .getByRole('button', { name: 'Every' })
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

    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));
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
    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));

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
    fireEvent.change(screen.getByLabelText('Instructions'), {
      target: { value: 'Wake up precisely with a status check' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));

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
    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));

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

  test('removes a monitor explicitly and clears its hidden authority fields', () => {
    const job = {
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
        credentialSecretBinding: 'github-token',
        budget: { maxTurns: 2, maxTokens: 200, maxRuntimeMs: 300 },
      },
    };
    render(<JobFormModal job={job} onClose={vi.fn()} />);

    fireEvent.change(screen.getByLabelText('Monitor type'), {
      target: { value: 'none' },
    });
    expect(screen.queryByLabelText('Monitor target')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));

    expect(editMutate).toHaveBeenCalledWith(
      { target: 'pr-monitor', monitor: null },
      expect.any(Object),
    );
  });

  // The Project is required for a pull-request monitor (the form and the
  // server refuse without it), so its hint must not say "If set".
  test('the monitor Project hint states what the required field does', () => {
    const job = {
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
    render(<JobFormModal job={job} onClose={vi.fn()} />);
    expect(
      screen.getByText(
        'A pull request that needs changes opens or continues one Task in this Project.',
      ),
    ).toBeTruthy();
    expect(screen.queryByText(/If set/)).toBeNull();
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
    fireEvent.change(screen.getByLabelText('Instructions'), {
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

    // The button goes off while the write is pending. Focus must not rest on
    // it (a disabled control takes no keys, so Escape would do nothing): it is
    // still inside the dialog, on something that can take a key.
    await waitFor(() => expect(create.disabled).toBe(true));
    const dialog = screen.getByRole('dialog');
    await waitFor(() => {
      const active = document.activeElement as HTMLElement;
      expect(dialog.contains(active)).toBe(true);
      expect(active.matches(':disabled')).toBe(false);
    });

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

  test('a confirmed create names its provider and its name, so only that row can say Created', async () => {
    created.noted.mockClear();
    addMutate.mockImplementationOnce((_: unknown, options: any) =>
      options.onSuccess({ output: 'created', name: 'daily-briefing' }),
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
    typeAndSubmit();
    await vi.waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(addMutate.mock.calls[0]![0].provider).toBe('cloud-scheduler');
    expect(created.noted).toHaveBeenCalledTimes(1);
    expect(created.noted).toHaveBeenCalledWith({
      provider: 'cloud-scheduler',
      name: 'daily-briefing',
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

  test('the footer’s chip is the footer’s own child and leads it, so the buttons stay together', async () => {
    addMutate.mockImplementation((_: unknown, options: any) =>
      options.onError(new StationHttpError(504, 'Gateway Timeout')),
    );
    render(<JobFormModal onClose={vi.fn()} />);
    typeAndSubmit();
    await screen.findByText("Couldn't confirm", undefined, { timeout: 4000 });
    const chip = document.getElementById('schedule-create-outcome')!;
    expect(chip.classList.contains('write-outcome--lead')).toBe(true);
    expect(chip.parentElement).toBe(chip.closest('.station-dialog__footer'));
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
    fireEvent.change(screen.getByLabelText('Instructions'), {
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
    fireEvent.change(screen.getByLabelText('Instructions'), {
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
    fireEvent.change(screen.getByLabelText('Instructions'), {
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

  test('says beside a disabled Create what is missing, and clears once it is not', () => {
    render(<JobFormModal onClose={vi.fn()} />);
    const submit = screen.getByRole('button', { name: 'Create automation' });
    const reason = () =>
      document.getElementById(submit.getAttribute('aria-describedby') ?? '')
        ?.textContent;

    // In the form's own order: instructions first, the name last.
    expect(submit).toHaveProperty('disabled', true);
    expect(reason()).toBe('Add instructions');

    fireEvent.change(screen.getByLabelText('Instructions'), {
      target: { value: 'Summarize my day' },
    });
    expect(reason()).toBe('Add a name');

    fireEvent.change(screen.getByLabelText('Name'), {
      target: { value: 'Daily briefing' },
    });
    expect(submit).toHaveProperty('disabled', false);
    expect(submit.hasAttribute('aria-describedby')).toBe(false);
    expect(screen.queryByText('Add a name')).toBeNull();
  });

  test('asks what, then where, then when, and the name last', () => {
    const previous = hostCapability.conversationTarget;
    hostCapability.conversationTarget = true;
    onTestFinished(() => {
      hostCapability.conversationTarget = previous;
    });
    render(<JobFormModal onClose={vi.fn()} />);
    const order = [
      screen.getByLabelText('Instructions'),
      screen.getByText('Agent', { selector: '.schedule__field-label' }),
      screen.getByRole('combobox', { name: 'Run in' }),
      screen.getByRole('group', { name: 'Repeats' }),
      screen.getByLabelText('Name'),
    ];
    for (let i = 1; i < order.length; i += 1) {
      expect(
        order[i - 1].compareDocumentPosition(order[i]) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    }
  });

  test('one Repeats choice: a custom cron moved to "On days" starts from the weekday default', () => {
    editMutate.mockClear();
    render(
      <JobFormModal
        job={{
          name: 'monthly',
          provider: 'built-in',
          schedule: {
            kind: 'cron' as const,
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
    // Opening a cron the day editor cannot express shows it as Custom,
    // unchanged.
    expect(
      screen
        .getByRole('button', { name: 'Custom' })
        .getAttribute('aria-pressed'),
    ).toBe('true');
    expect(screen.queryByRole('group', { name: 'Schedule type' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'On days' }));
    expect(screen.getByLabelText('Time in America/Denver')).toHaveProperty(
      'value',
      '08:00',
    );
    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));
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
    fireEvent.change(screen.getByLabelText('Instructions'), {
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
    fireEvent.change(screen.getByLabelText('Instructions'), {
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
      fireEvent.change(screen.getByLabelText('Instructions'), {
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
    fireEvent.change(screen.getByLabelText('Instructions'), {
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
    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));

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
    fireEvent.change(screen.getByLabelText('Instructions'), {
      target: { value: 'Summarize more' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));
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
          name: 'Save Changes',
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
    fireEvent.change(screen.getByLabelText('Instructions'), {
      target: { value: 'Summarize more' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));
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
    test('says it is loading rather than naming a missing Agent', () => {
      agentCatalog.agents = [];
      agentCatalog.read = {
        loaded: false,
        settled: false,
        failed: false,
        retrying: false,
      };

      render(<JobFormModal onClose={vi.fn()} />);

      // The shared loading primitive names the wait in its `label`, which lands
      // as the placeholder's accessible name — not as a bespoke sentence.
      expect(screen.getByLabelText('Loading agents')).toBeTruthy();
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
      fireEvent.change(screen.getByLabelText('Instructions'), {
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
      fireEvent.change(screen.getByLabelText('Instructions'), {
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

    fireEvent.click(screen.getByRole('button', { name: 'On days' }));

    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    // Stated once, in the summary under the editor…
    expect(screen.getByText(summaryInZone(zone))).toBeTruthy();
    // …and named by the time field itself, not left to visual adjacency
    // (#1536 R7).
    expect(screen.getByLabelText(`Time in ${zone}`)).toBeTruthy();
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

    expect(screen.getByText(summaryInZone('Australia/Brisbane'))).toBeTruthy();
  });

  test('the cron editor names the schedule zone once, in the header, never a fixed UTC', () => {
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

    // The zone is named once, in the summary; no second line repeats it, and
    // none of the editor reads in UTC.
    expect(screen.queryByText(/Times are in/)).toBeNull();
    expect(screen.getAllByText(/Australia\/Brisbane/).length).toBeGreaterThan(
      0,
    );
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
        expect(time).toHaveProperty('value', '08:00');
        fireEvent.change(time, { target: { value: '09:30' } });
        fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));
        expect(editMutate.mock.calls[0]?.[0].schedule).toEqual({
          kind: 'cron',
          expr: '30 9 * * 1,2,3,4,5',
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

  test('the MONITOR field gets the message, and its trigger points at it', () => {
    failedCatalog();
    render(<JobFormModal job={monitorJob} onClose={vi.fn()} />);

    const error = screen.getByText(/Couldn't load the Agent catalog/);
    expect(error.getAttribute('id')).toBe('schedule-agent-catalog-error');
    // Both sides of the reference, in the branch that had neither.
    const trigger = screen.getByRole('button', {
      name: 'Agent catalog unavailable',
    });
    expect(trigger.getAttribute('aria-describedby')).toBe(
      'schedule-agent-catalog-error',
    );
    expect(
      document.getElementById(
        trigger.getAttribute('aria-describedby') as string,
      ),
      'aria-describedby names an element that is not on the page',
    ).toBe(error);
  });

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
    fireEvent.change(screen.getByLabelText('Instructions'), {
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

  test('a capable host defaults to its own chat and runs the external Agent there', () => {
    hostCapability.conversationTarget = true;
    render(<JobFormModal onClose={vi.fn()} />);
    expect(screen.getByLabelText('Run in')).toHaveProperty(
      'value',
      'dedicated',
    );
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

  test('opened from a chat, it runs in that chat', () => {
    hostCapability.conversationTarget = true;
    render(
      <JobFormModal
        onClose={vi.fn()}
        prefill={{ conversationId: 'conversation-1' }}
      />,
    );
    expect(screen.getByLabelText('Run in')).toHaveProperty('value', 'chat');
    expect(screen.queryByLabelText('Agent')).toBeNull();
    fill();
    fireEvent.click(screen.getByRole('button', { name: 'Create automation' }));
    expect(addMutate.mock.calls[0]![0]).toMatchObject({
      target: { kind: 'conversation', conversationId: 'conversation-1' },
    });
  });
});
