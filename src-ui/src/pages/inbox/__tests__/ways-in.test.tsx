/** @vitest-environment jsdom */

import { ConnectionsProvider } from '@kontourai/station-connect';
import type { AttentionItem } from '@kontourai/station-contracts/attention';
import type { Notification } from '@kontourai/station-contracts/notification';
import { ENGINE_SIGN_IN_REQUIRED_CODE } from '@kontourai/station-contracts/provider';
import type { SchedulerJob } from '@kontourai/station-contracts/scheduler';
import {
  _setApiBase,
  setClientCredentialResolver,
} from '@kontourai/station-sdk';
import { approvalDecisions } from '@kontourai/station-shared/input-request';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import NotificationHistory from '../../../components/notifications/NotificationHistory';
import { NavigationProvider } from '../../../contexts/NavigationContext';
import { navigationStore } from '../../../contexts/navigation-store';
import { PreviewProvider } from '../../../contexts/PreviewContext';
import { ToastProvider } from '../../../contexts/ToastContext';
import { InboxPage } from '../InboxPage';

/**
 * Whatever Station tells a person about, one press leads to the place it is
 * about: from the page and from the bell's panel, by keyboard, under a name a
 * screen reader can say. `ATTENTION` has an entry for every kind there is, so
 * a new one can't come without its way in.
 */
const feed = vi.hoisted(() => ({
  items: [] as unknown[],
  notifications: [] as unknown[],
  person: [] as unknown[],
  jobs: [] as unknown[],
}));
const decided = vi.hoisted(() => vi.fn());
const authority = vi.hoisted(() => ({
  apiBase: 'https://station.test',
  authorityKey: 'owner',
  isCurrent: () => true,
}));
vi.mock('../../../views/home/useHomeViewModel', () => ({
  useHomeViewModel: () => ({ workItems: [], workFacts: new Map() }),
}));
vi.mock('../../../contexts/AgentsContext', () => ({ useAgents: () => [] }));
vi.mock('../../../contexts/ProjectsContext', () => ({
  useProjects: () => ({
    projects: [{ slug: 'harbour', name: 'Harbour site' }],
  }),
}));
vi.mock('../../../contexts/ApiBaseContext', async (original) => ({
  ...(await original<object>()),
  useApiBase: () => ({ apiBase: authority.apiBase }),
  useHostRequestAuthorityScope: () => authority,
}));
vi.mock('@kontourai/station-sdk', async (original) => {
  const read = (data: unknown) => ({
    data,
    isSuccess: true,
    isPending: false,
    isLoading: false,
    failureCount: 0,
    refetch: vi.fn(),
  });
  return {
    ...(await original<typeof import('@kontourai/station-sdk')>()),
    useAttentionQuery: () =>
      read({ items: feed.items, pendingCount: feed.items.length }),
    useNotificationsQuery: () => read(feed.notifications),
    usePersonNotificationsQuery: () => read(feed.person),
    useMarkPersonNotificationReadMutation: () => ({
      mutateAsync: async () => {},
    }),
    useSchedulerJobs: () => read(feed.jobs),
    useFeaturePreviewsQuery: () => read([]),
    useConversationInventoryQuery: () => read([]),
    useOrchestrationSessionsQuery: () => read([]),
    useSystemStatusForApiBaseQuery: () => read(undefined),
    // The scheduler's older notices are marked read by their action first.
    useNotificationActionMutation: () => ({
      isPending: false,
      mutateAsync: async (input: unknown) => decided(input),
      mutate: (_: unknown, { onSuccess }: { onSuccess?: () => void } = {}) =>
        onSuccess?.(),
    }),
    markNotificationRead: async () => {},
  };
});

const time = '2026-12-08T12:00:00Z';
const reference = { threadId: 'chat', requestId: 'r', requestEventId: 'e' };
const gate = {
  title: 'Gate: test',
  openHref: '/projects/harbour/flow-console?run=run-1',
  source: { runId: 'run-1', gateId: 'test', projectSlug: 'harbour' },
};

type Way = {
  /** What is pressed, by the name a screen reader says. */
  press: RegExp;
  /** The place it leads to, or the window it opens. */
  to: string;
  /** What the card shows once it has read its request. */
  after?: RegExp;
  /** Kinds the bell's panel leaves to the page. */
  onlyOnPage?: true;
};
type Listed = Way & { data: Record<string, unknown> };

