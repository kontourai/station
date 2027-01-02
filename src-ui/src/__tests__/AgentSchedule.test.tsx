// @vitest-environment jsdom
/**
 * What an agent scheduled in a chat, as the person sees it: the in-chat notes
 * and approval card above the composer, and the "This chat" card's Scheduled
 * section. Rendered as the real components over the real hook; only the
 * network is stubbed, answering the exact envelope the agent-schedule route
 * produces (`ConversationAgentSchedule`).
 */
import type {
  AgentJobProposal,
  AgentWakeUp,
  ConversationAgentSchedule,
} from '@kontourai/station-contracts/agent-schedule';
import {
  AUTOMATION_PROPOSAL_UNTRUSTED_SINCE_COPY,
  type AutomationProposal,
} from '@kontourai/station-contracts/automation';
import { setClientCredentialResolver } from '@kontourai/station-sdk/client';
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
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { AgentScheduleNotes } from '../components/chat-dock/AgentScheduleNotes';
import { SessionScheduledSection } from '../components/chat-dock/SessionScheduledSection';
import { SchedulerJobDialogHost } from '../components/scheduler/SchedulerJobDialogHost';
import { schedulerJobDialogStore } from '../contexts/scheduler-job-dialog-store';
import { mountedDecisionSurfaces } from '../lib/custom-appearance/decision-surfaces';

const API = 'http://station.test';
const CONVERSATION = 'conv-1';
const authority = vi.hoisted(() => ({
  current: {
    apiBase: 'http://station.test',
    authorityKey: 'device-a',
    requiresEnrolledCredential: false,
    isCurrent: (): boolean => true,
  },
}));
vi.mock('../contexts/ApiBaseContext', () => ({
  useHostRequestAuthorityScope: () => authority.current,
}));
vi.mock('../contexts/AgentsContext', () => ({
  useAgents: () => [{ slug: 'writer', name: 'Writer' }],
  useAgentCatalogRead: () => ({ loaded: true, settled: true }),
}));
vi.mock('../contexts/ProjectsContext', () => ({
  useProjects: () => ({ projects: [{ id: 'demo', name: 'Demo project' }] }),
}));
const navigate = vi.hoisted(() => vi.fn());
vi.mock('../contexts/NavigationContext', () => ({
  useNavigation: () => ({ navigate }),
  useNavigationOptional: () => ({ navigate }),
}));
const scheduler = vi.hoisted(() => ({
  jobs: [] as unknown[],
  maySetUp: undefined as boolean | undefined,
  conversationTargets: false as boolean | undefined,
  run: vi.fn(),
  toggle: vi.fn(),
}));
const previewFlags = vi.hoisted(() => ({ on: new Set(['automation-steps']) }));
vi.mock('../hooks/useSurfaceVisibilityFlags', () => ({
  useSurfaceVisibilityFlags: () => previewFlags.on,
}));
vi.mock('../hooks/useScheduler', () => ({
  useSchedulerStatus: () => ({ data: { maySetUp: scheduler.maySetUp } }),
  useSchedulerProviders: () => ({ data: [] }),
  usePreviewSchedule: () => ({ data: [] }),
  useAddJob: () => ({ mutate: vi.fn() }),
  useEditJob: () => ({ mutate: vi.fn() }),
  useSchedulerJobs: () => ({
    data: scheduler.jobs,
    isSuccess: true,
    isError: false,
  }),
  useRunJob: () => ({ mutate: scheduler.run, isPending: false }),
  useToggleJob: () => ({ mutate: scheduler.toggle, isPending: false }),
  useScheduledConversationTargetCapability: () => ({
    data: scheduler.conversationTargets,
  }),
}));

vi.mock('@kontourai/station-sdk', async (original) => ({
  ...(await original<typeof import('@kontourai/station-sdk')>()),
  useAgentsQuery: () => ({
    isSuccess: true,
    isFetching: false,
    refetch: vi.fn(),
  }),
  useScheduledConversationTargetCapability: () => ({ data: true }),
  useSchedulerJobDisplayNameCapability: () => ({ data: true }),
}));
vi.mock('../components/modals/useNewChatSetupReturn', () => ({
  useNewChatSetupReturn: ({ onCancel }: { onCancel: () => void }) => ({
    close: onCancel,
    suspended: false,
    pending: false,
    begin: vi.fn(),
  }),
}));

const NOW = Date.parse('2026-10-20T14:00:00.000Z');
const wakeUp: AgentWakeUp = {
  id: 'w1',
  conversationId: CONVERSATION,
  dueAt: '2026-10-20T16:12:00.000Z',
  note: 'check the deploy',
  state: 'pending',
  createdAt: '2026-10-20T14:00:00.000Z',
  updatedAt: '2026-10-20T14:00:00.000Z',
};
/** A check-back an unconfined session's agent asked for. */
const waiting: AgentWakeUp = {
  ...wakeUp,
  id: 'w2',
  dueAt: '2026-10-20T15:30:00.000Z',
  note: 'Re-run the migration dry run and compare row counts.\nThen post the diff.',
  state: 'needs_approval',
};
const proposal: AgentJobProposal = {
  id: 'p1',
  conversationId: CONVERSATION,
  job: {
    name: 'hourly-digest',
    displayName: 'Hourly digest',
    schedule: { kind: 'every', everyMs: 3_600_000 },
    prompt: 'Summarize the last hour.',
    agent: 'writer',
  },
  rationale: 'You asked for hourly summaries.',
  state: 'open',
  createdAt: '2026-10-20T14:00:00.000Z',
  updatedAt: '2026-10-20T14:00:00.000Z',
};

/** The envelope the automation-proposal routes record (#4830). */
const automationProposal: AutomationProposal = {
  id: 'ap1',
  conversationId: CONVERSATION,
  kind: 'source',
  source: {
    kind: 'github-poll',
    name: 'ci',
    repository: 'acme/widgets',
    grants: [
      {
        projectId: 'local-project-a',
        agentId: 'writer',
        actions: ['dispatch-task'],
      },
    ],
  },
  description: {
    title: 'Watch acme/widgets on GitHub',
    watches:
      'Station checks acme/widgets for events its observing or live rules use. These can be completed workflow runs or, with the new item preview, new issues or pull requests.',
    opens:
      'Nothing by itself. Rules you add to this source may open Tasks for the agents below.',
    wakes: 'Agent writer in Project A (local-project-a)',
    authority:
      'It may let rules start a bounded Task (dispatch-task) and nothing else.',
    startsAs: 'Created disabled: it polls nothing until it is enabled.',
    ifEnabled: 'Enabled now: Station polls it.',
    untrusted:
      'This chat had read content written by others before the agent proposed this.',
  },
  untrustedContent: true,
  rationale: 'You asked to hear about CI failures.',
  state: 'open',
  createdAt: '2026-10-20T14:00:00.000Z',
  updatedAt: '2026-10-20T14:00:00.000Z',
};

