/**
 * @vitest-environment jsdom
 */

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import {
  clipboardAbsent,
  clipboardRefuses,
  clipboardWrites,
} from './clipboard-stubs';

const runsState: {
  data: unknown;
  isLoading: boolean;
  error: Error | null;
} = { data: undefined, isLoading: false, error: null };

const consoleState: {
  data: unknown;
  isLoading: boolean;
  error: Error | null;
} = { data: undefined, isLoading: false, error: null };

const consoleQueryArgs: Array<[unknown, unknown]> = [];
const taskState = {
  data: [] as Array<{ id: string; title: string; status: string }>,
  isLoading: false,
  error: null as Error | null,
  refetch: vi.fn(),
};
const attachMutation = {
  isPending: false,
  mutateAsync: vi.fn().mockResolvedValue({}),
};
const evaluationState = {
  data: undefined as unknown,
  isLoading: false,
  error: null as Error | null,
};
type RequestScope = {
  apiBase: string;
  authorityKey: string;
  isCurrent?: () => boolean;
};
let requestScopeState: RequestScope | undefined = {
  apiBase: 'http://station.test',
  authorityKey: 'authority-a',
};

let selectedProject: string | null = 'dev';
const acceptFlowException = vi.fn();
const invalidateQueries = vi.fn();
const attentionState = { data: undefined as unknown };
let definitionsState: unknown[] = [];

vi.mock('@kontourai/station-sdk', () => ({
  acceptFlowException: (input: unknown) => acceptFlowException(input),
  useAttentionQuery: () => ({ data: attentionState.data }),
  useQueryClient: () => ({ invalidateQueries }),
  useFlowRunsQuery: () => runsState,
  useFlowDefinitionsQuery: () => ({ data: { definitions: definitionsState } }),
  useFlowRunConsoleQuery: (projectSlug: unknown, runId: unknown) => {
    consoleQueryArgs.push([projectSlug, runId]);
    return consoleState;
  },
  useTasksQuery: () => taskState,
  isApiRequestScope: (value: unknown) =>
    Boolean(
      value &&
        typeof value === 'object' &&
        'apiBase' in value &&
        'authorityKey' in value,
    ),
}));

vi.mock('@kontourai/station-sdk/flow-gate-evaluations', () => ({
  useAttachTaskFlowGateEvaluationMutation: () => attachMutation,
  useProjectFlowGateEvaluationQuery: () => evaluationState,
}));

vi.mock('../contexts/AuthContext', () => ({
  useAuth: () => ({ user: { alias: 'robin', name: 'Robin Example' } }),
}));

vi.mock('../contexts/ApiBaseContext', () => ({
  useHostRequestAuthorityScope: () =>
    requestScopeState && { isCurrent: () => true, ...requestScopeState },
}));

vi.mock('../contexts/NavigationContext', () => ({
  useNavigation: () => ({ selectedProject }),
}));

import { FlowRunConsole } from '../components/flow/FlowRunConsole';
import { deviceSettingsStore } from '../lib/device-settings-store';

const RUNS = [
  {
    run_id: 'dogfood-005-trust-surfaces',
    definition_id: 'station-delivery',
    subject: 'trust surfaces',
    status: 'active',
    current_step: 'implement',
    updated_at: '2026-06-12T02:00:00.000Z',
  },
  {
    run_id: 'dogfood-004-survey-workbench-plugin',
    definition_id: 'station-delivery',
    subject: 'survey plugin',
    status: 'completed',
    current_step: 'readiness',
    updated_at: '2026-06-11T02:00:00.000Z',
  },
];