const CHAT = '/?chat=chat&dock=open';
const RUN = '/projects/harbour/flow-console?run=run-1';
const ATTENTION: Record<AttentionItem['kind'], Listed> = {
  approval: {
    after: /^Allow once/,
    press: /^Open chat/,
    to: CHAT,
    data: {
      title: 'Run a command',
      requestReference: reference,
      actions: [],
      source: { notificationId: 'n', notificationSource: 'approval-inbox' },
    },
  },
  needs_input: {
    press: /^Open chat/,
    to: CHAT,
    data: { requestType: 'input', inputReference: reference },
  },
  review_pending: { press: /^Open chat/, to: CHAT, data: {} },
  'message-delivery': {
    press: /^Open chat/,
    to: CHAT,
    data: {
      count: 1,
      notSent: 1,
      openHref: CHAT,
      source: { threadId: 'chat', clientTurnIds: ['one'] },
    },
  },
  'session-failed': {
    press: /^See why/,
    to: CHAT,
    data: { body: 'No answer.' },
  },
  'task-question': {
    press: /^Answer/,
    to: '/projects/harbour/tasks/t1',
    data: {
      openHref: '/projects/harbour/tasks/t1',
      source: { taskId: 't1', key: 'k', version: 1 },
    },
  },
  'pull-request-feedback': {
    press: /^Open chat/,
    to: CHAT,
    data: {
      reason: 'round-limit',
      viewerMayChange: false,
      source: {
        conversationId: 'chat',
        identity: {
          provider: 'github',
          host: 'github.com',
          repository: { owner: 'a', name: 'b' },
          ref: '12',
        },
      },
    },
  },
  'automation-stopped': {
    press: /^View automation/,
    to: '/automations?job=morning&run=r1',
    data: {
      openHref: '/automations?job=morning&run=r1',
      source: { jobName: 'morning' },
    },
  },
  'automations-held': {
    press: /^Open automations/,
    to: '/automations',
    data: { openHref: '/automations', source: { jobIds: ['a', 'b'] } },
  },
  'access-tokens-waiting': {
    press: /^Open People/,
    to: '/station/people',
    data: { openHref: '/station/people', source: { tokenIds: ['old'] } },
  },
  'login-owner': {
    // It is answered here; the link leads to where it can be changed.
    press: /^Manage Station/,
    to: '/station/devices?section=tailscale-sign-ins',
    data: {
      openHref: '/station/people',
      source: { login: 'ada@example.test' },
    },
  },
  'device-owner': {
    // It is answered here, after a second question.
    press: /^This is my device/,
    to: 'its question',
    data: {
      openHref: '/station/devices',
      source: {
        deviceId: 'phone',
        deviceName: 'Phone',
        addedAt: Date.parse(time),
        scope: 'orchestration:read',
      },
    },
  },
  'device-pairing': {
    press: /^Review/,
    to: 'a window',
    data: {
      deviceName: 'Phone',
      viewerCanDecide: true,
      requestKind: 'device',
      requestedScope: 'orchestration:read',
      openHref: '/connections',
      source: { requestId: 'd' },
    },
  },
  'proposed-change': {
    press: /^Open in review/,
    to: '/projects/harbour/layouts/review?change=c',
    data: {
      path: 'docs/ferry.md',
      contentKind: 'text',
      sourceRuntime: 'claude',
      openHref: '/projects/harbour/layouts/review?change=c',
      source: { proposedChangeId: 'c', projectSlug: 'harbour' },
    },
  },
  'gate-review': {
    press: /^Open review/,
    to: '/projects/harbour/layouts/review?review=g',
    data: {
      pendingDecisions: 2,
      openHref: '/projects/harbour/layouts/review?review=g',
      source: {
        reviewSessionRef: 'g',
        projectSlug: 'harbour',
        workflowSubjectRef: 'ferry',
      },
    },
  },
  'gate-route-back': { press: /^Open the run/, to: RUN, data: gate },
  'gate-blocked': { press: /^Open the run/, to: RUN, data: gate },
  'gate-exception': {
    press: /^Open the run/,
    to: RUN,
    data: { ...gate, limitExceeded: true, viewerCanAccept: true },
  },
  'plugin-lifecycle-proposal': {
    press: /^Review and add/,
    to: '/apps',
    data: {
      proposalKind: 'install',
      pluginSource: 'https://example.test/app',
      rationale: 'For charts.',
      author: { principal: 'agent', agentSlug: 'shop' },
      openHref: '/apps',
      source: { proposalId: 'p' },
    },
  },
  'tool-request': {
    // It is decided here: who asks, for what, and what the tool can do.
    press: /^Details/,
    to: 'the entry itself',
    data: {
      openHref: '/inbox?toolRequest=q',
      source: { requestId: 'q' },
    },
  },
  'follow-up-due': {
    press: /^Open: /,
    to: '/projects/harbour',
    data: {
      due: time,
      openHref: '/projects/harbour',
      source: { followUpId: 'f' },
    },
  },
  notice: {
    press: /^Open: /,
    to: '/automations',
    data: { openHref: '/automations', source: { kind: 'something-new' } },
  },
  'setup-incomplete': {
    press: /^Open providers/,
    to: '/settings/models',
    onlyOnPage: true,
    data: {
      openHref: '/settings/models',
      source: { requirement: 'model-connection', agentSlug: 'station' },
    },
  },
};