/** A rule whose instructions run past any preview length. */
const LONG_INSTRUCTIONS = `${'Check the failing job and report. '.repeat(12)}END_OF_INSTRUCTIONS`;
const ruleProposal: AutomationProposal = {
  id: 'ap2',
  conversationId: CONVERSATION,
  kind: 'rule',
  rule: {
    name: 'CI <img src=x onerror=alert(1)>',
    sourceId: 'source-1',
    match: {
      type: 'github.workflow_run.completed',
      where: { 'run.conclusion': ['failure', 'timed_out'] },
    },
    action: {
      kind: 'dispatch-task',
      projectId: 'local-project-a',
      agentId: 'writer',
      instructions: LONG_INSTRUCTIONS,
      budget: { maxTurns: 4, maxTokens: 200_000, maxWallRuntimeMs: 1_800_000 },
    },
    rateLimit: { maxStartsPerHour: 2 },
  },
  description: {
    title: 'Open a Task when a matching GitHub run arrives',
    watches:
      'Completed GitHub Actions runs in acme/widgets, from an existing source.',
    opens: 'A Task in Project A (local-project-a) for a matching run.',
    wakes:
      "Agent writer in Project A (local-project-a), with the agent's instructions below.",
    authority: 'Asks before each tool call.',
    startsAs: 'Created observing.',
    ifEnabled: 'Live now.',
  },
  untrustedContent: false,
  untrustedContentNow: true,
  state: 'open',
  createdAt: '2026-10-20T14:00:00.000Z',
  updatedAt: '2026-10-20T14:00:00.000Z',
};

let schedule: ConversationAgentSchedule;
let approvalExpired: boolean;
let activationRefusal: string | undefined;
let creationRefusal: string | undefined;
let schedulerReplyLost: boolean;
let calls: Array<{ method: string; url: string; body?: unknown }>;

beforeEach(() => {
  vi.stubEnv('TZ', 'UTC');
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  schedule = { wakeUps: [wakeUp], jobProposals: [proposal], jobs: [] };
  calls = [];
  approvalExpired = false;
  activationRefusal = undefined;
  creationRefusal = undefined;
  schedulerReplyLost = false;
  scheduler.jobs = [];
  scheduler.conversationTargets = false;
  setClientCredentialResolver(() => ({
    origin: authority.current.apiBase,
    requestAuthority: authority.current,
  }));
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      const method = init?.method ?? 'GET';
      const body =
        typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
      calls.push({ method, url, ...(body ? { body } : {}) });
      if (
        method === 'GET' &&
        url === `${API}/api/orchestration/agent-schedule/${CONVERSATION}`
      )
        return Response.json({ success: true, data: schedule });
      if (
        method === 'GET' &&
        url.startsWith(`${API}/scheduler/jobs/preview-schedule?`)
      )
        return Response.json({
          success: true,
          data: ['2026-10-21T14:00:00.000Z'],
        });
      if (method === 'GET' && url === `${API}/scheduler/providers`)
        return Response.json({
          success: true,
          data: [
            {
              id: 'built-in',
              displayName: 'Built in',
              capabilities: ['proposal-approval-replay'],
            },
          ],
        });
      if (method === 'POST') {
        // The action took effect: the next read no longer lists it.
        if (url.endsWith('/wake-ups/w1/cancel')) {
          schedule = { ...schedule, wakeUps: [] };
          return Response.json({ success: true, data: { canceled: true } });
        }
        if (url.endsWith('/wake-ups/w2/approve')) {
          if (approvalExpired) {
            schedule = { ...schedule, wakeUps: [] };
            return Response.json(
              {
                success: false,
                code: 'wake_up_settled',
                error: 'Its time has passed.',
              },
              { status: 409 },
            );
          }
          schedule = {
            ...schedule,
            wakeUps: schedule.wakeUps.map((item) =>
              item.id === 'w2'
                ? { ...item, state: 'pending', approved: true }
                : item,
            ),
          };
          return Response.json({ success: true, data: schedule.wakeUps[0] });
        }
        if (url.endsWith('/wake-ups/w2/decline')) {
          schedule = {
            ...schedule,
            wakeUps: schedule.wakeUps.filter((item) => item.id !== 'w2'),
          };
          return Response.json({ success: true, data: { canceled: true } });
        }
        if (
          url.endsWith('/automation-proposals/ap1/confirm') ||
          url.endsWith('/automation-proposals/ap2/confirm')
        ) {
          if (creationRefusal)
            return Response.json(
              {
                success: false,
                code: 'automation_proposal_binding_changed',
                error: creationRefusal,
              },
              { status: 409 },
            );
          const proposed = url.endsWith('/ap1/confirm')
            ? automationProposal
            : ruleProposal;
          const createdId = `${proposed.kind}-proposal-1`;
          schedule = { ...schedule, automationProposals: [] };
          return Response.json({
            success: true,
            data: {
              proposal: {
                ...proposed,
                state: 'confirmed',
                createdId,
              },
              createdId,
              enabled: body?.enable === true && activationRefusal === undefined,
              untrustedContentAtConfirm: false,
              ...(activationRefusal ? { message: activationRefusal } : {}),
            },
          });
        }
        if (url.endsWith('/automation-proposals/ap1/decline')) {
          schedule = { ...schedule, automationProposals: [] };
          return Response.json({ success: true, data: { ok: true } });
        }
        if (url.endsWith('/job-proposals/p1/decline')) {
          schedule = { ...schedule, jobProposals: [] };
          return Response.json({ success: true, data: { declined: true } });
        }
        if (url === `${API}/scheduler/jobs`) {
          if (schedulerReplyLost) return new Response(null, { status: 502 });
          schedule = {
            ...schedule,
            jobProposals: [],
            jobs: [
              {
                proposalId: 'p1',
                name: 'hourly-digest',
                jobId: 'stored-job-id',
              },
            ],
          };
          return Response.json({
            success: true,
            data: {
              output: 'created',
              name: 'hourly-digest',
              jobId: 'stored-job-id',
            },
          });
        }
      }
      return Response.json(
        { success: false, error: 'unmodeled' },
        { status: 404 },
      );
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  setClientCredentialResolver(undefined);
});

function mount(node: ReactNode) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>{node}</QueryClientProvider>,
  );
}

const posts = () => calls.filter((call) => call.method === 'POST');

/**
 * A row's own grow-in finishing. jsdom has no `AnimationEvent`, so React
 * listens for the prefixed name there (a browser fires `animationend`).
 */
function finishAnimation(node: Element) {
  node.dispatchEvent(new Event('webkitAnimationEnd', { bubbles: true }));
}

/** The row's own collapse finishing (React reads `propertyName` natively). */
function finishTransition(node: Element, propertyName: string) {
  const event = new Event('transitionend', { bubbles: true });
  Object.assign(event, { propertyName });
  node.dispatchEvent(event);
}

