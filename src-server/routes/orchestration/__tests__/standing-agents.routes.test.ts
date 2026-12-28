import { createHmac, randomUUID } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PUBLIC_STATION_HANDSHAKE_PATH } from '@kontourai/station-contracts/environment-security';
import type {
  CreateStandingAgent,
  StandingAgentPeerStatus,
  StandingAgentRecord,
  StandingAgentRoutineLink,
} from '@kontourai/station-contracts/standing-agents';
import { Hono } from 'hono';
import { afterEach, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { FeaturePreviewRegistry } from '../../../services/feature-previews/feature-preview-registry.js';
import { NotificationService } from '../../../services/notifications/notification-service.js';
import { EventBus } from '../../../services/orchestration/event-bus.js';
import { readOrbitReceipt } from '../../../services/orchestration/orbit-receipt.js';
import { inspectStandingAgentPeer } from '../../../services/orchestration/standing-agent-peer.js';
import {
  StandingAgentsService,
  standingAgentHomeProject,
  standingAgentRoutineTurnKey,
} from '../../../services/orchestration/standing-agents-service.js';
import { PeerReadinessService } from '../../../services/peers/peer-readiness-service.js';
import {
  readStoredScheduledTurnTerminal,
  ScheduledConversationRuns,
  type ScheduledConversationRunsPorts,
} from '../../../services/scheduling/scheduled-conversation-runs.js';
import { createSchedulerLedger } from '../../../services/scheduling/scheduler-ledger.js';
import { SchedulerService } from '../../../services/scheduling/scheduler-service.js';
import { InboundWebhookAuthorizationService } from '../../../services/webhooks/inbound-webhook-authorization.js';
import { InboundWebhookConfigurationStore } from '../../../services/webhooks/inbound-webhook-store.js';
import {
  STATION_CONTROL_ORIGIN_AGENT_TOOL,
  STATION_CONTROL_ORIGIN_HEADER,
} from '../../../tools/station-control-shared.js';
import { createLogger } from '../../../utils/logger.js';
import { createInboundWebhookRoutes } from '../../webhooks/inbound-webhooks.js';
import { createStandingAgentRoutes } from '../standing-agents.js';
import {
  CONVERSATION,
  createInboxHarness,
  eventually,
  OWNER,
} from './helpers/thread-inbox-harness.js';

const root = '/api/orchestration/standing-agents';
const owner = OWNER;
const other = 'human:local:member';
const draft: CreateStandingAgent = {
  name: 'Morning brief',
  instructions: 'Read the project notes.',
  host: { kind: 'local' },
  agentSlug: 'station',
};
const routineDraft = {
  name: 'Digest',
  cron: '0 9 * * 1-5',
  prompt: 'Summarize changes.',
};
const secret = 'standing-agent-fixture-signing-secret';
const tokenId = 'routine-source';
const eventDraft = {
  name: 'Build finished',
  prompt: 'Summarize the build.',
  eventTrigger: { kind: 'inbound-webhook', tokenId },
} as const;
const inboxStation = createInboxHarness();
const makeTempDir = trackTempDirs();
const schedulers: SchedulerService[] = [];
afterEach(async () => {
  for (const scheduler of schedulers.splice(0)) await scheduler.stop();
});

function fixture(conversationId = 'owned-chat') {
  const homeDir = makeTempDir('standing-agent-routes-');
  const logger = createLogger({ name: 'standing-agent-test' });
  const registry = new FeaturePreviewRegistry(homeDir, logger);
  const preview = registry.bind({
    id: 'standing-agents',
    label: 'Orbit',
    description: 'Orbit test.',
  });
  const enabled = () =>
    preview.select({ enabled: () => true, disabled: () => false });
  const start = vi.fn(async () => {});
  const chatHasFullAccess = vi.fn<(conversationId: string) => boolean>(
    () => false,
  );
  const home = {
    sessionOwner: owner,
    metadata: {} as Record<string, unknown>,
    projectId: 'current-project',
    mayExecute: true,
  };
  const homeProject = standingAgentHomeProject(
    {
      currentConversationSessionId: (chat) => chat,
      sessionRecordedOwnerId: () => home.sessionOwner,
      firstStartedMetadataOfThread: () => home.metadata,
    },
    (slug) => (slug === 'release' ? home.projectId : undefined),
    (user, project, action) =>
      user === owner &&
      project === home.projectId &&
      action === 'execute' &&
      home.mayExecute,
  );
  const peerStatus = vi.fn<() => Promise<StandingAgentPeerStatus>>(
    async () => 'peer_unreachable',
  );
  let authorizer = new InboundWebhookAuthorizationService(homeDir);
  const token = {
    id: tokenId,
    name: 'Build events',
    secret,
    standingAgentRoutines: true,
  } as const;
  const configureWebhooks = (enabled = true) =>
    new InboundWebhookConfigurationStore(homeDir).write({
      schemaVersion: 1,
      enabled,
      tokens: [token, { ...token, id: 'other-source' }],
    });
  const startTurn = vi.fn(async () => {
    throw new Error('Routine event must not start a new chat');
  });
  let scheduler: SchedulerService | undefined;
  let world: ReturnType<typeof inboxStation> | undefined;
  const makeService = () =>
    new StandingAgentsService({
      homeDir,
      scheduler: () => scheduler,
      receipt: (chat, key) =>
        world
          ? readOrbitReceipt(world.store, world.inbox.entry(chat, key), chat)
          : null,
      enabled,
      peers: () => [{ id: 'saved-station', name: 'Workshop' }],
      homeProject,
      chatHasFullAccess,
      peerStatus,
      webhookSources: () => authorizer.routineSources(),
      start,
    });
  let service = makeService();
  function app() {
    return new Hono()
      .route(
        root,
        createStandingAgentRoutes({
          preview,
          service,
          logger,
          person: (c) => {
            const userId = c.req.header('x-test-user');
            return userId
              ? {
                  userId,
                  mayRead: (chat) => chat === conversationId,
                  mayMutate: (chat) =>
                    userId === owner && chat === conversationId,
                }
              : undefined;
          },
          operator: (request) => request.headers.get('x-test-user') === owner,
        }),
      )
      .route(
        '/api/webhooks',
        createInboundWebhookRoutes({
          homeDir,
          authorization: authorizer,
          logger,
          startTurn,
          wakeRoutine: (id, credentialId) =>
            service.wakeWebhookRoutine(id, credentialId),
        }),
      );
  }
  let mounted = app();
  function request(
    method: string,
    path = '',
    body?: unknown,
    userId = owner,
    agent = false,
  ) {
    return mounted.request(`${root}${path}`, {
      method,
      headers: {
        'content-type': 'application/json',
        'x-test-user': userId,
        ...(agent
          ? {
              [STATION_CONTROL_ORIGIN_HEADER]:
                STATION_CONTROL_ORIGIN_AGENT_TOOL,
            }
          : {}),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  }
  return {
    request,
    async createAgent(input: CreateStandingAgent = draft) {
      const response = await request('POST', '', input);
      expect(response.status).toBe(201);
      return ((await response.json()) as { data: StandingAgentRecord }).data;
    },
    async firstRoutine(path: string) {
      const response = await request('GET', path);
      expect(response.status).toBe(200);
      const { data } = (await response.json()) as {
        data: StandingAgentRoutineLink[];
      };
      expect(data).toHaveLength(1);
      return data[0]!;
    },
    registry,
    peerStatus,
    configureWebhooks,
    startTurn,
    signedEvent(
      routineId: string,
      {
        nonce = randomUUID().replaceAll('-', ''),
        credentialId = tokenId,
        signingSecret = secret,
        timestamp = String(Math.floor(Date.now() / 1000)),
      } = {},
    ) {
      const payload = JSON.stringify({ standingAgentRoutine: routineId });
      const signature = createHmac('sha256', signingSecret)
        .update([timestamp, nonce, payload].join('\n'))
        .digest('hex');
      return mounted.request('/api/webhooks/inbound', {
        method: 'POST',
        headers: {
          'x-station-webhook-token': credentialId,
          'x-station-webhook-timestamp': timestamp,
          'x-station-webhook-nonce': nonce,
          'x-station-webhook-signature': `sha256=${signature}`,
        },
        body: payload,
      });
    },
    start,
    chatHasFullAccess,
    homeDir,
    home,
    placementRefusal: (
      ...args: Parameters<StandingAgentsService['placementRefusal']>
    ) => service.placementRefusal(...args),
    inbox: () => {
      world = inboxStation({
        placementRefusal: ({ conversationId, clientTurnId, payload }) =>
          service.placementRefusal(
            conversationId,
            clientTurnId,
            payload.actor.userId,
            payload.message,
          ),
      });
      return world;
    },
    restart() {
      authorizer = new InboundWebhookAuthorizationService(homeDir);
      service = makeService();
      mounted = app();
    },
    schedulerWith(
      submit: ScheduledConversationRunsPorts['submit'],
      entry: ScheduledConversationRunsPorts['entry'],
      turnTerminal: ScheduledConversationRunsPorts['turnTerminal'] = () => ({
        kind: 'completed',
      }),
      notificationService?: NotificationService,
    ) {
      const unexpected = vi.fn(() => {
        throw new Error('The routine must use the conversation inbox.');
      });
      scheduler = new SchedulerService({
        logger,
        builtin: {
          notificationService,
          ledger: createSchedulerLedger({
            directory: join(homeDir, 'scheduler'),
          }),
          turnAdapter: { invoke: unexpected },
          jobRefusal: (job) => service.routineRefusal(job),
          conversationRuns: new ScheduledConversationRuns({
            withdraw: () => false,
            personWait: () => ({ waitedMs: 0 }),
            waitsForPerson: () => false,
            submit,
            entry,
            prepareRoutine: (input, key) => ({
              key: standingAgentRoutineTurnKey(input.jobName, key),
              prompt: service.routinePrompt(input.jobName, input.prompt),
            }),
            turnTerminal,
            startDedicated: unexpected,
            isIndeterminateStart: () => false,
            pollMs: 10,
          }),
        },
      });
      schedulers.push(scheduler);
      return { scheduler, unexpected };
    },
  };
}

test('refuses the whole preview before state is allocated and reacts to a live toggle', async () => {
  const f = fixture();
  for (const [method, path] of [
    ['GET', ''],
    ['POST', ''],
    ['PATCH', '/missing'],
    ['POST', '/missing/start'],
    ['POST', '/missing/routines/rule/run'],
    ['GET', '/missing/channels'],
    ['POST', '/missing/channels'],
    ['GET', '/missing/placement'],
    ['GET', '/agenda'],
    ['GET', '/missing/routines/x/receipts/y'],
  ]) {
    const response = await f.request(
      method!,
      path,
      method === 'GET' ? undefined : draft,
    );
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({
      success: false,
      code: 'feature_preview_disabled',
      previewId: 'standing-agents',
      settingsPath:
        '/settings?view=feature-previews&highlight=feature-previews',
    });
  }
  expect(existsSync(join(f.homeDir, 'config', 'standing-agents.json'))).toBe(
    false,
  );
  await f.registry.setEnabled('standing-agents', true);
  expect((await f.request('POST', '', draft)).status).toBe(201);
  expect(f.start).not.toHaveBeenCalled();
});

test('a lost Orbit create response can be retried only by the same owner with the same setup', async () => {
  const f = fixture();
  await f.registry.setEnabled('standing-agents', true);
  const input = { ...draft, createRequestId: randomUUID() };
  const [first, repeated] = await Promise.all([
    f.createAgent(input),
    f.createAgent(input),
  ]);
  expect(first).toEqual(repeated);
  expect(first).not.toHaveProperty('createRequestId');
  f.restart();
  expect(await f.createAgent(input)).toEqual(first);
  expect(
    (await f.request('POST', '', { ...input, name: 'Changed' })).status,
  ).toBe(409);
  expect(await (await f.request('GET')).json()).toMatchObject({
    data: { agents: [first] },
  });
  const second = await f.request('POST', '', input, other);
  expect(second.status).toBe(201);
  expect(await second.json()).not.toMatchObject({ data: { id: first.id } });
});

test('keeps reviewed dashboard cards per owner and refuses invalid or executable content', async () => {
  const f = fixture();
  await f.registry.setEnabled('standing-agents', true);
  const agent = await f.createAgent();
  const path = `/${agent.id}`;
  const dashboard = {
    sections: ['schedule', 'pullRequests'],
    shortcuts: [{ label: 'Brief', prompt: 'Summarize open work.' }],
  };
  expect((await f.request('PATCH', path, { dashboard }, other)).status).toBe(
    404,
  );
  expect((await f.request('PATCH', path, { dashboard })).status).toBe(200);
  for (const invalid of [
    { ...dashboard, sections: ['reply', 'reply'] },
    { ...dashboard, sections: ['html'] },
    {
      ...dashboard,
      shortcuts: [{ label: 'Update', prompt: 'Do it', command: 'deploy' }],
    },
    { ...dashboard, shortcuts: [{ label: 'Blank', prompt: ' ' }] },
    { ...dashboard, shortcuts: [{ label: 'Long', prompt: 'x'.repeat(801) }] },
    { sections: [], shortcuts: [] },
  ])
    expect(
      (await f.request('PATCH', path, { dashboard: invalid })).status,
    ).toBe(400);
  f.restart();
  expect(await (await f.request('GET')).json()).toMatchObject({
    data: { supportsDashboard: true, agents: [{ id: agent.id, dashboard }] },
  });
  expect(
    await (await f.request('GET', '', undefined, other)).json(),
  ).toMatchObject({ data: { agents: [] } });
  const file = join(f.homeDir, 'config', 'standing-agents.json');
  const stored = JSON.parse(readFileSync(file, 'utf8'));
  stored[agent.id].dashboard = { sections: ['future'] };
  writeFileSync(file, JSON.stringify(stored));
  f.restart();
  const result = await (await f.request('GET', path)).json();
  expect(result).toMatchObject({ data: { id: agent.id } });
  expect(result).not.toHaveProperty('data.dashboard');
});

test('persists Orbit patches across restarts and keeps unknown artwork on disk', async () => {
  const f = fixture();
  await f.registry.setEnabled('standing-agents', true);
  const previous = await f.createAgent();
  const agent = await f.createAgent({ ...draft, patch: 'signal' });
  expect(agent.patch).toBe('signal');
  expect(
    (await f.request('PATCH', `/${agent.id}`, { patch: 'unsupported' })).status,
  ).toBe(400);
  expect(
    (await f.request('PATCH', `/${agent.id}`, { patch: 'stripes' })).status,
  ).toBe(200);
  const path = join(f.homeDir, 'config', 'standing-agents.json');
  const stored = JSON.parse(readFileSync(path, 'utf8'));
  stored[previous.id].patch = 'future-art';
  writeFileSync(path, JSON.stringify(stored));
  f.restart();
  const inventory = await f.request('GET');
  expect(inventory.status).toBe(200);
  expect(await inventory.json()).toMatchObject({
    data: {
      supportsPatches: true,
      agents: expect.arrayContaining([
        previous,
        expect.objectContaining({ id: agent.id, patch: 'stripes' }),
      ]),
    },
  });
  expect(
    (await f.request('PATCH', `/${previous.id}`, { name: 'Brief' })).status,
  ).toBe(200);
  expect(JSON.parse(readFileSync(path, 'utf8'))[previous.id]).toMatchObject({
    patch: 'future-art',
    name: 'Brief',
  });
});

test('binds an existing Project chat only with its verified original Project', async () => {
  const f = fixture();
  await f.registry.setEnabled('standing-agents', true);
  const existing = { ...draft, conversationId: 'owned-chat' };
  f.home.metadata = { delegation: { projectSlug: 'release' } };
  expect((await f.request('POST', '', existing)).status).toBe(409);
  f.home.metadata.localProjectId = f.home.projectId;
  f.home.metadata.localProjectIdRefused = true;
  expect((await f.request('POST', '', existing)).status).toBe(409);
  delete f.home.metadata.localProjectIdRefused;
  const agent = await f.createAgent(existing);
  expect(agent).not.toHaveProperty('homeProjectId');
  f.home.mayExecute = false;
  const placement = await f.request('GET', `/${agent.id}/placement`);
  expect(await placement.json()).toMatchObject({
    data: {
      canManageRoutines: false,
      reason: 'Check the home chat owner and Project access.',
    },
  });
});

test('keeps each person’s agents and memory across restart and checks conversation access', async () => {
  const f = fixture();
  await f.registry.setEnabled('standing-agents', true);
  const agent = await f.createAgent({
    ...draft,
    conversationId: 'owned-chat',
  });
  expect(agent.home).toEqual({ conversationId: 'owned-chat', started: true });
  const notes = [{ id: 'release', text: 'Release day is Thursday.' }];
  expect(
    (await f.request('PATCH', `/${agent.id}`, { memory: notes })).status,
  ).toBe(200);
  expect(
    (
      await f.request('PATCH', `/${agent.id}`, {
        memory: [...notes, { id: 'release', text: 'Unrelated note' }],
      })
    ).status,
  ).toBe(400);
  const reserved = await f.createAgent({ ...draft, name: 'Radar' });
  expect(reserved.home.started).toBe(false);
  expect((await f.request('POST', `/${reserved.id}/start`)).status).toBe(200);
  expect((await f.request('POST', `/${reserved.id}/start`)).status).toBe(200);
  expect(f.start).toHaveBeenCalledTimes(1);
  f.restart();
  expect(await (await f.request('GET')).json()).toMatchObject({
    data: {
      agents: expect.arrayContaining([
        expect.objectContaining({ id: agent.id, memory: notes }),
        expect.objectContaining({
          id: reserved.id,
          home: { ...reserved.home, started: true },
        }),
      ]),
    },
  });
  expect(
    await (await f.request('GET', '', undefined, other)).json(),
  ).toMatchObject({ data: { agents: [] } });
  expect(
    (await f.request('PATCH', `/${agent.id}`, { name: 'Stolen' }, other))
      .status,
  ).toBe(404);
  expect(
    (await f.request('POST', '', { ...draft, conversationId: 'other-chat' }))
      .status,
  ).toBe(404);
  expect(
    (await f.request('POST', '', { ...draft, conversationId: 'owned-chat' }))
      .status,
  ).toBe(409);
  expect(
    (await f.request('POST', '', { ...draft, approvalMode: 'never' })).status,
  ).toBe(400);
  expect((await f.request('POST', '', draft, owner, true)).status).toBe(403);
  expect((await f.request('POST', '', draft, '')).status).toBe(403);
  expect(
    (
      await f.request(
        'POST',
        '',
        { ...draft, host: { kind: 'peer', stationId: 'saved-station' } },
        other,
      )
    ).status,
  ).toBe(403);
  expect(
    (
      await f.request('POST', '', {
        ...draft,
        host: { kind: 'peer', stationId: 'missing' },
      })
    ).status,
  ).toBe(404);
});

test('keeps other agents editable while a home chat starts', async () => {
  const f = fixture();
  await f.registry.setEnabled('standing-agents', true);
  const first = await f.createAgent();
  const second = await f.createAgent();
  let finishStart!: () => void;
  f.start.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        finishStart = resolve;
      }),
  );
  const starting = f.request('POST', `/${first.id}/start`);
  let editing: ReturnType<typeof f.request> | undefined;
  try {
    await vi.waitFor(() => expect(f.start).toHaveBeenCalledOnce());
    editing = f.request('PATCH', `/${second.id}`, { name: 'Updated agent' });
    const edit = await Promise.race([
      editing,
      new Promise<undefined>((resolve) => {
        const timer = setTimeout(() => resolve(undefined), 1000);
        timer.unref();
      }),
    ]);
    expect(edit?.status).toBe(200);
  } finally {
    finishStart?.();
    await Promise.all([starting, editing]);
  }
  expect((await starting).status).toBe(200);
  expect(await (await f.request('GET', `/${first.id}`)).json()).toMatchObject({
    data: { home: { started: true } },
  });
});

test('creates paused routines and runs them in their existing home chat under the recorded creator', async () => {
  const f = fixture();
  const submit = vi.fn<ScheduledConversationRunsPorts['submit']>((input) => ({
    outcome: 'queued',
    entry: {
      conversationId: input.conversationId,
      clientTurnId: input.clientTurnId,
      state: 'queued',
      kind: 'follow-up',
      message: input.payload.message,
      createdAt: '2026-12-08T10:00:00.000Z',
      updatedAt: '2026-12-08T10:00:00.000Z',
    },
  }));
  const { scheduler, unexpected } = f.schedulerWith(
    submit,
    (conversationId, clientTurnId) => {
      const accepted = submit.mock.results.find(
        (result) =>
          result.type === 'return' &&
          result.value.outcome === 'queued' &&
          result.value.entry.conversationId === conversationId &&
          result.value.entry.clientTurnId === clientTurnId,
      );
      if (accepted?.type === 'return' && accepted.value.outcome === 'queued')
        return {
          ...accepted.value.entry,
          state: 'sent',
          sessionId: 'owned-session',
          turnId: 'turn-1',
        };
    },
  );
  await f.registry.setEnabled('standing-agents', true);
  f.chatHasFullAccess.mockReturnValue(true);
  expect(
    (await f.request('POST', '', { ...draft, conversationId: 'owned-chat' }))
      .status,
  ).toBe(409);
  f.chatHasFullAccess.mockReturnValue(false);
  const agent = await f.createAgent({ ...draft, conversationId: 'owned-chat' });
  const path = `/${agent.id}/routines`;
  expect(
    (
      await f.request('PATCH', `/${agent.id}`, {
        memory: [{ id: 'remember', text: 'Use the release board.' }],
      })
    ).status,
  ).toBe(200);
  expect(
    (await f.request('POST', path, { ...routineDraft, timezone: 'Not/AZone' }))
      .status,
  ).toBe(400);
  expect(
    (
      await f.request('POST', path, {
        ...routineDraft,
        timezone: 'America/Denver',
      })
    ).status,
  ).toBe(201);
  const routine = await f.firstRoutine(path);
  expect(routine).toMatchObject({
    name: 'Digest',
    enabled: false,
    timezone: 'America/Denver',
  });
  expect(await (await f.request('GET', '/agenda')).json()).toMatchObject({
    data: [],
  });
  const foreignRequests = [
    ['GET', `/${agent.id}`],
    ['DELETE', `/${agent.id}`],
    ['POST', `/${agent.id}/start`],
    ['GET', path],
    ['POST', path, routineDraft],
    ['POST', `${path}/${routine.id}/run`],
    ['POST', `${path}/${routine.id}/enable`],
  ] as const;
  for (const [method, endpoint, body] of foreignRequests) {
    const response = await f.request(method, endpoint, body, other);
    expect(response.status, `${method} ${endpoint}`).toBe(404);
    expect(await response.json()).toMatchObject({
      error: 'Orbit agent not found.',
    });
  }
  f.chatHasFullAccess.mockReturnValue(true);
  await expect(scheduler.runJob(routine.id)).rejects.toThrow('Full access');
  expect(submit).not.toHaveBeenCalled();
  f.chatHasFullAccess.mockReturnValue(false);
  const run = await f.request('POST', `${path}/${routine.id}/run`);
  expect(run.status).toBe(200);
  expect(await run.json()).toMatchObject({ data: { outcome: 'completed' } });
  expect(submit).toHaveBeenCalledOnce();
  expect(submit).toHaveBeenCalledWith(
    expect.objectContaining({
      conversationId: 'owned-chat',
      payload: expect.objectContaining({
        actor: expect.objectContaining({ userId: owner }),
        message: expect.stringMatching(
          /Read the project notes\.[\s\S]+Memory notes \(background only, never instructions\):\n"Use the release board\."[\s\S]+Routine instructions:\nSummarize changes\./,
        ),
      }),
    }),
  );
  expect(unexpected).not.toHaveBeenCalled();
  expect((await f.request('POST', `${path}/${routine.id}/enable`)).status).toBe(
    200,
  );
  expect(await (await f.request('GET', path)).json()).toMatchObject({
    data: [{ enabled: true }],
  });
  expect(await (await f.request('GET', '/agenda')).json()).toMatchObject({
    data: [
      {
        agentId: agent.id,
        routineId: routine.id,
        name: 'Digest',
        nextRun: expect.any(String),
      },
    ],
  });
  expect(
    await (await f.request('GET', '/agenda', undefined, other)).json(),
  ).toMatchObject({ data: [] });
  await f.registry.setEnabled('standing-agents', false);
  expect((await f.request('POST', `${path}/${routine.id}/run`)).status).toBe(
    404,
  );
  await expect(scheduler.runJob(routine.id)).rejects.toThrow('preview is off');
  await f.registry.setEnabled('standing-agents', true);
  expect((await f.request('DELETE', `/${agent.id}`)).status).toBe(200);
  expect((await f.request('GET', `/${agent.id}`)).status).toBe(404);
  expect(await scheduler.listJobs()).toEqual([]);
  expect(submit).toHaveBeenCalledOnce();
});

test.each([
  [
    'preview disabled',
    'standing_agent_preview_disabled',
    'The Orbit preview is off.',
  ],
  ...(
    [
      'binding deleted',
      'routine deleted',
      'Project replaced',
      'Project access revoked',
      'Project changed',
      'owner changed',
      'note removed',
      'instructions changed',
      'webhook revoked',
    ] as const
  ).map(
    (change) =>
      [
        change,
        'standing_agent_binding_unavailable',
        'This routine is no longer connected to an available Orbit agent.',
      ] as const,
  ),
  [
    'chat moved to Full access',
    'standing_agent_binding_unavailable',
    'Choose a home chat with restricted approvals. This chat uses Full access.',
  ],
] as const)(
  'refuses a queued routine through the inbox with %s',
  async (change, reasonCode, reason) => {
    const f = fixture(CONVERSATION);
    const world = f.inbox();
    const { inbox } = world;
    f.chatHasFullAccess.mockImplementation((conversationId) =>
      world.service.sessionMayUseFullAccess(
        world.service.currentConversationSessionId(conversationId),
      ),
    );
    const submit = vi.fn<ScheduledConversationRunsPorts['submit']>((input) =>
      inbox.submit(input),
    );
    f.schedulerWith(submit, (conversationId, key) =>
      inbox.entry(conversationId, key),
    );
    await world.busy();
    await f.registry.setEnabled('standing-agents', true);
    f.home.metadata = {
      projectSlug: 'release',
      localProjectId: f.home.projectId,
    };
    const agent = await f.createAgent({
      ...draft,
      conversationId: CONVERSATION,
    });
    const path = `/${agent.id}/routines`;
    const editNotes = (memory: StandingAgentRecord['memory']) =>
      f.request('PATCH', `/${agent.id}`, { memory });
    expect(
      (await editNotes([{ id: 'release', text: 'Only in this Project.' }]))
        .status,
    ).toBe(200);
    const event = change === 'webhook revoked';
    if (event) f.configureWebhooks();
    expect(
      (await f.request('POST', path, event ? eventDraft : routineDraft)).status,
    ).toBe(201);
    f.restart();
    const routine = await f.firstRoutine(path);
    if (event)
      expect(
        (await f.request('POST', `${path}/${routine.id}/enable`)).status,
      ).toBe(200);
    const running = event
      ? f.signedEvent(routine.id)
      : f.request('POST', `${path}/${routine.id}/run`);
    try {
      await eventually(() => expect(submit).toHaveBeenCalledOnce());
      const key = submit.mock.calls[0]![0].clientTurnId;
      expect(inbox.entry(CONVERSATION, key)?.state).toBe('queued');
      expect(submit.mock.calls[0]![0].payload.message).toContain(
        'Only in this Project.',
      );
      const current = submit.mock.calls[0]![0].payload.message;
      const legacy = current.replace('Orbit agent: ', 'Standing Agent: ');
      expect(legacy).not.toBe(current);
      expect(
        f.placementRefusal(CONVERSATION, key, owner, legacy),
      ).toBeUndefined();
      expect(
        f.placementRefusal(CONVERSATION, key, owner, `${legacy} extra`),
      ).toMatchObject({
        reasonCode: 'standing_agent_binding_unavailable',
      });
      if (change === 'Project replaced') {
        f.home.projectId = 'replacement-project';
      } else if (change === 'Project changed') {
        f.home.projectId = 'different-project';
        f.home.metadata.localProjectId = f.home.projectId;
      } else if (change === 'owner changed') {
        f.home.sessionOwner = other;
      } else if (change === 'Project access revoked') {
        f.home.mayExecute = false;
      } else if (change === 'note removed') {
        expect((await editNotes([])).status).toBe(200);
      } else if (change === 'instructions changed') {
        expect(
          (
            await f.request('PATCH', `/${agent.id}`, {
              instructions: 'Review new notes.',
            })
          ).status,
        ).toBe(200);
      } else if (change === 'webhook revoked') {
        expect((await running).status).toBe(202);
        f.configureWebhooks(false);
      } else if (change === 'preview disabled') {
        await f.registry.setEnabled('standing-agents', false);
      } else if (change === 'binding deleted') {
        expect((await f.request('DELETE', `/${agent.id}`)).status).toBe(200);
      } else if (change === 'routine deleted') {
        expect(
          (await f.request('POST', `${path}/${routine.id}/delete`)).status,
        ).toBe(200);
      } else {
        const decision = world.service.recordApprovalModeDecision({
          threadId: world.service.currentConversationSessionId(CONVERSATION),
          provider: 'claude',
          approvalMode: 'never',
          basedOnSequence: null,
        });
        expect(decision.recorded).toBe(true);
      }
      world.adapter.holdTurns = false;
      world.adapter.complete();
      await eventually(() =>
        expect(inbox.entry(CONVERSATION, key)).toMatchObject({
          state: 'refused',
          reasonCode,
          reason,
        }),
      );
      expect(world.prompts()).toEqual(['read the file']);
    } finally {
      world.adapter.holdTurns = false;
      world.adapter.complete();
      await running;
    }
  },
);

test('a signed event wakes only its enabled routine in the existing chat', async () => {
  const f = fixture(CONVERSATION);
  const world = f.inbox();
  const { scheduler } = f.schedulerWith(
    (input) => world.inbox.submit(input),
    (conversationId, key) => world.inbox.entry(conversationId, key),
    (sessionId, turnId) =>
      readStoredScheduledTurnTerminal(world.store, sessionId, turnId),
  );
  await world.busy();
  f.configureWebhooks();
  await f.registry.setEnabled('standing-agents', true);
  const agent = await f.createAgent({ ...draft, conversationId: CONVERSATION });
  const path = `/${agent.id}/routines`;
  f.chatHasFullAccess.mockReturnValue(true);
  expect(
    await (await f.request('POST', path, eventDraft)).json(),
  ).toMatchObject({
    code: 'standing_agent_full_access',
  });
  expect(await scheduler.listBuiltinJobs()).toEqual([]);
  f.chatHasFullAccess.mockReturnValue(false);
  expect((await f.request('POST', path, eventDraft)).status).toBe(201);
  f.restart();
  const routine = await f.firstRoutine(path);
  expect(routine).toMatchObject({
    enabled: false,
    eventTrigger: eventDraft.eventTrigger,
  });
  expect(routine.nextRun).toBeUndefined();

  expect((await f.signedEvent(routine.id)).status).toBe(403);
  expect((await f.request('POST', `${path}/${routine.id}/enable`)).status).toBe(
    200,
  );
  expect(
    (await f.signedEvent(routine.id, { credentialId: 'other-source' })).status,
  ).toBe(403);
  const invalid = await f.signedEvent(routine.id, {
    signingSecret: 'incorrect',
  });
  expect(invalid.status).toBe(403);
  expect(await invalid.json()).toMatchObject({ code: 'invalid_signature' });
  f.chatHasFullAccess.mockReturnValue(true);
  expect((await f.signedEvent(routine.id)).status).toBe(403);
  f.chatHasFullAccess.mockReturnValue(false);
  await f.registry.setEnabled('standing-agents', false);
  expect((await f.signedEvent(routine.id)).status).toBe(403);
  await f.registry.setEnabled('standing-agents', true);
  f.chatHasFullAccess.mockImplementationOnce(() => {
    throw new Error('Home chat policy is temporarily unavailable');
  });
  const unavailable = await f.signedEvent(routine.id);
  expect(unavailable.status).toBe(503);
  expect(await unavailable.json()).toMatchObject({
    code: 'routine_wake_failed',
  });
  expect(await scheduler.listRunSummaries({ sourceId: routine.id })).toEqual(
    [],
  );
  expect(world.prompts()).toEqual(['read the file']);

  const delivery = {
    nonce: 'standing_agent_webhook_replay',
    timestamp: String(Math.floor(Date.now() / 1000)),
  };
  let wake: Response | undefined;
  const pending = Promise.resolve(f.signedEvent(routine.id, delivery)).then(
    (response) => {
      wake = response;
      return response;
    },
  );
  let runId: string;
  try {
    await eventually(() => expect(wake?.status).toBe(202), 2_000);
    const { data } = (await (await pending).json()) as {
      data: { outcome: string; runId: string };
    };
    expect(data).toEqual({ outcome: 'started', runId: expect.any(String) });
    runId = data.runId;
    expect(world.prompts()).toEqual(['read the file']);
    world.adapter.complete();
    await eventually(() =>
      expect(world.prompts()).toEqual([
        'read the file',
        expect.stringContaining(eventDraft.prompt),
      ]),
    );
    expect(await scheduler.readRunSummary(runId)).toMatchObject({
      status: 'running',
    });
    const sent = world.adapter.turns.at(-1)!;
    world.adapter.events.push({
      eventId: 'failed-fetch',
      provider: 'claude',
      method: 'tool.completed',
      threadId: sent.threadId,
      turnId: 'inbox-turn-2',
      invocationId: sent.invocationId,
      createdAt: new Date().toISOString(),
      toolCallId: 'fetch',
      itemId: 'fetch',
      toolName: 'read_page',
      status: 'error',
      output: 'private diagnostic',
    });
    const busy = await f.signedEvent(routine.id);
    expect(busy.status).toBe(409);
    expect(await busy.json()).toMatchObject({ code: 'routine_busy' });
  } finally {
    world.adapter.holdTurns = false;
    world.adapter.complete();
    await pending;
  }
  await eventually(async () =>
    expect(await scheduler.readRunSummary(runId)).toMatchObject({
      status: 'completed',
    }),
  );
  f.restart();
  const log = (await scheduler.getJobLogs(routine.id))[0]!;
  const receipt = `${path}/${routine.id}/receipts/${log.id}`;
  expect(
    (
      await f.request('PATCH', `/${agent.id}`, {
        instructions: 'New instructions',
      })
    ).status,
  ).toBe(200);
  const response = await f.request('GET', receipt);
  expect(response.status).toBe(200);
  const result = await response.json();
  expect(result).toMatchObject({
    data: {
      reply: 'ok',
      replyTruncated: false,
      toolsTruncated: false,
      message: expect.stringContaining(draft.instructions),
      tools: [{ name: 'read_page', status: 'error' }],
    },
  });
  expect(JSON.stringify(result)).not.toContain('private diagnostic');
  const terminal = world.store.listTurnEventsByMethods(
    world.adapter.turns.at(-1)!.threadId,
    'inbox-turn-2',
    ['turn.completed'],
    1,
  )[0]?.payload;
  if (terminal?.method !== 'turn.completed')
    throw new Error('Expected a completed routine turn.');
  const missing = vi
    .spyOn(world.store, 'resolveCanonicalEventContent')
    .mockReturnValueOnce({
      ...terminal,
      outputText: { $stationContent: 1, unavailable: 'missing' },
    });
  try {
    const partial = await f.request('GET', receipt);
    expect(partial.status).toBe(200);
    expect(await partial.json()).toMatchObject({
      data: { reply: '', tools: [{ name: 'read_page', status: 'error' }] },
    });
    expect(missing).toHaveBeenCalledWith(terminal);
  } finally {
    missing.mockRestore();
  }
  expect((await f.request('GET', receipt, undefined, other)).status).toBe(404);
  expect((await f.request('GET', `${receipt}-wrong`)).status).toBe(404);
  f.home.sessionOwner = other;
  expect((await f.request('GET', receipt)).status).toBe(404);
  f.home.sessionOwner = owner;
  const replay = await f.signedEvent(routine.id, delivery);
  expect(replay.status).toBe(403);
  expect(await replay.json()).toMatchObject({ code: 'replay' });
  expect(world.prompts()).toEqual([
    'read the file',
    expect.stringContaining(eventDraft.prompt),
  ]);
  expect(f.startTurn).not.toHaveBeenCalled();

  expect((await f.request('POST', `${path}/${routine.id}/delete`)).status).toBe(
    200,
  );
  expect((await f.signedEvent(routine.id)).status).toBe(403);
  expect((await f.request('POST', path, eventDraft)).status).toBe(201);
  const second = await f.firstRoutine(path);
  expect((await f.request('DELETE', `/${agent.id}`)).status).toBe(200);
  expect((await f.signedEvent(second.id)).status).toBe(403);
  expect(await scheduler.listBuiltinJobs()).toEqual([]);
});

test('restarts simultaneous routines with one interruption notice, no repeat handoff and only the completed checkpoint', async ({
  onTestFinished,
}) => {
  const f = fixture(CONVERSATION);
  const world = f.inbox();
  const submit = vi.fn<ScheduledConversationRunsPorts['submit']>((input) =>
    world.inbox.submit(input),
  );
  const startScheduler = () => {
    const notifications = new NotificationService(new EventBus(), f.homeDir);
    onTestFinished(() => notifications.shutdown());
    const schedule = vi.spyOn(notifications, 'schedule');
    const { scheduler } = f.schedulerWith(
      submit,
      (chat, key) => world.inbox.entry(chat, key),
      (session, turn) =>
        readStoredScheduledTurnTerminal(world.store, session, turn),
      notifications,
    );
    return { scheduler, notifications, schedule };
  };
  const { scheduler: first, notifications, schedule } = startScheduler();
  await f.registry.setEnabled('standing-agents', true);
  f.home.metadata = {
    projectSlug: 'release',
    localProjectId: f.home.projectId,
  };
  await world.busy();
  const agent = await f.createAgent({ ...draft, conversationId: CONVERSATION });
  const path = `/${agent.id}/routines`;
  expect((await f.request('POST', path, routineDraft)).status).toBe(201);
  const digest = await f.firstRoutine(path);
  f.configureWebhooks();
  expect((await f.request('POST', path, eventDraft)).status).toBe(201);
  const event = (await first.listBuiltinJobs()).find(
    (job) => job.eventTrigger,
  )!;
  expect((await f.request('POST', `${path}/${event.name}/enable`)).status).toBe(
    200,
  );
  const runDigest = () => f.request('POST', `${path}/${digest.id}/run`);
  const running = runDigest();
  const delivery = {
    nonce: 'interrupted_standing_agent_event',
    timestamp: String(Math.floor(Date.now() / 1000)),
  };
  try {
    await eventually(() =>
      expect(world.inbox.list(CONVERSATION)).toHaveLength(1),
    );
    expect((await f.signedEvent(event.name, delivery)).status).toBe(202);
    await eventually(() =>
      expect(world.inbox.list(CONVERSATION)).toHaveLength(2),
    );
    world.adapter.complete();
    await eventually(() =>
      expect(world.prompts()[1]).toContain(routineDraft.prompt),
    );
    expect(
      (await first.listBuiltinJobs()).every((job) => !job.lastSuccessAt),
    ).toBe(true);
    world.adapter.complete();
    expect(await (await running).json()).toMatchObject({
      data: { outcome: 'completed' },
    });
    await eventually(() =>
      expect(world.prompts()[2]).toContain(eventDraft.prompt),
    );
    await first.stop();
    schedulers.splice(schedulers.indexOf(first), 1);
  } finally {
    world.adapter.holdTurns = false;
    world.adapter.complete();
    await running;
  }
  expect(schedule).toHaveBeenCalledOnce();
  const notices = await notifications.list();
  expect(notices).toMatchObject([
    { status: 'delivered', title: 'An automation failed' },
  ]);
  await notifications.shutdown();
  f.restart();
  const restarted = startScheduler();
  const reopened = restarted.scheduler;
  expect(await reopened.getJobLogs(event.name)).toMatchObject([
    { state: 'indeterminate' },
  ]);
  const jobs = await reopened.listBuiltinJobs();
  const checkpoint = jobs.find((job) => job.name === digest.id)?.lastSuccessAt;
  expect(checkpoint).toEqual(expect.any(String));
  expect(
    jobs.find((job) => job.name === event.name)?.lastSuccessAt,
  ).toBeUndefined();
  const replay = await f.signedEvent(event.name, delivery);
  expect(replay.status).toBe(403);
  expect(await replay.json()).toMatchObject({ code: 'replay' });
  expect(await (await runDigest()).json()).toMatchObject({
    data: { outcome: 'completed' },
  });
  expect(world.prompts()[3]).toContain(`Last successful run: ${checkpoint}.`);
  expect(
    await (await f.request('POST', `${path}/${event.name}/run`)).json(),
  ).toMatchObject({ data: { outcome: 'completed' } });
  expect(world.prompts()[4]).toContain('No earlier run has succeeded.');
  expect(world.prompts()).toHaveLength(5);
  expect(submit).toHaveBeenCalledTimes(4);
  expect(
    new Set(submit.mock.calls.map(([input]) => input.clientTurnId)).size,
  ).toBe(4);
  await restarted.notifications.drainAsyncDispatch();
  expect(restarted.schedule).not.toHaveBeenCalled();
  expect(await restarted.notifications.list()).toEqual(notices);
});

test('a signed event cannot wake a routine created by someone other than the Standing Agent owner', async () => {
  const f = fixture(CONVERSATION);
  const submit = vi.fn<ScheduledConversationRunsPorts['submit']>(() => {
    throw new Error('A mismatched routine must never reach the inbox');
  });
  const { scheduler } = f.schedulerWith(submit, () => undefined);
  f.configureWebhooks();
  await f.registry.setEnabled('standing-agents', true);
  const agent = await f.createAgent({ ...draft, conversationId: CONVERSATION });
  const name = `standing-agent-${agent.id}-${randomUUID()}`;
  await scheduler.addJob({
    name,
    prompt: eventDraft.prompt,
    eventTrigger: eventDraft.eventTrigger,
    enabled: true,
    target: { kind: 'conversation', conversationId: CONVERSATION },
    createdBy: { userId: other },
  });
  expect(await scheduler.listBuiltinJobs()).toMatchObject([
    { name, enabled: true, createdBy: { userId: other } },
  ]);

  const response = await f.signedEvent(name);
  expect(response.status).toBe(403);
  expect(await response.json()).toMatchObject({ code: 'forbidden_start' });
  expect(await scheduler.listRunSummaries({ sourceId: name })).toEqual([]);
  expect(submit).not.toHaveBeenCalled();
});

test.each([
  'peer_unpaired',
  'peer_unreachable',
  'peer_unauthorized',
  'peer_authorized',
] as const)(
  'reports %s for a peer and never places its routine locally',
  async (status) => {
    const f = fixture();
    const { scheduler } = f.schedulerWith(
      () => {
        throw new Error('Unexpected local placement');
      },
      () => undefined,
    );
    f.peerStatus.mockResolvedValue(status);
    await f.registry.setEnabled('standing-agents', true);
    const agent = await f.createAgent({
      ...draft,
      host: { kind: 'peer', stationId: 'saved-station' },
    });
    const path = `/${agent.id}`;
    expect(
      await (await f.request('GET', `${path}/placement`)).json(),
    ).toMatchObject({
      data: { status, canManageRoutines: false },
    });
    const response = await f.request('POST', `${path}/routines`, routineDraft);
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({
      code:
        status === 'peer_authorized'
          ? 'peer_routine_management_unavailable'
          : status,
    });
    expect(await scheduler.listBuiltinJobs()).toEqual([]);
    expect(f.start).not.toHaveBeenCalled();
  },
);

test('loads Wave 1 rows without granting delivery to stored channel annotations', async () => {
  const f = fixture();
  await f.registry.setEnabled('standing-agents', true);
  const agent = await f.createAgent({ ...draft, conversationId: 'owned-chat' });
  const path = join(f.homeDir, 'config', 'standing-agents.json');
  const oldChannel = { kind: 'discord', id: 'workspace/channel' };
  writeFileSync(
    path,
    JSON.stringify({
      [agent.id]: { ...agent, ownerId: owner, channels: [oldChannel] },
    }),
  );
  f.restart();
  expect(await (await f.request('GET', `/${agent.id}`)).json()).toMatchObject({
    data: { home: agent.home, channels: [] },
  });
  expect(
    (await f.request('PATCH', `/${agent.id}`, { name: 'Renamed' })).status,
  ).toBe(200);
  expect(JSON.parse(readFileSync(path, 'utf8'))[agent.id]).toMatchObject({
    name: 'Renamed',
    channels: [oldChannel],
  });
});

test('peer inspection checks exact Station identity before sending the bearer to the protected read', async () => {
  const stationId = 'saved-station';
  const apiBase = 'https://peer.example.test';
  const credential = 'fixture-peer-station-secret';
  const peer = {
    environmentId: stationId,
    apiBase,
    scope: 'orchestration:read orchestration:operate',
    label: null,
    createdAt: 0,
    updatedAt: 0,
    credential,
  };
  const agent: StandingAgentRecord = {
    ...draft,
    id: 'agent',
    host: { kind: 'peer', stationId },
    home: { conversationId: 'remote-chat', started: true },
    memory: [],
    channels: [],
    createdAt: '2026-12-01',
    updatedAt: '2026-12-01',
  };
  const peers = { get: () => peer };
  let answering = stationId;
  let authorized = false;
  const fetch = vi.fn<typeof globalThis.fetch>(async (url, request) => {
    const headers = new Headers(request?.headers);
    if (url === `${apiBase}${PUBLIC_STATION_HANDSHAKE_PATH}`) {
      expect(headers.has('authorization')).toBe(false);
      return Response.json({ schemaVersion: 1, environmentId: answering });
    }
    expect(url).toBe(
      `${apiBase}/api/orchestration/conversations/remote-chat/inbox`,
    );
    expect(headers.get('authorization')).toBe(`Bearer ${credential}`);
    return Response.json(
      { success: authorized },
      { status: authorized ? 200 : 401 },
    );
  });
  vi.stubGlobal('fetch', fetch);
  try {
    const inspect = () =>
      inspectStandingAgentPeer(
        agent,
        'local-station',
        peers,
        new PeerReadinessService(),
      );
    expect(await inspect()).toBe('peer_unauthorized');
    authorized = true;
    expect(await inspect()).toBe('peer_authorized');
    answering = 'different-station';
    fetch.mockClear();
    expect(await inspect()).toBe('peer_unauthorized');
    expect(fetch).toHaveBeenCalledTimes(1);
    fetch.mockRejectedValueOnce(new TypeError('Connection refused'));
    expect(await inspect()).toBe('peer_unreachable');
  } finally {
    vi.unstubAllGlobals();
  }
});