const envelope = (
  target: Record<string, string>,
  source: Record<string, unknown> = { kind: 'system', subsystem: 'station' },
) => ({
  v: 1,
  source,
  audience: { kind: 'owner' },
  urgency: 'done',
  target,
  interrupt: 'default',
});
const toChat = envelope({ kind: 'session', sessionId: 'chat' });
const scheduled = (link: string) => ({
  source: 'scheduler',
  actions: [{ id: 'view-scheduler', label: 'View automation' }],
  metadata: { link },
});
/** What has happened, by the category its writer stores it under. */
const STORED: Record<string, Way & { data: Partial<Notification> }> = {
  'turn-completed': {
    press: /Told you/,
    to: CHAT,
    data: { metadata: { sessionId: 'chat', envelope: toChat } },
  },
  'turn-stopped': {
    press: /Told you/,
    to: CHAT,
    data: { metadata: { sessionId: 'chat', envelope: toChat } },
  },
  'turn-failed': {
    press: /Told you/,
    to: CHAT,
    data: { metadata: { sessionId: 'chat', envelope: toChat } },
  },
  'pull-request-feedback': {
    press: /Told you/,
    to: CHAT,
    data: { metadata: { sessionId: 'chat', envelope: toChat } },
  },
  'agent-done': {
    press: /Told you/,
    to: '/projects/harbour/tasks/t1',
    data: {
      source: 'agent',
      metadata: {
        envelope: envelope(
          { kind: 'path', path: '/projects/harbour/tasks/t1' },
          {
            kind: 'agent',
            sessionId: 'chat',
            projectId: 'p',
            agent: 'shop',
            conversationId: 'chat',
            assurance: 'bound',
          },
        ),
      },
    },
  },
  'work-follow-up': {
    press: /Told you/,
    to: '/tasks',
    data: {
      metadata: { envelope: envelope({ kind: 'path', path: '/tasks' }) },
    },
  },
  'job-failure': {
    press: /Told you/,
    to: '/automations?job=morning&run=r1',
    data: scheduled('/automations?job=morning&run=r1'),
  },
  'job-interrupted': {
    press: /Told you/,
    to: '/automations',
    data: scheduled('/automations'),
  },
  'external-monitor': {
    press: /Told you/,
    to: '/automations',
    data: scheduled('/automations'),
  },
  'scheduler-unhealthy': {
    press: /Automations had stopped running/,
    to: '/automations',
    data: scheduled('/automations'),
  },
};
/** What others sent this person, listed under "For you". */
const PERSONAL: Record<string, string> = {
  'member-joined': '/projects/harbour/settings?section=people',
  'room-mention': '/projects/harbour?section=room&message=m',
  'agent-offer': '/projects/harbour?section=room',
};

/** What the cards read by themselves. */
const ANSWERS: [RegExp, unknown][] = [
  [
    /\/requests\/r$/,
    {
      state: 'open',
      reference,
      requestType: 'approval',
      provider: 'codex',
      title: 'Run a command',
      decisionBody: 'ls',
      openedAt: time,
      canRespond: true,
      answerability: { answerable: true },
      allowedDecisions: approvalDecisions({ onceLabel: 'Allow once' }),
    },
  ],
  [
    /\/access$/,
    {
      principalId: 'o',
      name: 'Owner',
      station: { name: 'Station', operator: true, canInstallTools: true },
      projects: [],
    },
  ],
  [
    /\/catalog$/,
    {
      sources: [
        {
          id: 'linear',
          kind: 'integration',
          name: 'Linear',
          from: 'MCP Registry',
          installed: true,
          enabled: true,
          permitted: true,
          operatorOnly: false,
          tools: [{ name: 'list_issues', readOnly: true }],
        },
      ],
    },
  ],
  [
    /\/requests$/,
    [
      {
        id: 'q',
        projectId: 'd',
        projectSlug: 'harbour',
        projectName: 'Harbour site',
        requesterId: 'u',
        requesterName: 'Lin',
        sourceId: 'linear',
        sourceKind: 'integration',
        sourceName: 'Linear',
        status: 'pending',
        createdAt: time,
        updatedAt: time,
      },
    ],
  ],
];