describe('an Automation proposal waits for the person (#4830)', () => {
  beforeEach(() => {
    schedule = {
      wakeUps: [],
      jobProposals: [],
      jobs: [],
      automationProposals: [automationProposal],
    };
  });

  test('the card shows Station’s description and the untrusted-content label', async () => {
    mount(<AgentScheduleNotes conversationId={CONVERSATION} openTurnId="1" />);
    const card = await screen.findByRole('region', {
      name: 'Proposed automation source: Watch acme/widgets on GitHub',
    });
    for (const line of [
      automationProposal.description.watches,
      automationProposal.description.opens,
      automationProposal.description.wakes,
      automationProposal.description.authority,
      automationProposal.description.startsAs,
    ])
      expect(card.textContent).toContain(line);
    expect(screen.getByRole('note').textContent).toBe(
      automationProposal.description.untrusted,
    );
    expect(card.textContent).toContain('You asked to hear about CI failures.');
  });

  test('Confirm shows that a source was saved and turned on when requested', async () => {
    mount(<AgentScheduleNotes conversationId={CONVERSATION} openTurnId="1" />);
    fireEvent.click(
      await screen.findByRole('checkbox', { name: 'Turn it on now' }),
    );
    expect(
      screen.getByText(automationProposal.description.ifEnabled),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
    await waitFor(() =>
      expect(posts()).toEqual([
        {
          method: 'POST',
          url: `${API}/api/orchestration/agent-schedule/${CONVERSATION}/automation-proposals/ap1/confirm`,
          body: { enable: true },
        },
      ]),
    );
    expect((await screen.findByRole('status')).textContent).toContain(
      'Source saved and turned on.',
    );
  });

  test.each([
    ['source', automationProposal, 'Source saved and still disabled.'],
    ['rule', ruleProposal, 'Rule saved and still observing.'],
  ] as const)(
    'retains the saved %s outcome after requested activation fails',
    async (_kind, proposed, expectedStatus) => {
      schedule = { ...schedule, automationProposals: [proposed] };
      activationRefusal = 'The Agent or its Project access changed.';
      const user = userEvent.setup();
      mount(
        <AgentScheduleNotes conversationId={CONVERSATION} openTurnId="1" />,
      );
      const toggle = await screen.findByRole('checkbox', {
        name: 'Turn it on now',
      });
      toggle.focus();
      await user.keyboard(' ');
      await user.tab();
      await user.tab();
      expect(document.activeElement).toBe(
        screen.getByRole('button', { name: 'Confirm' }),
      );
      await user.keyboard('{Enter}');

      await waitFor(() => {
        expect(screen.queryByRole('button', { name: 'Confirm' })).toBeNull();
      });
      const result = screen.getByRole('status');
      expect(result.textContent).toContain(expectedStatus);
      expect(result.textContent).toContain(activationRefusal);
      expect(result.textContent).toContain(`${proposed.kind}-proposal-1`);
      expect(result.textContent).toContain('with the Station operator');
      expect(posts()).toHaveLength(1);
    },
  );

  test('a binding refusal leaves the proposal open with a recovery step', async () => {
    creationRefusal = 'The Agent changed. Decline it and ask the agent again.';
    mount(<AgentScheduleNotes conversationId={CONVERSATION} openTurnId="1" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Confirm' }));
    expect((await screen.findByRole('alert')).textContent).toBe(
      'The reviewed Agent or its Project access changed. Decline it and ask the Agent again.',
    );
    expect(screen.getByRole('button', { name: 'Decline' })).toBeTruthy();
    expect(screen.queryByRole('status')).toBeNull();
  });

  test('what the agent wrote is set apart, and its instructions open whole', async () => {
    schedule = { ...schedule, automationProposals: [ruleProposal] };
    mount(<AgentScheduleNotes conversationId={CONVERSATION} openTurnId="1" />);
    const written = await screen.findByRole('region', {
      name: 'Written by the agent',
    });
    expect(written.textContent).toContain(ruleProposal.rule.name);
    expect(written.textContent).toContain(
      'run.conclusion = failure | timed_out',
    );
    // Station's sentences carry none of it.
    const facts = screen.getByText(ruleProposal.description.title);
    expect(facts.textContent).not.toContain('<img');
    // Folded until asked, then the whole text, to its last word.
    expect(screen.queryByText(/END_OF_INSTRUCTIONS/)).toBeNull();
    const toggle = screen.getByRole('button', {
      name: /Instructions the agent will be given/,
    });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(toggle);
    const region = screen.getByRole('region', {
      name: 'Instructions the agent will be given',
    });
    expect(region.textContent).toBe(LONG_INSTRUCTIONS);
  });

  const OPENS_WITHOUT_STEPS =
    'A Task in Project A (local-project-a) for a matching run, at most 2 per hour.';
  const OPENS_STEPS =
    "The Task runs in 2 steps: after each step but the last it asks you the agent's question below and waits up to 7 days. Only your answer starts the next step.";
  const AUTHORITY_WITHOUT_STEPS =
    'Asks before acting (approval mode ask) and never has full access. Each run is limited to 4 turns, 200,000 tokens and 30 minutes.';
  const AUTHORITY_STEPS =
    'Answers in text and cannot use tools: it has no approval mode and never has full access. Each run is limited to 4 turns, 200,000 tokens and 30 minutes.';
  /** One fact of the card, as a person reads it. */
  const factText = (name: string) =>
    screen.getByText(name).nextElementSibling?.textContent;
  const opensText = () => factText('Opens');

  test.each([
    ['github.issue.opened', 'issue.author_association', 'issue'],
    [
      'github.pull_request.opened',
      'pull_request.author_association',
      'pull request',
    ],
  ] as const)(
    'the %s card shows the trigger and keeps the agent’s conditions separate',
    async (type, field, item) => {
      const description = {
        ...ruleProposal.description,
        title: `Open a Task when a matching ${item} is opened`,
        watches: `New ${item}s in acme/widgets, from an existing source, when every condition the agent wrote below matches.`,
        opens: `A Task in Project A (local-project-a) for each matching ${item}, at most 2 per hour.`,
        startsAs: `Created observing: it records what it would have done for each matching ${item} but never starts a Task.`,
        ifEnabled: `Live now: matching ${item}s open Tasks once its source is enabled and GitHub automation observations, GitHub automation Tasks and GitHub new issue and pull request triggers are on in Feature previews.`,
      };
      schedule = {
        ...schedule,
        automationProposals: [
          {
            ...ruleProposal,
            description,
            rule: {
              ...ruleProposal.rule,
              match: { type, where: { [field]: ['OWNER', 'MEMBER'] } },
            },
          },
        ],
      };
      mount(
        <AgentScheduleNotes conversationId={CONVERSATION} openTurnId="1" />,
      );
      await screen.findByRole('region', {
        name: `Proposed automation rule: ${description.title}`,
      });
      expect(factText('Watches')).toBe(description.watches);
      expect(opensText()).toBe(description.opens);
      expect(factText('Starts')).toBe(description.startsAs);
      expect(
        screen.getByRole('region', { name: 'Written by the agent' })
          .textContent,
      ).toContain(`${field} = OWNER | MEMBER`);
      fireEvent.click(screen.getByRole('checkbox', { name: 'Turn it on now' }));
      expect(factText('Starts')).toBe(description.ifEnabled);
      expect(posts()).toEqual([]);
    },
  );

  test('a proposed rule’s steps are shown with what the agent wrote; a rule without steps shows none (#5869)', async () => {
    schedule = {
      ...schedule,
      automationProposals: [
        {
          ...ruleProposal,
          rule: {
            ...ruleProposal.rule,
            action: {
              kind: 'dispatch-task',
              projectId: ruleProposal.rule.action.projectId,
              agentId: ruleProposal.rule.action.agentId,
              instructions: ruleProposal.rule.action.instructions,
              budget: ruleProposal.rule.action.budget,
              steps: [
                {
                  id: 'look',
                  instructions: 'Find the cause.',
                  ask: {
                    question: 'Open a fix?',
                    choices: [
                      { id: 'yes', label: 'Open it', next: 'continue' },
                      { id: 'no', label: 'Leave it', next: 'stop' },
                    ],
                  },
                },
                { id: 'act', instructions: 'Open the pull request.' },
              ],
            },
          },
          // As the server describes a rule in steps: what the rule opens,
          // and its own sentence about the steps and the wait.
          description: {
            ...ruleProposal.description,
            opens: OPENS_WITHOUT_STEPS,
            opensSteps: OPENS_STEPS,
            authority: AUTHORITY_WITHOUT_STEPS,
            authoritySteps: AUTHORITY_STEPS,
          },
        },
      ],
    };
    const view = mount(
      <AgentScheduleNotes conversationId={CONVERSATION} openTurnId="1" />,
    );
    const written = await screen.findByRole('region', {
      name: 'Written by the agent',
    });
    // Station's sentence about the steps follows what the rule opens.
    expect(opensText()).toBe(`${OPENS_WITHOUT_STEPS} ${OPENS_STEPS}`);
    // And what a rule in steps may do replaces the line of a rule without.
    expect(factText('Authority')).toBe(AUTHORITY_STEPS);
    const steps = within(written).getByTestId('automation-step-list');
    expect(
      within(steps)
        .getAllByRole('listitem')
        .map((item) => item.textContent),
    ).toEqual([
      'Find the cause. Then asks: Open a fix? (Open it: continues; Leave it: stops)',
      'Open the pull request.',
    ]);
    view.unmount();
    // With the steps preview off the same proposal lists no steps.
    previewFlags.on = new Set();
    try {
      const off = mount(
        <AgentScheduleNotes conversationId={CONVERSATION} openTurnId="off" />,
      );
      const card = await screen.findByRole('region', {
        name: 'Written by the agent',
      });
      expect(screen.queryByTestId('automation-step-list')).toBeNull();
      expect(within(card).queryByText('Steps')).toBeNull();
      // Nor does Station's own description say anything of steps or of a
      // wait: it reads as the card of the same rule without steps.
      expect(opensText()).toBe(OPENS_WITHOUT_STEPS);
      // The description this card was handed still carries both stepped
      // sentences; the card shows neither.
      expect(factText('Authority')).toBe(AUTHORITY_WITHOUT_STEPS);
      expect(document.body.textContent).not.toMatch(
        /runs in 2 steps|Only your answer starts the next step|Answers in text/,
      );
      off.unmount();
    } finally {
      previewFlags.on = new Set(['automation-steps']);
    }
    schedule = { ...schedule, automationProposals: [ruleProposal] };
    mount(<AgentScheduleNotes conversationId={CONVERSATION} openTurnId="2" />);
    await screen.findByRole('region', { name: 'Written by the agent' });
    expect(screen.queryByTestId('automation-step-list')).toBeNull();
  });

  test.each([
    ['on', ['automation-steps']],
    ['off', []],
  ])(
    'with the steps preview %s, a rule outside authors can start says who, as a warning (#5869)',
    async (_label, flags) => {
      const OUTSIDE =
        'People outside the repository can start this: past contributors and first-time contributors. The Agent will read what they wrote, in a chat other chats’ Agents can’t read, and that can’t be forked or shared.';
      previewFlags.on = new Set(flags);
      try {
        schedule = {
          ...schedule,
          automationProposals: [
            {
              ...ruleProposal,
              untrustedContent: false,
              untrustedContentNow: false,
              description: {
                ...ruleProposal.description,
                authority: AUTHORITY_WITHOUT_STEPS,
                authoritySteps: AUTHORITY_STEPS,
                outsideAuthors: OUTSIDE,
              },
            },
          ],
        };
        mount(<AgentScheduleNotes conversationId={CONVERSATION} />);
        const note = await screen.findByRole('note');
        expect(note.textContent).toBe(OUTSIDE);
        expect(note.className).toBe('agent-schedule-card__untrusted');
      } finally {
        previewFlags.on = new Set(['automation-steps']);
      }
    },
  );

  test('a chat marked after the agent proposed shows the since-then warning', async () => {
    schedule = { ...schedule, automationProposals: [ruleProposal] };
    mount(<AgentScheduleNotes conversationId={CONVERSATION} openTurnId="1" />);
    expect((await screen.findByRole('note')).textContent).toBe(
      AUTOMATION_PROPOSAL_UNTRUSTED_SINCE_COPY,
    );
  });

  test('a proposal from a chat that read no untrusted content has no label', async () => {
    const { untrusted: _untrusted, ...description } =
      automationProposal.description;
    schedule = {
      ...schedule,
      automationProposals: [
        { ...automationProposal, untrustedContent: false, description },
      ],
    };
    mount(<AgentScheduleNotes conversationId={CONVERSATION} openTurnId="1" />);
    await screen.findByRole('button', { name: 'Confirm' });
    // Custom CSS is held off while this decision is on screen.
    expect(mountedDecisionSurfaces()).toContain('automation-proposal');
    expect(screen.queryByRole('note')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Decline' }));
    await waitFor(() =>
      expect(posts()).toEqual([
        {
          method: 'POST',
          url: `${API}/api/orchestration/agent-schedule/${CONVERSATION}/automation-proposals/ap1/decline`,
        },
      ]),
    );
  });
});

describe('in-chat notes', () => {
  test('a check-back reads as one quiet line with its local time, and Cancel cancels it on the server', async () => {
    mount(<AgentScheduleNotes conversationId={CONVERSATION} openTurnId="1" />);
    const note = await screen.findByText(/Checking back at/);
    expect(note.textContent).toBe('Checking back at 4:12 PM');
    expect(note.closest('[title]')?.getAttribute('title')).toBe(
      'check the deploy',
    );
    fireEvent.click(
      screen.getByRole('button', { name: 'Cancel check-back at 4:12 PM' }),
    );
    await waitFor(() =>
      expect(posts()).toEqual([
        {
          method: 'POST',
          url: `${API}/api/orchestration/agent-schedule/${CONVERSATION}/wake-ups/w1/cancel`,
        },
      ]),
    );
    // The row leaves once the server no longer lists it.
    await waitFor(
      () => expect(screen.queryByText(/Checking back at/)).toBeNull(),
      {
        timeout: 2_000,
      },
    );
  });

  test('a proposed automation uses the proposal frame with its name, tag, facts and activation note', async () => {
    mount(<AgentScheduleNotes conversationId={CONVERSATION} openTurnId="1" />);
    const card = await screen.findByRole('region', {
      name: 'Hourly digest',
    });
    expect(
      within(card).getByRole('heading', { name: 'Hourly digest' }),
    ).toBeTruthy();
    expect(within(card).getByText('Proposed')).toBeTruthy();
    expect(card.textContent).toContain(
      'Every 1 hour. First run about 1 hour after you create it.',
    );
    expect(card.textContent).toContain('An output file · Writer');
    expect(card.textContent).toContain('Nothing runs until you create it.');
    expect(card.textContent).toContain('Summarize the last hour.');
    expect(card.textContent).toContain('You asked for hourly summaries.');
  });

  test('Approve is the person’s own scheduler create, naming the proposal, with exactly the proposed job', async () => {
    mount(<AgentScheduleNotes conversationId={CONVERSATION} openTurnId="1" />);
    await screen.findByRole('button', { name: 'Create automation' });
    // Custom CSS is held off while this decision is on screen.
    expect(mountedDecisionSurfaces()).toContain('job-proposal');
    fireEvent.click(
      await screen.findByRole('button', { name: 'Create automation' }),
    );
    await waitFor(() =>
      expect(posts()).toEqual([
        {
          method: 'POST',
          url: `${API}/scheduler/jobs`,
          body: {
            ...proposal.job,
            proposalId: 'p1',
            requestKey: expect.any(String),
          },
        },
      ]),
    );
    const open = await screen.findByRole('button', { name: 'Open automation' });
    fireEvent.click(open);
    await waitFor(() =>
      expect(navigate).toHaveBeenCalledWith(
        '/automations/hourly-digest?jobId=stored-job-id',
      ),
    );
  });

  test('a fresh chat mount shows the recovered job and opens its receipt without approving again', async () => {
    schedule = {
      wakeUps: [],
      jobProposals: [],
      jobs: [
        { proposalId: 'p1', name: 'hourly-digest', jobId: 'stored-job-id' },
      ],
    };
    mount(<AgentScheduleNotes conversationId={CONVERSATION} />);
    fireEvent.click(
      await screen.findByRole('button', { name: 'Open automation' }),
    );
    await waitFor(() =>
      expect(navigate).toHaveBeenCalledWith(
        '/automations/hourly-digest?jobId=stored-job-id',
      ),
    );
    expect(posts()).toHaveLength(0);
  });

  test('a pending approval after reload can be checked without creating or closing it again', async () => {
    schedule = {
      wakeUps: [],
      jobs: [],
      jobProposals: [{ ...proposal, approvalPending: true }],
    };
    mount(<AgentScheduleNotes conversationId={CONVERSATION} />);
    const card = await screen.findByRole('region', { name: 'Hourly digest' });
    expect(
      within(card).queryByRole('button', { name: 'Create automation' }),
    ).toBeNull();
    expect(within(card).queryByRole('button', { name: 'Not now' })).toBeNull();
    fireEvent.click(within(card).getByRole('button', { name: 'Check' }));
    expect(
      await within(card).findByText(
        'Station hasn’t confirmed this proposal yet.',
      ),
    ).toBeTruthy();
    schedule = {
      wakeUps: [],
      jobProposals: [],
      jobs: [
        {
          proposalId: proposal.id,
          name: 'hourly-digest',
          jobId: 'committed-job-id',
        },
      ],
    };
    fireEvent.click(within(card).getByRole('button', { name: 'Check' }));
    expect(await within(card).findByText('Created')).toBeTruthy();
    expect(posts()).toHaveLength(0);
  });

  test('Not now records it on the server and creates nothing', async () => {
    mount(<AgentScheduleNotes conversationId={CONVERSATION} openTurnId="1" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Not now' }));
    await waitFor(() =>
      expect(posts()).toEqual([
        {
          method: 'POST',
          url: `${API}/api/orchestration/agent-schedule/${CONVERSATION}/job-proposals/p1/decline`,
        },
      ]),
    );
    expect(posts().some((call) => call.url.endsWith('/scheduler/jobs'))).toBe(
      false,
    );
    expect(await screen.findByText('Not created')).toBeTruthy();
  });

  test('When reads as a sentence with the server’s first run in the exact schedule zone', async () => {
    schedule = {
      wakeUps: [],
      jobs: [],
      jobProposals: [
        {
          ...proposal,
          job: {
            ...proposal.job,
            schedule: {
              kind: 'cron',
              expr: '0 8 * * 1-5',
              timezone: 'America/Denver',
            },
          },
        },
      ],
    };
    mount(<AgentScheduleNotes conversationId={CONVERSATION} openTurnId="1" />);
    const card = await screen.findByRole('region', { name: 'Hourly digest' });
    const when = await within(card).findByText(
      /^Weekdays at 8:00 AM.*First run Wed, Oct 21, 8:00 AM/,
    );
    expect(when.textContent).toMatch(
      /^Weekdays at 8:00 AM, Denver time\. First run/,
    );
    expect(within(card).queryByText('0 8 * * 1-5')).toBeNull();
    const preview = calls.find(({ url }) => url.includes('/preview-schedule'))!;
    expect(new URL(preview.url).searchParams.get('timezone')).toBe(
      'America/Denver',
    );
  });

  test('Edit first binds the prefilled job to the proposing Station and opens with the chat’s actual agent', async () => {
    schedule = {
      wakeUps: [],
      jobs: [],
      jobProposals: [
        {
          ...proposal,
          job: {
            ...proposal.job,
            target: { kind: 'conversation', conversationId: CONVERSATION },
          },
        },
      ],
    };
    mount(
      <AgentScheduleNotes
        conversationId={CONVERSATION}
        openTurnId="1"
        chatAgent={{ name: 'Chat assistant', engine: 'Example engine' }}
      />,
    );
    expect(await screen.findByText('This chat · Chat assistant')).toBeTruthy();
    fireEvent.click(await screen.findByRole('button', { name: 'Edit first' }));
    const request = schedulerJobDialogStore.getSnapshot()!;
    expect(request.authority).toBe(authority.current);
    expect(request.prefill).toMatchObject({
      name: 'Hourly digest',
      schedule: proposal.job.schedule,
      conversationId: CONVERSATION,
      chatAgent: { name: 'Chat assistant', engine: 'Example engine' },
    });
    expect(posts()).toHaveLength(0);
    schedulerJobDialogStore.close(request);
  });

  test('the mounted proposal form loses its actions when its project preview or Station is withdrawn', async () => {
    const sourceScope = authority.current;
    let current = true;
    authority.current = { ...sourceScope, isCurrent: () => current };
    previewFlags.on.add('project-schedules');
    schedulerReplyLost = true;
    schedule = {
      wakeUps: [],
      jobs: [],
      jobProposals: [
        { ...proposal, job: { ...proposal.job, projectId: 'demo' } },
      ],
    };
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const view = () => (
      <QueryClientProvider client={client}>
        <AgentScheduleNotes conversationId={CONVERSATION} openTurnId="1" />
        <SchedulerJobDialogHost />
      </QueryClientProvider>
    );
    const mounted = render(view());
    try {
      const card = await screen.findByRole('region', { name: 'Hourly digest' });
      expect(
        within(card).getByText('A new task in Demo project · Writer'),
      ).toBeTruthy();
      fireEvent.click(within(card).getByRole('button', { name: 'Edit first' }));
      const form = await screen.findByRole('dialog', {
        name: 'New automation',
      });
      expect(
        within(form).getByRole('button', { name: 'Create automation' }),
      ).toHaveProperty('disabled', false);
      fireEvent.click(
        within(form).getByRole('button', { name: 'Create automation' }),
      );
      await within(form).findByRole('button', { name: 'Check' });
      expect(posts()).toHaveLength(1);

      previewFlags.on.delete('project-schedules');
      mounted.rerender(view());
      expect(
        within(form).getByRole('button', { name: 'Create automation' }),
      ).toHaveProperty('disabled', true);
      expect(within(form).queryByRole('button', { name: 'Check' })).toBeNull();
      expect(posts()).toHaveLength(1);

      current = false;
      authority.current = {
        ...sourceScope,
        apiBase: 'http://second-station.test',
        authorityKey: 'device-b',
      };
      mounted.rerender(view());
      await waitFor(() =>
        expect(
          screen.queryByRole('dialog', { name: 'New automation' }),
        ).toBeNull(),
      );
      expect(schedulerJobDialogStore.getSnapshot()).toBeNull();
      expect(posts()).toHaveLength(1);
    } finally {
      previewFlags.on.delete('project-schedules');
      authority.current = sourceScope;
      const open = schedulerJobDialogStore.getSnapshot();
      if (open) schedulerJobDialogStore.close(open);
    }
  });

  test('a canceled check-back collapses in place, inert, and unmounts when its fade ends', async () => {
    mount(<AgentScheduleNotes conversationId={CONVERSATION} openTurnId="1" />);
    await screen.findByText(/Checking back at/);
    fireEvent.click(
      screen.getByRole('button', { name: 'Cancel check-back at 4:12 PM' }),
    );
    const row = await waitFor(() => {
      const item = screen
        .getByText(/Checking back at/)
        .closest('.agent-schedule-notes__item');
      expect(item?.getAttribute('data-phase')).toBe('exiting');
      return item!;
    });
    expect(row.hasAttribute('inert')).toBe(true);
    // The height transition ending first does not cut the fade short.
    await act(async () => finishTransition(row, 'grid-template-rows'));
    expect(screen.queryByText(/Checking back at/)).not.toBeNull();
    // Settled by the transition itself, not by the fallback timer.
    await act(async () => finishTransition(row, 'opacity'));
    expect(screen.queryByText(/Checking back at/)).toBeNull();
    // The proposal card it sat beside stays put.
    expect(screen.getByRole('region', { name: 'Hourly digest' })).toBeTruthy();
  });

  test('a check-back waiting for the person is a card with its time and its whole note; Approve and Decline go to its own routes', async () => {
    schedule = { wakeUps: [waiting], jobProposals: [], jobs: [] };
    mount(<AgentScheduleNotes conversationId={CONVERSATION} openTurnId="1" />);
    const card = await screen.findByRole('region', {
      name: 'Approve check-back by 3:30 PM',
    });
    expect(card.querySelector('.agent-schedule-card__title')?.textContent).toBe(
      'Approve check-back by 3:30 PM',
    );
    // The note, whole: what the agent will be sent back.
    expect(screen.getByRole('region', { name: 'Note' }).textContent).toBe(
      waiting.note,
    );
    // Not the quiet armed line.
    expect(screen.queryByText(/Checking back at/)).toBeNull();
    // Custom CSS is held off while this decision is on screen.
    expect(mountedDecisionSurfaces()).toContain('check-back-approval');
    fireEvent.click(screen.getByRole('button', { name: 'Approve' }));
    await waitFor(() =>
      expect(posts()).toEqual([
        {
          method: 'POST',
          url: `${API}/api/orchestration/agent-schedule/${CONVERSATION}/wake-ups/w2/approve`,
        },
      ]),
    );
    // Approved: it becomes the armed line.
    expect((await screen.findByText(/Checking back at/)).textContent).toBe(
      'Checking back at 3:30 PM',
    );
  });

  test('a late approval explains expiry after Station removes the check-back', async () => {
    schedule = { wakeUps: [waiting], jobProposals: [], jobs: [] };
    mount(<AgentScheduleNotes conversationId={CONVERSATION} openTurnId="1" />);
    const approve = await screen.findByRole('button', { name: 'Approve' });
    approvalExpired = true;
    fireEvent.click(approve);

    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull(),
    );
    expect((await screen.findByRole('alert')).textContent).toContain(
      'Its time has passed.',
    );
  });

  test('Decline on a waiting check-back declines it on the server', async () => {
    schedule = { wakeUps: [waiting], jobProposals: [], jobs: [] };
    mount(<AgentScheduleNotes conversationId={CONVERSATION} openTurnId="1" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Decline' }));
    await waitFor(() =>
      expect(posts()).toEqual([
        {
          method: 'POST',
          url: `${API}/api/orchestration/agent-schedule/${CONVERSATION}/wake-ups/w2/decline`,
        },
      ]),
    );
  });

  test('the proposal’s instructions are shown whole, in a region the keyboard can scroll', async () => {
    const long = Array.from({ length: 30 }, (_, i) => `Step ${i + 1}.`).join(
      '\n',
    );
    schedule = {
      wakeUps: [],
      jobProposals: [{ ...proposal, job: { ...proposal.job, prompt: long } }],
      jobs: [],
    };
    mount(<AgentScheduleNotes conversationId={CONVERSATION} openTurnId="1" />);
    const card = await screen.findByRole('region', {
      name: 'Hourly digest',
    });
    expect(within(card).queryByRole('button', { name: 'Show all' })).toBeNull();
    const prompt = within(card).getByRole('region', { name: 'What it does' });
    expect(prompt.textContent).toBe(long);
    expect(prompt.className).toBe('agent-schedule-card__prompt');
    prompt.focus();
    expect(document.activeElement).toBe(prompt);
    expect(card.querySelector('.action-row__status')).toBeNull();
    expect(card.querySelector('.job-proposal-card__actions')).toBeNull();
  });

  test('rows already there when the chat opens are shown at rest; only a later arrival grows in', async () => {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const view = render(
      <QueryClientProvider client={client}>
        <AgentScheduleNotes conversationId={CONVERSATION} openTurnId="1" />
      </QueryClientProvider>,
    );
    const first = (await screen.findByText(/Checking back at/)).closest(
      '.agent-schedule-notes__item',
    )!;
    expect(first.getAttribute('data-phase')).toBe('present');
    schedule = { ...schedule, wakeUps: [wakeUp, waiting] };
    view.rerender(
      <QueryClientProvider client={client}>
        <AgentScheduleNotes conversationId={CONVERSATION} openTurnId="2" />
      </QueryClientProvider>,
    );
    const arrived = await waitFor(() => {
      const item = screen
        .getByRole('region', { name: 'Approve check-back by 3:30 PM' })
        .closest('.agent-schedule-notes__item');
      expect(item?.getAttribute('data-phase')).toBe('entering');
      return item!;
    });
    await act(async () => finishAnimation(arrived));
    expect(arrived.getAttribute('data-phase')).toBe('present');
  });

  test('nothing scheduled renders nothing', async () => {
    schedule = { wakeUps: [], jobProposals: [], jobs: [] };
    const view = mount(
      <AgentScheduleNotes conversationId={CONVERSATION} openTurnId="1" />,
    );
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(view.container.innerHTML).toBe('');
  });
});

describe('the "This chat" card’s Automations section', () => {
  const wrap = (action: () => void) => action();

  test('a deleted approval never offers an action for a replacement sharing its slug', async () => {
    schedule = {
      wakeUps: [],
      jobProposals: [],
      jobs: [{ proposalId: 'old', name: 'nightly', jobId: 'original-id' }],
    };
    scheduler.jobs = [
      {
        name: 'nightly',
        displayName: 'Replacement job',
        provider: 'built-in',
        prompt: 'Different work',
        enabled: true,
        unattendedPrincipal: { kind: 'scheduled-job', jobId: 'replacement-id' },
      },
    ];
    mount(
      <SessionScheduledSection conversationId={CONVERSATION} wrap={wrap} />,
    );
    const section = await screen.findByRole('region', { name: 'Automations' });
    expect(within(section).getByText('Deleted')).toBeTruthy();
    expect(
      within(section).queryByRole('button', { name: /Replacement job/ }),
    ).toBeNull();
    expect(within(section).queryByRole('switch')).toBeNull();
    expect(scheduler.run).not.toHaveBeenCalled();
    expect(scheduler.toggle).not.toHaveBeenCalled();
  });

  test('lists the check-back, the proposal and an approved job, each with its own actions', async () => {
    schedule = {
      wakeUps: [wakeUp],
      jobProposals: [proposal],
      jobs: [{ proposalId: 'p0', name: 'nightly', jobId: 'nightly-id' }],
      automations: [{ name: 'nightly', jobId: 'nightly-id', enabled: false }],
      usageLimitResume: {
        threadId: 'session-1',
        dueAt: '2026-10-20T15:00:00.000Z',
        autoResume: true,
      },
    };
    scheduler.jobs = [
      {
        name: 'nightly',
        provider: 'built-in',
        target: { kind: 'conversation', conversationId: CONVERSATION },
        unattendedPrincipal: { kind: 'scheduled-job', jobId: 'nightly-id' },
        prompt: 'p',
        enabled: false,
        schedule: { kind: 'every', everyMs: 3_600_000 },
      },
    ];
    mount(
      <SessionScheduledSection conversationId={CONVERSATION} wrap={wrap} />,
    );
    const section = await screen.findByRole('region', { name: 'Automations' });
    expect(section.textContent).toContain('check the deploy');
    expect(section.textContent).toContain('Check-back at 4:12 PM');
    expect(section.textContent).toContain('Resume after usage limit');
    expect(section.textContent).toContain('At 3:00 PM');
    expect(section.textContent).toContain('Needs your approval');
    expect(section.textContent).toContain('Every 1 hour · Paused');
    expect(section.textContent).not.toContain('· paused');

    fireEvent.click(screen.getByRole('button', { name: 'Run nightly now' }));
    expect(scheduler.run).toHaveBeenCalledWith({
      target: 'nightly',
      jobId: 'nightly-id',
      requestKey: expect.any(String),
      requestScope: authority.current,
    });
    fireEvent.click(screen.getByRole('switch', { name: 'nightly on' }));
    expect(scheduler.toggle).toHaveBeenCalledWith({
      target: 'nightly',
      enabled: true,
      jobId: 'nightly-id',
      requestScope: authority.current,
    });
    const open = vi.spyOn(schedulerJobDialogStore, 'open');
    fireEvent.click(screen.getByRole('button', { name: 'Edit nightly' }));
    expect(open).toHaveBeenCalledWith(
      expect.objectContaining({
        job: scheduler.jobs[0],
        jobId: 'nightly-id',
        authority: authority.current,
      }),
    );
    open.mockRestore();
    fireEvent.click(screen.getByRole('button', { name: 'All automations' }));
    expect(navigate).toHaveBeenCalledWith('/automations');
  });

  test('offers none to somebody whose automation would not run', async () => {
    scheduler.conversationTargets = true;
    scheduler.maySetUp = false;
    schedule = { wakeUps: [], jobProposals: [], jobs: [] };
    try {
      mount(
        <SessionScheduledSection conversationId={CONVERSATION} wrap={wrap} />,
      );
      await screen.findByRole('button', { name: 'All automations' });
      expect(
        screen.queryByRole('button', { name: 'New automation' }),
      ).toBeNull();
    } finally {
      scheduler.maySetUp = undefined;
    }
  });

  // A host that runs automations in a chat offers one for this chat even
  // when nothing is listed, opening the form with "This chat" chosen.
  test('offers a new automation for this chat when the host supports it', async () => {
    scheduler.conversationTargets = true;
    schedule = { wakeUps: [], jobProposals: [], jobs: [] };
    const open = vi.spyOn(schedulerJobDialogStore, 'open');
    mount(
      <SessionScheduledSection conversationId={CONVERSATION} wrap={wrap} />,
    );
    fireEvent.click(
      await screen.findByRole('button', { name: 'New automation' }),
    );
    expect(open).toHaveBeenCalledWith(
      expect.objectContaining({ prefill: { conversationId: CONVERSATION } }),
    );
    open.mockRestore();
  });

  // An automation whose runs land in this chat is listed beside the chat's
  // check-backs, with the same row actions, though no proposal created it.
  test('lists the automations targeting this chat beside its check-backs', async () => {
    schedule = {
      wakeUps: [wakeUp],
      jobProposals: [],
      jobs: [],
      automations: [
        {
          name: 'repo-digest',
          jobId: 'repo-digest-id',
          enabled: true,
          consecutiveFailures: 2,
        },
      ],
    };
    scheduler.jobs = [
      {
        name: 'repo-digest',
        unattendedPrincipal: { kind: 'scheduled-job', jobId: 'repo-digest-id' },
        provider: 'builtin',
        prompt: 'p',
        enabled: true,
        consecutiveFailures: 2,
        target: { kind: 'conversation', conversationId: CONVERSATION },
        schedule: { kind: 'every', everyMs: 3_600_000 },
      },
    ];
    mount(
      <SessionScheduledSection conversationId={CONVERSATION} wrap={wrap} />,
    );
    const section = await screen.findByRole('region', { name: 'Automations' });
    expect(section.textContent).toContain('check the deploy');
    expect(section.textContent).toContain('repo-digest');
    expect(section.textContent).toContain(
      "Every 1 hour · Last 2 runs didn't work",
    );
    expect(section.textContent).not.toContain('2 failed');
    expect(
      screen.getByRole('button', { name: 'Run repo-digest now' }),
    ).toBeTruthy();
  });

  test('an automation with a display name is listed and labelled by it, and acted on by its slug', async () => {
    schedule = {
      wakeUps: [],
      jobProposals: [],
      jobs: [],
      automations: [
        { name: 'repo-digest', jobId: 'repo-digest-id', enabled: true },
      ],
    };
    scheduler.jobs = [
      {
        name: 'repo-digest',
        unattendedPrincipal: { kind: 'scheduled-job', jobId: 'repo-digest-id' },
        displayName: 'Repo digest',
        provider: 'builtin',
        prompt: 'p',
        enabled: true,
        target: { kind: 'conversation', conversationId: CONVERSATION },
        schedule: { kind: 'every', everyMs: 3_600_000 },
      },
    ];
    mount(
      <SessionScheduledSection conversationId={CONVERSATION} wrap={wrap} />,
    );
    const section = await screen.findByRole('region', { name: 'Automations' });
    expect(section.textContent).toContain('Repo digest');
    expect(section.textContent).not.toContain('repo-digest');
    expect(
      screen.getByRole('button', { name: 'Edit Repo digest' }),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole('switch', { name: 'Repo digest on' }));
    expect(scheduler.toggle).toHaveBeenCalledWith({
      target: 'repo-digest',
      enabled: false,
      jobId: 'repo-digest-id',
      requestScope: authority.current,
    });
    // Only the label: Run now is never pressed in a test that can reach an
    // engine, and here it stays a mocked mutation.
    expect(
      screen.getByRole('button', { name: 'Run Repo digest now' }),
    ).toBeTruthy();
  });

  test('an existing approval for another destination is a historical row without write actions', async () => {
    schedule = {
      wakeUps: [],
      jobProposals: [],
      jobs: [{ proposalId: 'old', name: 'nightly', jobId: 'nightly-id' }],
      automations: [],
    };
    scheduler.jobs = [
      {
        name: 'nightly',
        displayName: 'Nightly report',
        provider: 'built-in',
        enabled: true,
        target: { kind: 'conversation', conversationId: 'different-chat' },
        unattendedPrincipal: { kind: 'scheduled-job', jobId: 'nightly-id' },
      },
    ];
    mount(
      <SessionScheduledSection conversationId={CONVERSATION} wrap={wrap} />,
    );
    expect(await screen.findByText('Nightly report')).toBeTruthy();
    expect(
      screen.queryByRole('button', {
        name: /Run Nightly report|Edit Nightly report/,
      }),
    ).toBeNull();
    expect(screen.queryByRole('switch')).toBeNull();
  });

  test('the usage-limit resume’s Cancel is the per-stop Don’t resume', async () => {
    schedule = {
      wakeUps: [],
      jobProposals: [],
      jobs: [],
      usageLimitResume: {
        threadId: 'session-1',
        dueAt: '2026-10-20T15:00:00.000Z',
        autoResume: true,
      },
    };
    mount(
      <SessionScheduledSection conversationId={CONVERSATION} wrap={wrap} />,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }));
    await waitFor(() =>
      expect(posts()[0]?.url).toBe(
        `${API}/api/orchestration/sessions/session-1/usage-limit/hold`,
      ),
    );
  });

  test('a canceled row collapses in place before it unmounts', async () => {
    schedule = { wakeUps: [wakeUp], jobProposals: [], jobs: [] };
    mount(
      <SessionScheduledSection conversationId={CONVERSATION} wrap={wrap} />,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }));
    const row = await waitFor(() => {
      const item = screen
        .getByText('check the deploy')
        .closest('.session-scheduled__item');
      expect(item?.getAttribute('data-phase')).toBe('exiting');
      return item!;
    });
    expect(row.hasAttribute('inert')).toBe(true);
    await act(async () => finishTransition(row, 'opacity'));
    expect(screen.queryByRole('region', { name: 'Automations' })).toBeNull();
  });

  test('with reduced motion, canceling the last check-back removes the entire section together', async () => {
    schedule = { wakeUps: [wakeUp], jobProposals: [], jobs: [] };
    const root = document.documentElement;
    root.dataset.motion = 'reduce';
    let retainedSection = false;
    try {
      mount(
        <SessionScheduledSection conversationId={CONVERSATION} wrap={wrap} />,
      );
      const section = await screen.findByRole('region', {
        name: 'Automations',
      });
      const cancel = screen.getByRole('button', { name: 'Cancel' });
      const observer = new MutationObserver(() => {
        if (section.isConnected && cancel.closest('[inert]'))
          retainedSection = true;
      });
      observer.observe(section, { attributes: true, subtree: true });
      try {
        fireEvent.click(cancel);
        await waitFor(() => expect(section.isConnected).toBe(false));
        expect(posts()[0]?.url).toBe(
          `${API}/api/orchestration/agent-schedule/${CONVERSATION}/wake-ups/w1/cancel`,
        );
        expect(retainedSection).toBe(false);
      } finally {
        observer.disconnect();
      }
    } finally {
      delete root.dataset.motion;
    }
  });

  test('a check-back waiting for the person reads “Needs your approval”, with no Cancel', async () => {
    schedule = { wakeUps: [waiting], jobProposals: [], jobs: [] };
    mount(
      <SessionScheduledSection
        conversationId={CONVERSATION}
        wrap={(a) => a()}
      />,
    );
    expect(await screen.findByText('Needs your approval')).toBeTruthy();
    expect(
      screen.getByText(waiting.note.split('\n')[0]!, { exact: false }),
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull();
  });

  test('is hidden when nothing is scheduled', async () => {
    schedule = { wakeUps: [], jobProposals: [], jobs: [] };
    const view = mount(
      <SessionScheduledSection conversationId={CONVERSATION} wrap={wrap} />,
    );
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(view.container.innerHTML).toBe('');
  });
});

describe('when the chat re-reads its schedule', () => {
  const gets = () =>
    calls.filter(
      (call) => call.method === 'GET' && call.url.includes('/agent-schedule/'),
    ).length;

  test('once on mount, again only when the refresh key changes', async () => {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const at = (key: string) => (
      <QueryClientProvider client={client}>
        <AgentScheduleNotes conversationId={CONVERSATION} openTurnId={key} />
      </QueryClientProvider>
    );
    const view = render(at('turn-1'));
    await screen.findByText(/Checking back at/);
    expect(gets()).toBe(1);
    view.rerender(at('turn-1'));
    await act(async () => undefined);
    expect(gets()).toBe(1);
    view.rerender(at('turn-2'));
    await waitFor(() => expect(gets()).toBe(2));
  });

  test.each([
    { toolName: 'mcp__station-control__schedule_wake_up' },
    {
      toolName: 'functions.exec',
      args: 'await tools.schedule_wake_up({minutes: 20})',
    },
  ])('refreshes after $toolName finishes a scheduling call', async (call) => {
    const { agentScheduleRefreshKey } = await import(
      '../components/chat-dock/AgentScheduleNotes'
    );
    const invocation = {
      type: 'tool-invocation',
      toolName: call.toolName,
      state: 'running',
      args: '',
    };
    const parts = [{ type: 'text' }, invocation];
    const base = agentScheduleRefreshKey('turn-1', parts);
    expect(
      agentScheduleRefreshKey('turn-1', [
        ...parts,
        { type: 'text' },
        { type: 'tool-invocation', toolName: 'Bash', state: 'completed' },
      ]),
    ).toBe(base);

    invocation.args = call.args ?? '';
    invocation.state = 'outcome-unknown';
    expect(agentScheduleRefreshKey('turn-1', parts)).toBe(base);
    invocation.state = 'completed';
    expect(agentScheduleRefreshKey('turn-1', parts)).not.toBe(base);
    // The turn ended.
    expect(agentScheduleRefreshKey(undefined, [])).not.toBe(base);
  });
});
