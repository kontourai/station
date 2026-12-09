import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { StandingAgentRecord } from '@kontourai/station-contracts/standing-agents';
import { Hono } from 'hono';
import { afterEach, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { FeaturePreviewRegistry } from '../../../services/feature-previews/feature-preview-registry.js';
import {
  StandingAgentsService,
  standingAgentRoutineTurnKey,
} from '../../../services/orchestration/standing-agents-service.js';
import {
  ScheduledConversationRuns,
  type ScheduledConversationRunsPorts,
} from '../../../services/scheduling/scheduled-conversation-runs.js';
import { createSchedulerLedger } from '../../../services/scheduling/scheduler-ledger.js';
import { SchedulerService } from '../../../services/scheduling/scheduler-service.js';
import {
  STATION_CONTROL_ORIGIN_AGENT_TOOL,
  STATION_CONTROL_ORIGIN_HEADER,
} from '../../../tools/station-control-shared.js';
import { createLogger } from '../../../utils/logger.js';
import { createStandingAgentRoutes } from '../standing-agents.js';

const root = '/api/orchestration/standing-agents';
const owner = 'human:local:operator';
const other = 'human:local:member';
const draft = {
  name: 'Morning brief',
  instructions: 'Read the project notes.',
  host: { kind: 'local' },
  agentSlug: 'station',
};
const makeTempDir = trackTempDirs();
const schedulers: SchedulerService[] = [];
afterEach(async () => {
  for (const scheduler of schedulers.splice(0)) await scheduler.stop();
});

function fixture() {
  const homeDir = makeTempDir('standing-agent-routes-');
  const logger = createLogger({ name: 'standing-agent-test' });
  const registry = new FeaturePreviewRegistry(homeDir, logger);
  const preview = registry.bind({
    id: 'standing-agents',
    label: 'Standing Agents',
    description: 'Standing Agent test.',
  });
  const enabled = () =>
    preview.select({ enabled: () => true, disabled: () => false });
  const start = vi.fn(async () => {});
  let scheduler: SchedulerService | undefined;
  const makeService = () =>
    new StandingAgentsService({
      homeDir,
      scheduler: () => scheduler,
      enabled,
      peers: () => [{ id: 'saved-station', name: 'Workshop' }],
      start,
    });
  let service = makeService();
  function app() {
    return new Hono().route(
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
                mayRead: (chat) => chat === 'owned-chat',
                mayMutate: (chat) => userId === owner && chat === 'owned-chat',
              }
            : undefined;
        },
        operator: (request) => request.headers.get('x-test-user') === owner,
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
    registry,
    start,
    homeDir,
    restart() {
      service = makeService();
      mounted = app();
    },
    schedulerWith(
      submit: ScheduledConversationRunsPorts['submit'],
      entry: ScheduledConversationRunsPorts['entry'],
    ) {
      const unexpected = vi.fn(() => {
        throw new Error('The routine must use the conversation inbox.');
      });
      scheduler = new SchedulerService({
        logger,
        builtin: {
          ledger: createSchedulerLedger({
            directory: join(homeDir, 'scheduler'),
          }),
          turnAdapter: { invoke: unexpected },
          jobRefusal: (job) => service.routineRefusal(job),
          conversationRuns: new ScheduledConversationRuns({
            submit,
            entry,
            prepareRoutine: (input, key) => ({
              key: standingAgentRoutineTurnKey(input.jobName, key),
              prompt: service.routinePrompt(input.jobName, input.prompt),
            }),
            turnTerminal: () => ({ kind: 'completed' }),
            startDedicated: unexpected,
            isIndeterminateStart: () => false,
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

test('keeps each person’s agents and memory across restart and checks conversation access', async () => {
  const f = fixture();
  await f.registry.setEnabled('standing-agents', true);
  const create = await f.request('POST', '', {
    ...draft,
    conversationId: 'owned-chat',
  });
  expect(create.status).toBe(201);
  const { data: agent }: { data: StandingAgentRecord } = await create.json();
  expect(agent.home).toEqual({ conversationId: 'owned-chat', started: true });
  const notes = [{ id: 'release', text: 'Release day is Thursday.' }];
  expect(
    (await f.request('PATCH', `/${agent.id}`, { memory: notes })).status,
  ).toBe(200);
  const second = await f.request('POST', '', { ...draft, name: 'Radar' });
  const { data: reserved }: { data: StandingAgentRecord } = await second.json();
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
  expect((await f.request('DELETE', `/${agent.id}`)).status).toBe(200);
  expect((await f.request('GET', `/${agent.id}`)).status).toBe(404);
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
  const { data: agent }: { data: StandingAgentRecord } = await (
    await f.request('POST', '', { ...draft, conversationId: 'owned-chat' })
  ).json();
  const path = `/${agent.id}/routines`;
  expect(
    (
      await f.request('PATCH', `/${agent.id}`, {
        memory: [{ id: 'remember', text: 'Use the release board.' }],
      })
    ).status,
  ).toBe(200);
  expect(
    (
      await f.request('POST', path, {
        name: 'Digest',
        cron: '0 9 * * 1-5',
        prompt: 'Summarize changes.',
      })
    ).status,
  ).toBe(201);
  const {
    data: [routine],
  } = await (await f.request('GET', path)).json();
  expect(routine).toMatchObject({ name: 'Digest', enabled: false });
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
          /Read the project notes\.[\s\S]+Use the release board\.[\s\S]+Summarize changes\./,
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
  await f.registry.setEnabled('standing-agents', false);
  expect((await f.request('POST', `${path}/${routine.id}/run`)).status).toBe(
    404,
  );
  await expect(scheduler.runJob(routine.id)).rejects.toThrow('preview is off');
  await f.registry.setEnabled('standing-agents', true);
  expect((await f.request('DELETE', `/${agent.id}`)).status).toBe(200);
  await expect(scheduler.runJob(routine.id)).rejects.toThrow(
    'binding is unavailable',
  );
  expect(submit).toHaveBeenCalledOnce();
});