let gone: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  setClientCredentialResolver(() => ({
    origin: authority.apiBase,
    requestAuthority: authority,
  }));
  _setApiBase(authority.apiBase);
  gone = vi.spyOn(navigationStore, 'navigate').mockImplementation(() => {});
  vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
    const { pathname } = new URL(String(input), authority.apiBase);
    const [, data] = ANSWERS.find(([path]) => path.test(pathname)) ?? [];
    return Response.json({ success: true, data: data ?? [], people: [] });
  });
});
afterEach(() => {
  cleanup();
  setClientCredentialResolver(undefined);
  _setApiBase('');
  Object.assign(feed, { items: [], notifications: [], person: [], jobs: [] });
  localStorage.clear();
  decided.mockReset();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const list = (surface: 'page' | 'bell', client: QueryClient) => (
  <QueryClientProvider client={client}>
    <ConnectionsProvider defaultUrl={authority.apiBase}>
      <NavigationProvider>
        <PreviewProvider>
          <ToastProvider>
            {surface === 'page' ? (
              <InboxPage onNavigate={() => {}} />
            ) : (
              <NotificationHistory
                isOpen
                onClose={() => {}}
                onViewAll={() => {}}
              />
            )}
          </ToastProvider>
        </PreviewProvider>
      </NavigationProvider>
    </ConnectionsProvider>
  </QueryClientProvider>
);
async function pressOn(
  surface: 'page' | 'bell',
  { press, after }: Pick<Way, 'press' | 'after'>,
) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const view = render(list(surface, client));
  const inside = within(
    document.querySelector<HTMLElement>(
      surface === 'page' ? '.inbox-page' : '.notification-history',
    )!,
  );
  if (after) await inside.findByRole('button', { name: after });
  const way = await waitFor(
    () =>
      inside.queryByRole('link', { name: press }) ??
      inside.getAllByRole('button', { name: press })[0]!,
    { timeout: 2_000 },
  );
  way.focus();
  expect(document.activeElement).toBe(way);
  await userEvent.keyboard('{Enter}');
  return { way, again: () => view.rerender(list(surface, client)) };
}
const landed = () => {
  if (screen.queryByRole('dialog', { name: /asking to connect/ }))
    return 'a window';
  if (screen.queryByRole('alertdialog', { name: /your device/ }))
    return 'its question';
  if (screen.queryByRole('button', { name: 'Details', expanded: true }))
    return 'the entry itself';
  const [path, query] = (gone.mock.calls.at(-1) ?? []) as [
    string?,
    Record<string, string | null>?,
  ];
  // A value of null takes that part out of the address.
  const search = new URLSearchParams(
    Object.entries(query ?? {}).flatMap(([key, value]) =>
      value === null ? [] : [[key, value]],
    ),
  ).toString();
  return search ? `${path}?${search}` : path;
};

const surfaces = (ways: Record<string, Way>) =>
  Object.entries(ways).flatMap(([kind, way]) =>
    (way.onlyOnPage ? (['page'] as const) : (['page', 'bell'] as const)).map(
      (surface) => [kind, surface] as const,
    ),
  );

test.each(surfaces(ATTENTION))(
  '%s leads to its place from the %s',
  async (kind, surface) => {
    const { data, to, ...way } = ATTENTION[kind as AttentionItem['kind']];
    feed.items = [
      {
        id: `${kind}:1`,
        kind,
        title: 'Told you',
        createdAt: time,
        updatedAt: time,
        projectSlug: 'harbour',
        openHref: CHAT,
        source: { threadId: 'chat' },
        ...data,
      },
    ];
    await pressOn(surface, way);
    expect(landed()).toBe(to);
  },
);

test.each(surfaces(STORED))(
  'what is stored as %s leads to its place from the %s',
  async (category, surface) => {
    const { data, to, ...way } = STORED[category]!;
    feed.notifications = [
      {
        id: 'n',
        source: 'turn-completion',
        category,
        title: 'Told you',
        status: 'delivered',
        priority: 'normal',
        createdAt: time,
        updatedAt: time,
        ...data,
      },
    ];
    await pressOn(surface, way);
    expect(landed()).toBe(to);
  },
);

test.each(
  Object.keys(PERSONAL).flatMap((category) =>
    (['page', 'bell'] as const).map((surface) => [category, surface] as const),
  ),
)(
  'what others sent as %s leads to its place from the %s',
  async (category, surface) => {
    const path = PERSONAL[category]!;
    feed.person = [
      {
        id: 'c1000000-0000-4000-8000-000000000002',
        source: 'project',
        category,
        title: 'Told you',
        status: 'delivered',
        priority: 'normal',
        createdAt: time,
        updatedAt: time,
        metadata: {
          envelope: {
            ...envelope({ kind: 'path', path }),
            audience: {
              kind: 'principal',
              principalId: 'human:local:owner',
              projectId: 'p',
            },
          },
        },
      },
    ];
    await pressOn(surface, { press: /Told you/ });
    expect(gone).toHaveBeenCalledWith(path);
  },
);

test.each(['page', 'bell'] as const)(
  'an automation that failed leads to itself from the %s',
  async (surface) => {
    feed.jobs = [
      {
        name: 'nightly',
        provider: 'builtin',
        enabled: true,
        lastRun: time,
        consecutiveFailures: 1,
      } as SchedulerJob,
    ];
    await pressOn(surface, { press: /^See why/ });
    expect(landed()).toMatch(/^\/automations\/?.*nightly/);
  },
);

// One expired sign-in stops every chat on its engine: the engine is what needs
// the person, not the chat it was last found in.
test.each(['page', 'bell'] as const)(
  'chats an engine refused are one entry that names the engine and signs it in on the %s',
  async (surface) => {
    feed.items = [
      {
        id: 'session-failed:links',
        kind: 'session-failed',
        title: 'Check the links.',
        body: 'OAuth session expired and could not be refreshed',
        createdAt: time,
        updatedAt: time,
        openHref: CHAT,
        source: { threadId: 'links' },
        engine: 'claude',
        failureCode: ENGINE_SIGN_IN_REQUIRED_CODE,
        signInNeeded: true,
        earlierFailureCount: 1,
        earlierFailureThreadIds: ['notes'],
      },
    ];
    await pressOn(surface, { press: /^Sign in to Claude Code/ });
    expect(screen.getAllByText('Claude Code needs a sign-in')).toHaveLength(1);
    expect(screen.queryByText('Failed')).toBeNull();
  },
);

// An app's panel or a Kit asks outside any chat, and the Station can't show the
// whole request: it says so, and offers only what is safe unseen.
test.each(['page', 'bell'] as const)(
  'a request no chat shows can only be denied on the %s, and says why',
  async (surface) => {
    feed.items = [
      {
        id: 'approval:app',
        kind: 'approval',
        title: 'Approval needed',
        body: 'linear wants to use list_issues.',
        createdAt: time,
        updatedAt: time,
        actions: [],
        allowedDecisions: approvalDecisions({ onceLabel: 'Allow once' }),
        source: { notificationId: 'app', notificationSource: 'approval-inbox' },
      },
    ];
    const shown = vi.fn();
    decided.mockImplementation(() => {
      shown(
        screen.queryAllByRole('button', { name: /allow/i }).length,
        Boolean(screen.queryByText(/it can only be denied here/)),
      );
    });
    await pressOn(surface, { press: /^Deny$/ });
    expect(decided).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'app', actionId: 'decline' }),
    );
    expect(shown).toHaveBeenCalledWith(0, true);
  },
);