const CONSOLE_PROJECTION = {
  run: {
    run_id: 'dogfood-005-trust-surfaces',
    definition_id: 'station-delivery',
    definition_version: '1',
    subject: 'trust surfaces',
    status: 'active',
    current_step: 'implement',
    updated_at: '2026-06-12T02:00:00.000Z',
  },
  steps: [],
  current_step: 'implement',
  open_gates: ['implement-gate'],
  gates: [
    {
      id: 'implement-gate',
      step_id: 'implement',
      status: 'route-back',
      summary: 'evidence failed static checks',
      is_open: true,
      display_diagnostics: {
        claims: [
          {
            expectationId: 'static-gates-green',
            reason: 'evidence_rejected',
            specificReason: 'check_failed',
            surfaceGaps: [
              { type: 'check_failed', message: 'The static check failed.' },
            ],
          },
        ],
      },
      expectations: [
        {
          id: 'static-gates-green',
          kind: 'trust.bundle',
          required: true,
          description: 'verify:static passes',
        },
      ],
      evidence: [
        {
          id: 'ev-1',
          gate_id: 'implement-gate',
          kind: 'trust.bundle',
          status: 'failed',
          expectation_ids: ['static-gates-green'],
          producer: 'station/verify-static',
          stored_path: null,
          route_reason: 'implementation_defect',
          raw: {
            bundle: {
              claims: [
                { claimType: 'quality.static-checks', status: 'failed' },
              ],
            },
          },
        },
      ],
      missing: ['static-gates-green'],
      route_back_to: 'implement',
      route_reason: 'implementation_defect',
      attempt: 1,
      max_attempts: 3,
      limit_exceeded: false,
      evaluation_ref: {
        runId: 'dogfood-005-trust-surfaces',
        gateId: 'implement-gate',
        evaluationId: '018f4b67-7f1d-4e68-8e10-5eb8a4958c51',
      },
    },
  ],
  evidence: [
    {
      id: 'ev-1',
      gate_id: 'implement-gate',
      kind: 'trust.bundle',
      status: 'failed',
      expectation_ids: ['static-gates-green'],
      producer: 'station/verify-static',
      stored_path: null,
      route_reason: 'implementation_defect',
      raw: {
        bundle: {
          claims: [{ claimType: 'quality.static-checks', status: 'failed' }],
        },
      },
    },
    {
      id: 'ev-2',
      gate_id: 'implement-gate',
      kind: 'trust.bundle',
      status: 'trusted',
      expectation_ids: ['multi-claim-bundle'],
      producer: 'station/verify-static',
      stored_path: null,
      route_reason: null,
      raw: {
        bundle: {
          claims: [
            { claimType: 'quality.static-checks', status: 'trusted' },
            { claimType: 'quality.unit-tests', status: 'trusted' },
          ],
        },
      },
    },
    {
      id: 'ev-3',
      gate_id: 'implement-gate',
      kind: 'trust.bundle',
      status: 'recorded',
      expectation_ids: [],
      producer: 'station/verify-static',
      stored_path: null,
      route_reason: null,
      raw: {},
    },
  ],
  exceptions: [
    {
      id: 'ex-1',
      gate_id: 'implement-gate',
      reason: 'flaky infra',
      authority: 'lead',
      accepted_at: '2026-06-12T02:30:00.000Z',
    },
  ],
  route_backs: [
    {
      id: 'rb-1',
      gate_id: 'implement-gate',
      route_back_to: 'implement',
      reason: 'implementation_defect',
      recovery_step: null,
      attempt: 1,
      max_attempts: 3,
      limit_exceeded: false,
    },
  ],
  next_action: 'fix the static checks and re-attach evidence',
  report: {
    path: '/ws/.kontourai/flow/runs/dogfood-005-trust-surfaces/report.json',
  },
};

/** What a person does to reach the technical part. */
function openDetails() {
  for (const name of ['Check details', 'Run details'])
    for (const toggle of screen.getAllByRole('button', { name }))
      if (toggle.getAttribute('aria-expanded') === 'false')
        fireEvent.click(toggle);
}

afterEach(() =>
  deviceSettingsStore.resetMany([
    'developerToolsEnabled',
    'experimentalFlowEnabled',
  ]),
);
beforeEach(() => {
  deviceSettingsStore.set('developerToolsEnabled', true);
  deviceSettingsStore.set('experimentalFlowEnabled', true);
  runsState.data = undefined;
  runsState.isLoading = false;
  runsState.error = null;
  consoleState.data = undefined;
  consoleState.isLoading = false;
  consoleState.error = null;
  consoleQueryArgs.length = 0;
  taskState.data = [];
  taskState.isLoading = false;
  taskState.error = null;
  taskState.refetch.mockReset();
  attachMutation.isPending = false;
  attachMutation.mutateAsync.mockReset().mockResolvedValue({});
  evaluationState.data = undefined;
  evaluationState.isLoading = false;
  evaluationState.error = null;
  requestScopeState = {
    apiBase: 'http://station.test',
    authorityKey: 'authority-a',
  };
  selectedProject = 'dev';
  attentionState.data = undefined;
  definitionsState = [];
  acceptFlowException.mockReset().mockResolvedValue({});
  invalidateQueries.mockReset();
  clipboardAbsent();
});