// The page and the bell say the same as their number, at the same moment: the
// sheet gives the focus back to the button it was opened from, and that must
// not hold an entry that is over.
test.each(['page', 'bell'] as const)(
  'an entry leaves the %s with its number, although the focus is on it',
  async (surface) => {
    const chat = (id: string, extra: object = {}) => ({
      id: `session-failed:${id}`,
      kind: 'session-failed',
      title: id,
      body: 'It stopped.',
      createdAt: time,
      updatedAt: time,
      openHref: CHAT,
      source: { threadId: id },
      engine: 'claude',
      ...extra,
    });
    const refused = chat('Check the links', {
      failureCode: ENGINE_SIGN_IN_REQUIRED_CODE,
      signInNeeded: true,
    });
    feed.items = [refused, chat('Oven check')];
    const { way, again } = await pressOn(surface, {
      press: /^Sign in to Claude Code/,
    });
    way.focus();
    feed.items = [chat('Oven check')];
    again();
    expect(screen.queryByText('Claude Code needs a sign-in')).toBeNull();

    // The last one was opened on another device.
    screen.getByRole('button', { name: /^See why: Oven check/ }).focus();
    feed.items = [];
    again();
    expect(screen.queryByText('Oven check')).toBeNull();
    expect(screen.getByText('Nothing needs you')).toBeTruthy();
  },
);