describe('FlowRunConsole', () => {
  test('a direct console stays off without its opt-in and never reads run details', () => {
    deviceSettingsStore.set('experimentalFlowEnabled', false);
    runsState.data = RUNS;
    consoleState.data = CONSOLE_PROJECTION;
    render(<FlowRunConsole projectSlug="dev" />);
    expect(screen.getByText('Flow delivery preview is off')).toBeTruthy();
    expect(consoleQueryArgs).toEqual([]);
    expect(screen.queryByRole('button', { name: /dogfood-005/ })).toBeNull();
  });
  test('a link to one run opens it without the opt-in', () => {
    deviceSettingsStore.set('experimentalFlowEnabled', false);
    runsState.data = RUNS;
    consoleState.data = CONSOLE_PROJECTION;
    render(
      <FlowRunConsole
        projectSlug="dev"
        initialRunId="dogfood-005-trust-surfaces"
      />,
    );
    expect(screen.queryByText('Flow delivery preview is off')).toBeNull();
    expect(consoleQueryArgs.length).toBeGreaterThan(0);
  });
  test('renders the run list and the most recent run detail', () => {
    runsState.data = RUNS;
    consoleState.data = CONSOLE_PROJECTION;
    render(<FlowRunConsole />);
    openDetails();

    // Retired definition and run identifiers remain routing identities only;
    // neither the list nor detail surface may disclose them.
    // Identify each run once per list entry and once in the selected heading.
    expect(screen.getAllByText('Legacy delivery checks')).toHaveLength(
      RUNS.length + 1,
    );
    expect(screen.getByText('v1')).toBeTruthy();
    expect(screen.queryByText('station-delivery')).toBeNull();
    expect(screen.queryByText('dogfood-005-trust-surfaces')).toBeNull();
    expect(
      screen.queryByText('dogfood-004-survey-workbench-plugin'),
    ).toBeNull();
    expect(document.body.textContent).not.toContain('station-delivery');
    expect(document.body.textContent).not.toContain(
      'dogfood-005-trust-surfaces',
    );
    expect(document.body.textContent).not.toContain(
      'dogfood-004-survey-workbench-plugin',
    );
    expect(screen.getAllByText('Implement').length).toBeGreaterThan(0);

    // Detail: gate with outcome, open expectations, route-back state.
    expect(
      screen.getByRole('region', { name: 'Gate implement-gate' }),
    ).toBeTruthy();
    // Its exception was accepted: neither an alarm nor a pass.
    const check = screen.getByRole('region', { name: 'Gate implement-gate' });
    expect(within(check).getByText('Exception accepted')).toBeTruthy();
    expect(check.className).not.toMatch(/--(pass|block|route-back)/);
    expect(screen.getByText(/implement-gate · route-back/)).toBeTruthy();
    expect(screen.getByText(/evidence_rejected · check_failed/)).toBeTruthy();
    expect(
      screen.getByText('check_failed · The static check failed.'),
    ).toBeTruthy();
    // What is missing, in the definition's own words.
    expect(screen.getByText('verify:static passes')).toBeTruthy();
    expect(screen.getByText('attempt 1, 3 allowed')).toBeTruthy();

    // Exceptions + evidence manifest summary (status counts render through
    // the Console Kit Metric primitive: label span + value strong).
    expect(screen.getByText(/flaky infra/)).toBeTruthy();
    expect(screen.getByText('Evidence (3)')).toBeTruthy();
    const metrics = Array.from(
      document.querySelectorAll('.flow-run-console__metric'),
    ).map((metric) => ({
      label: metric.querySelector('span')?.textContent,
      value: metric.querySelector('strong')?.textContent,
    }));
    expect(metrics).toEqual(
      expect.arrayContaining([
        { label: 'failed', value: '1' },
        { label: 'trusted', value: '1' },
        { label: 'recorded', value: '1' },
      ]),
    );

    // Evidence claim labels: the gate card's evidence row (single-claim
    // trust.bundle) reads the claim type from `entry.raw.bundle.claims`,
    // not the retired top-level `claim` field.
    expect(
      document.querySelectorAll('.flow-run-console__evidence-claim')[0]
        ?.textContent,
    ).toBe('quality.static-checks');
    // Evidence list: single-claim entry appears again (ev-1 is both a gate
    // outcome and a manifest entry), a multi-claim bundle joins with ' · ',
    // and an entry with no bundle claims falls back to its kind.
    expect(screen.getAllByText('quality.static-checks').length).toBeGreaterThan(
      0,
    );
    expect(
      screen.getByText('quality.static-checks · quality.unit-tests'),
    ).toBeTruthy();
    expect(screen.getAllByText('trust.bundle').length).toBeGreaterThan(0);

    // The persisted legacy report path also embeds the retired run identity,
    // so it is not a presentation or clipboard surface.
    expect(screen.queryByRole('region', { name: 'Report' })).toBeNull();
    expect(
      screen.queryByRole('button', { name: 'Copy report path' }),
    ).toBeNull();
  });

  test('selecting a run loads its console projection', () => {
    runsState.data = RUNS;
    consoleState.data = CONSOLE_PROJECTION;
    render(<FlowRunConsole />);

    const runButtons = screen.getAllByRole('button', {
      name: /Legacy delivery checks/,
    });
    fireEvent.click(runButtons[1]);
    expect(
      consoleQueryArgs.some(
        ([, runId]) => runId === 'dogfood-004-survey-workbench-plugin',
      ),
    ).toBe(true);
  });

  test('shows the empty state when the project has no runs', () => {
    runsState.data = [];
    render(<FlowRunConsole />);
    expect(screen.getByText(/No Flow runs yet/)).toBeTruthy();
  });

  test('shows an error state when runs cannot be listed', () => {
    runsState.error = new Error('workspace unavailable');
    render(<FlowRunConsole />);
    expect(screen.getByRole('alert').textContent).toContain(
      'Try again in a moment.',
    );
    expect(screen.queryByText('workspace unavailable')).toBeNull();
  });

  test('a denied list refresh withdraws cached run details until access returns', () => {
    runsState.data = RUNS;
    consoleState.data = CONSOLE_PROJECTION;
    const view = render(<FlowRunConsole />);
    expect(screen.getAllByText('Implement').length).toBeGreaterThan(0);
    runsState.error = new Error('access denied');
    consoleQueryArgs.length = 0;
    view.rerender(<FlowRunConsole />);
    expect(screen.getByRole('alert')).toBeTruthy();
    expect(screen.queryByText('Implement')).toBeNull();
    expect(screen.queryByText('Legacy delivery checks')).toBeNull();
    expect(consoleQueryArgs).toEqual([]);
    runsState.error = null;
    view.rerender(<FlowRunConsole />);
    expect(screen.getAllByText('Implement').length).toBeGreaterThan(0);
  });

  test('asks for a project when none is selected', () => {
    selectedProject = null;
    render(<FlowRunConsole />);
    expect(
      screen.getByText(
        'Open this console inside a project to see its Flow runs.',
      ),
    ).toBeTruthy();
  });

  // archive#612: the deterministic /projects/:slug/flow-console route passes
  // both props explicitly so a gate item's deep link works even when the
  // console is opened outside a project layout tab (no navigation context
  // selection to fall back to).
  test('a second attention link replaces the selected run in the same Project', () => {
    selectedProject = null;
    runsState.data = RUNS;
    consoleState.data = CONSOLE_PROJECTION;
    const view = render(
      <FlowRunConsole projectSlug="dev" initialRunId={RUNS[1].run_id} />,
    );
    expect(consoleQueryArgs.at(-1)).toEqual(['dev', RUNS[1].run_id]);
    view.rerender(
      <FlowRunConsole projectSlug="dev" initialRunId={RUNS[0].run_id} />,
    );
    expect(consoleQueryArgs.at(-1)).toEqual(['dev', RUNS[0].run_id]);
  });

  test('an initialRunId that matches no run falls back to the most recent run', () => {
    runsState.data = RUNS;
    consoleState.data = CONSOLE_PROJECTION;
    render(<FlowRunConsole projectSlug="dev" initialRunId="missing-run" />);

    expect(
      consoleQueryArgs.some(
        ([, runId]) => runId === 'dogfood-005-trust-surfaces',
      ),
    ).toBe(true);
  });

  test('inspects and keeps only the captured public evaluation reference', async () => {
    runsState.data = RUNS;
    consoleState.data = CONSOLE_PROJECTION;
    taskState.data = [{ id: 'task-a', title: 'Task A', status: 'todo' }];
    evaluationState.data = {
      originalVerdict: 'route-back',
      currentStanding: 'current',
      validityAsOf: '2026-06-12T02:30:00.000Z',
      externalRevocation: 'not-observed',
    };
    render(<FlowRunConsole />);
    openDetails();

    fireEvent.click(screen.getByRole('button', { name: 'Inspect evaluation' }));
    expect(screen.getByText(/Original verdict: route-back/)).toBeTruthy();

    fireEvent.click(
      screen.getByRole('button', { name: /Keep gate evaluation/ }),
    );
    expect(taskState.refetch).toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /Task A/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Add to Task' }));
    await waitFor(() =>
      expect(attachMutation.mutateAsync).toHaveBeenCalledWith({
        taskId: 'task-a',
        ref: CONSOLE_PROJECTION.gates[0].evaluation_ref,
        sourceSurface: 'flow-console',
      }),
    );
    // #1633: the notice renders from the mutation's success path, so waiting
    // on the CALL having been made says nothing about the render. Wait on the
    // notice itself.
    expect(
      await screen.findByText('Gate evaluation kept in Task “Task A”.'),
    ).toBeTruthy();

    fireEvent.click(
      screen.getByRole('button', { name: /Keep gate evaluation/ }),
    );
    await waitFor(() =>
      expect(
        screen.getByRole('dialog', { name: 'Keep gate evaluation in Task' }),
      ).toBeTruthy(),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(
      screen.queryByRole('dialog', { name: 'Keep gate evaluation in Task' }),
    ).toBeNull();

    fireEvent.click(
      screen.getByRole('button', { name: /Keep gate evaluation/ }),
    );
    await waitFor(() =>
      expect(
        screen.getByRole('dialog', { name: 'Keep gate evaluation in Task' }),
      ).toBeTruthy(),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() =>
      expect(
        screen.queryByRole('dialog', { name: 'Keep gate evaluation in Task' }),
      ).toBeNull(),
    );
  });

  test.each(['project', 'evaluation'])(
    'a changed %s closes the stale picker even under the same authority',
    async (change) => {
      runsState.data = RUNS;
      consoleState.data = CONSOLE_PROJECTION;
      taskState.data = [{ id: 'task-a', title: 'Task A', status: 'todo' }];
      const view = render(<FlowRunConsole />);
      openDetails();
      fireEvent.click(
        screen.getByRole('button', { name: /Keep gate evaluation/ }),
      );
      expect(
        await screen.findByRole('dialog', {
          name: 'Keep gate evaluation in Task',
        }),
      ).toBeTruthy();
      if (change === 'project') selectedProject = 'another';
      else {
        const gate = CONSOLE_PROJECTION.gates[0];
        consoleState.data = {
          ...CONSOLE_PROJECTION,
          gates: [
            {
              ...gate,
              evaluation_ref: {
                ...gate.evaluation_ref,
                evaluationId: '018f4b67-7f1d-4e68-8e10-5eb8a4958c52',
              },
            },
          ],
        };
      }
      view.rerender(<FlowRunConsole />);
      // Another check: its details start closed.
      openDetails();
      expect(
        screen.getByRole('button', { name: /Keep gate evaluation/ }),
      ).toBeTruthy();
      expect(screen.queryByRole('dialog')).toBeNull();
      selectedProject = 'dev';
      consoleState.data = CONSOLE_PROJECTION;
      view.rerender(<FlowRunConsole />);
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(attachMutation.mutateAsync).not.toHaveBeenCalled();
    },
  );

  test('gate actions stay disabled without a request authority', () => {
    runsState.data = RUNS;
    consoleState.data = CONSOLE_PROJECTION;
    requestScopeState = undefined;
    render(<FlowRunConsole />);
    openDetails();
    for (const name of [/Keep gate evaluation/, /Inspect evaluation/]) {
      expect(
        screen.getByRole('button', { name }).hasAttribute('disabled'),
      ).toBe(true);
    }
  });

  test('closes a captured Task picker before a replacement authority can use it', async () => {
    runsState.data = RUNS;
    consoleState.data = CONSOLE_PROJECTION;
    taskState.data = [{ id: 'task-a', title: 'Task A', status: 'todo' }];
    const view = render(<FlowRunConsole />);
    openDetails();

    fireEvent.click(
      screen.getByRole('button', { name: /Keep gate evaluation/ }),
    );
    await waitFor(() => expect(taskState.refetch).toHaveBeenCalled());
    expect(
      screen.getByRole('dialog', { name: 'Keep gate evaluation in Task' }),
    ).toBeTruthy();

    requestScopeState = {
      apiBase: 'http://station.test',
      authorityKey: 'authority-b',
    };
    view.rerender(<FlowRunConsole />);

    expect(
      screen.queryByRole('dialog', { name: 'Keep gate evaluation in Task' }),
    ).toBeNull();
    expect(attachMutation.mutateAsync).not.toHaveBeenCalled();
  });

  function startDeferredKeep() {
    runsState.data = RUNS;
    consoleState.data = CONSOLE_PROJECTION;
    taskState.data = [{ id: 'task-a', title: 'Task A', status: 'todo' }];
    let release: (() => void) | undefined;
    attachMutation.mutateAsync.mockImplementation(
      () => new Promise<void>((resolve) => (release = resolve)),
    );
    const view = render(<FlowRunConsole />);
    openDetails();
    fireEvent.click(
      screen.getByRole('button', { name: /Keep gate evaluation/ }),
    );
    fireEvent.click(screen.getByRole('button', { name: /Task A/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Add to Task' }));
    return {
      view,
      release: async () => {
        await waitFor(() => expect(release).toBeTypeOf('function'));
        // Inside act so the attach continuation (and any notice it sets)
        // has landed before the caller asserts.
        await act(async () => release!());
      },
    };
  }

  function switchAuthority(view: ReturnType<typeof render>, key: string) {
    requestScopeState = { apiBase: 'http://station.test', authorityKey: key };
    view.rerender(<FlowRunConsole />);
  }

  test('an A receipt notice shows under A and is hidden once authority B takes over', async () => {
    const { view, release } = startDeferredKeep();
    await release();
    expect(
      screen.getByText('Gate evaluation kept in Task “Task A”.'),
    ).toBeTruthy();

    switchAuthority(view, 'authority-b');
    expect(
      screen.queryByText('Gate evaluation kept in Task “Task A”.'),
    ).toBeNull();
  });

  test('ignores an A completion that lands after authority B took over', async () => {
    const { view, release } = startDeferredKeep();
    switchAuthority(view, 'authority-b');
    await release();
    expect(
      screen.queryByText('Gate evaluation kept in Task “Task A”.'),
    ).toBeNull();

    // Back on A, a receipt recorded from the late completion would match
    // again; it must never have been recorded.
    switchAuthority(view, 'authority-a');
    expect(
      screen.queryByText('Gate evaluation kept in Task “Task A”.'),
    ).toBeNull();
  });
});

// archive#3341: the report path was copied through a module-level helper whose
// `.catch( => {})` swallowed the refusal and — behind `navigator.clipboard?.`
// — could not even run on an origin with no clipboard. Nothing on screen ever
// said whether the copy happened.
describe('FlowRunConsole report path copy (station#3341)', () => {
  const LIVE_PROJECTION = {
    ...CONSOLE_PROJECTION,
    run: { ...CONSOLE_PROJECTION.run, definition_id: 'builder.build' },
  };
  const LIVE_RUNS = [
    { ...RUNS[0], definition_id: 'builder.build' },
    ...RUNS.slice(1),
  ];

  function copyButton() {
    return screen.getByRole('button', { name: 'Copy report path' });
  }

  function renderConsole() {
    runsState.data = LIVE_RUNS;
    consoleState.data = LIVE_PROJECTION;
    const view = render(<FlowRunConsole />);
    openDetails();
    return view;
  }

  test('reports the copy only once the write resolved', async () => {
    const writeText = clipboardWrites();
    renderConsole();

    fireEvent.click(copyButton());

    expect(writeText).toHaveBeenCalledWith(LIVE_PROJECTION.report.path);
    await waitFor(() => expect(copyButton().textContent).toBe('Copied'));
    expect(screen.getByRole('status').textContent).toBe('Report path copied.');
  });

  test('a refused write says so instead of failing silently', async () => {
    clipboardRefuses();
    renderConsole();

    fireEvent.click(copyButton());

    await waitFor(() => expect(copyButton().textContent).toBe("Can't copy"));
    expect(copyButton().textContent).not.toContain('Copied');
    expect(screen.getByRole('status').textContent).toContain(
      'refused clipboard access',
    );
  });

  test('an insecure origin with no clipboard API says so instead of failing silently', async () => {
    clipboardAbsent();
    renderConsole();

    fireEvent.click(copyButton());

    await waitFor(() => expect(copyButton().textContent).toBe("Can't copy"));
    expect(screen.getByRole('status').textContent).toContain(
      'refused clipboard access',
    );
  });
});

describe('accepting an exception on the run’s page', () => {
  const RUN = RUNS[0]!.run_id;
  const gate = CONSOLE_PROJECTION.gates[0]!;
  const stopped = {
    ...CONSOLE_PROJECTION,
    run: { ...CONSOLE_PROJECTION.run, status: 'blocked' },
    exceptions: [],
    gates: [
      {
        ...gate,
        status: 'block',
        attempt: 3,
        max_attempts: 2,
        limit_exceeded: true,
        expectations: [
          ...gate.expectations,
          {
            id: 'review',
            kind: 'trust.bundle',
            required: true,
            description: 'Someone reviewed the change.',
          },
        ],
        missing: ['static-gates-green', 'review'],
      },
    ],
  };
  const entry = (overrides: object = {}) => ({
    items: [
      {
        id: 'gate-exception:dev:run',
        kind: 'gate-exception',
        title: 'Small change stopped',
        createdAt: '2026-06-12T02:00:00.000Z',
        updatedAt: '2026-06-12T02:00:00.000Z',
        source: { runId: RUN, gateId: gate.id, projectSlug: 'dev' },
        openHref: `/projects/dev/flow-console?run=${RUN}`,
        limitExceeded: true,
        step: { id: 'implement', label: 'Change and tests' },
        viewerCanAccept: true,
        ...overrides,
      },
    ],
  });
  const openRun = () => {
    // As most people have it: the preview is off, the Inbox leads here.
    deviceSettingsStore.set('experimentalFlowEnabled', false);
    requestScopeState = {
      apiBase: 'http://station.test',
      authorityKey: 'authority-a',
      isCurrent: () => true,
    };
    runsState.data = RUNS;
    consoleState.data = stopped;
    const page = () => (
      <QueryClientProvider client={new QueryClient()}>
        <FlowRunConsole initialRunId={RUN} />
      </QueryClientProvider>
    );
    const view = render(page());
    openDetails();
    return { refresh: () => view.rerender(page()) };
  };
  const button = () =>
    screen.queryByRole('button', { name: 'Accept exception…' });

  test('says why the run stopped, and only what this person can do', () => {
    attentionState.data = entry();
    const view = openRun();
    expect(
      screen.getByText(
        /check of “Implement” failed \d+ times?\. You can accept/,
      ),
    ).toBeTruthy();
    attentionState.data = { items: [] };
    view.refresh();
    expect(screen.queryByText(/You can accept/)).toBeNull();
    expect(
      screen.getByText(/waits for somebody who may accept an exception/),
    ).toBeTruthy();
  });

  test('shows the whole decision and records the owner, never the account name', async () => {
    attentionState.data = entry();
    openRun();
    fireEvent.click(button()!);

    const dialog = within(
      screen.getByRole('dialog', { name: 'Accept exception' }),
    );
    expect(
      dialog.getByText(
        '“Change and tests” will count as passed, although this is missing:',
      ),
    ).toBeTruthy();
    expect(
      dialog.getAllByRole('listitem').map(({ textContent }) => textContent),
    ).toEqual(['verify:static passes', 'Someone reviewed the change.']);
    expect(
      dialog.getByText('Station then checks the run, so that it can go on.'),
    ).toBeTruthy();
    expect(dialog.getByText('Recorded as: the owner.')).toBeTruthy();
    expect(screen.getByRole('dialog').textContent).not.toMatch(/robin/i);
    expect(dialog.getAllByRole('textbox')).toHaveLength(1);

    const accept = dialog.getByRole('button', { name: 'Accept exception' });
    expect(accept.matches(':disabled')).toBe(true);
    fireEvent.change(dialog.getByLabelText('Reason'), {
      target: { value: '  Known, tracked elsewhere ' },
    });
    fireEvent.click(accept);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(acceptFlowException.mock.calls).toEqual([
      [
        {
          projectSlug: 'dev',
          runId: RUN,
          gate: gate.id,
          reason: 'Known, tracked elsewhere',
          authority: 'the owner',
        },
      ],
    ]);
    expect(JSON.stringify(acceptFlowException.mock.calls)).not.toMatch(
      /robin/i,
    );
    expect(invalidateQueries.mock.calls.map(([query]) => query)).toEqual([
      { queryKey: ['attention'] },
      { queryKey: ['flow-run-console', 'dev', RUN] },
      { queryKey: ['flow-runs', 'dev'] },
    ]);
  });

  test('keeps the form and says why when Station refuses', async () => {
    attentionState.data = entry();
    acceptFlowException.mockRejectedValue(new Error('refused'));
    openRun();
    fireEvent.click(button()!);
    const reason = screen.getByLabelText('Reason') as HTMLTextAreaElement;
    fireEvent.change(reason, { target: { value: 'Known' } });
    fireEvent.click(screen.getByRole('button', { name: 'Accept exception' }));
    expect((await screen.findByRole('alert')).textContent).toBeTruthy();
    expect(reason.value).toBe('Known');
    expect(invalidateQueries).not.toHaveBeenCalled();
  });

  test.each([
    ['nobody is sent an entry', { items: [] }],
    ['the reader may not accept', entry({ viewerCanAccept: undefined })],
    [
      'the entry is for the same run name in another Project',
      entry({ source: { runId: RUN, gateId: gate.id, projectSlug: 'other' } }),
    ],
    [
      'the entry is for another step',
      entry({ source: { runId: RUN, gateId: 'other', projectSlug: 'dev' } }),
    ],
  ])('shows what is missing without the button when %s', (_case, data) => {
    attentionState.data = data;
    openRun();
    expect(screen.getByText('Someone reviewed the change.')).toBeTruthy();
    expect(button()).toBeNull();
  });

  test('takes the button away once the entry is gone', () => {
    attentionState.data = entry();
    const view = openRun();
    expect(button()).toBeTruthy();
    attentionState.data = { items: [] };
    view.refresh();
    expect(button()).toBeNull();
  });
});

describe('the words on the run’s page', () => {
  const run = (overrides: object) => ({
    ...RUNS[0]!,
    definition_id: 'small-change',
    ...overrides,
  });
  const names = () =>
    [...document.querySelectorAll('.flow-run-console__run-id')].map(
      ({ textContent }) => textContent,
    );

  test('names a run by its Flow and by what it was started for, or by its time', () => {
    definitionsState = [
      {
        id: 'release-checks',
        title: 'Release checks',
        steps: [{ id: 'implement', label: 'Change and tests' }],
      },
    ];
    runsState.data = [
      run({
        run_id: 'run.3',
        definition_id: 'release-checks',
        subject: 'invoice-export',
        updated_at: '2026-06-12T03:00:00.000Z',
      }),
      run({
        run_id: 'run.2',
        subject: 'run.2',
        updated_at: '2026-06-12T02:00:00.000Z',
      }),
      run({
        run_id: 'run.1',
        subject: 'run.1',
        updated_at: '2026-06-12T01:00:00.000Z',
      }),
    ];
    consoleState.data = CONSOLE_PROJECTION;
    render(<FlowRunConsole />);
    const [named, second, third] = names();
    expect(named).toBe('Release checks · invoice-export');
    // The name first: that is what one looks for.
    expect(second).toMatch(/^Small change · ./);
    expect(third).toMatch(/^Small change · ./);
    expect(second).not.toBe(third);
    expect(screen.getByText('Change and tests')).toBeTruthy();
    expect(
      document.querySelector('.flow-run-console__runs')?.textContent,
    ).not.toMatch(/run\.\d|small-change/);
  });

  test('an accepted exception is not drawn as a success', () => {
    runsState.data = [run({ status: 'accepted_by_exception' })];
    consoleState.data = {
      ...CONSOLE_PROJECTION,
      run: {
        ...CONSOLE_PROJECTION.run,
        definition_id: 'small-change',
        status: 'accepted_by_exception',
      },
      exceptions: [
        {
          id: 'ex.1',
          gate_id: 'implement-gate',
          reason: 'Known',
          authority: 'the owner',
          accepted_at: new Date().toISOString(),
        },
      ],
    };
    render(<FlowRunConsole />);
    const chips = document.querySelectorAll('.flow-run-console__status');
    expect(chips).toHaveLength(2);
    for (const chip of chips) {
      expect(chip.textContent).toBe('Exception accepted');
      expect(chip.outerHTML).toContain('neutral');
      expect(chip.outerHTML).not.toContain('positive');
    }
    expect(
      screen.getByText(
        'An exception was accepted. Station is checking the run.',
      ),
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: /check again/i })).toBeNull();
  });

  test('says once with what the run goes on after an exception', () => {
    runsState.data = [run({ status: 'active' })];
    const goesOn = {
      ...CONSOLE_PROJECTION,
      run: { ...CONSOLE_PROJECTION.run, status: 'active' },
      current_step: 'publish',
      gates: [],
      transitions: [{ gate_id: 'implement-gate' }],
      exceptions: [
        {
          id: 'ex.1',
          gate_id: 'implement-gate',
          reason: 'Known',
          authority: 'the owner',
          accepted_at: null,
        },
      ],
    };
    consoleState.data = goesOn;
    const view = render(<FlowRunConsole />);
    const line = 'An exception was accepted. The run goes on with “Publish”.';
    expect(screen.getByText(line)).toBeTruthy();
    expect(screen.queryByText('Now at Publish')).toBeNull();

    // Once the run has moved on, its place stands there as in every run.
    consoleState.data = { ...goesOn, transitions: [] };
    view.rerender(<FlowRunConsole />);
    expect(screen.queryByText(line)).toBeNull();
    expect(screen.getByText('Now at Publish')).toBeTruthy();
  });

  test('keeps the technical part closed until it is asked for', () => {
    runsState.data = RUNS;
    consoleState.data = CONSOLE_PROJECTION;
    render(<FlowRunConsole />);
    const summary = screen.getByText('evidence failed static checks');
    expect(summary.closest('[hidden]')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Check details' }));
    expect(summary.closest('[hidden]')).toBeNull();
    const evidence = screen.getByText('Evidence (3)');
    expect(evidence.closest('[hidden]')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Run details' }));
    expect(evidence.closest('[hidden]')).toBeNull();
  });
});
