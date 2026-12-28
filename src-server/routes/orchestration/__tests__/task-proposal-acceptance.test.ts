import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { sessionReadAuthorityFromRequest } from '@kontourai/station-contracts/tenancy';
import { afterEach, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { EventStore } from '../../../services/orchestration/event-store.js';
import { ProjectTaskRoomRevisionEvidenceBridge } from '../../../services/orchestration/project-task-room-revision-evidence-bridge.js';
import { ProjectTaskRoomRuntime } from '../../../services/orchestration/project-task-room-runtime.js';
import type { SessionAssistantTurnQueryOutcome } from '../../../services/orchestration/session-query-module.js';
import { TaskGraphService } from '../../../services/projects/task-graph-service.js';
import { EnvironmentSecurityService } from '../../../services/ssh/environment-security-service.js';
import { createTaskRoutes } from '../tasks.js';

const temp = trackTempDirs();
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of cleanups.splice(0)) await close();
});
const proposal = {
  title: 'Installer progress',
  goal: 'Show progress.',
  doneWhen: ['Steps have counts.'],
  firstStep: 'Find the installer.',
};
const proposalAnswer =
  '```station-task-proposal\n' + JSON.stringify(proposal) + '\n```';
const brief =
  '## Goal\n\nShow progress.\n\n## Done when\n\n- [ ] Steps have counts.\n\n## Suggested first step\n\nFind the installer.';
const input = {
  projectId: 'alpha',
  title: 'Installer progress',
  description: 'Show progress.',
  proposalBrief: brief,
  shapingSource: { sessionId: 'shaping-session', turnId: 'shaping-turn' },
};
async function fixture(
  options: {
    checkLedgerBeforeCreate?: boolean;
    prompt?: string;
    canChangeSession?: () => boolean;
    automationChatHold?: NonNullable<
      Parameters<typeof createTaskRoutes>[1]
    >['automationChatHold'];
  } = {},
  outcome: SessionAssistantTurnQueryOutcome = {
    status: 'found',
    sessionId: 'shaping-session',
    turnId: 'shaping-turn',
    projectSlug: 'alpha',
    message: {
      id: 'answer',
      role: 'assistant',
      parts: [{ type: 'text', text: proposalAnswer }],
    },
  },
) {
  const directory = temp('station-proposal-');
  const service = new TaskGraphService(directory, {
    projectService: {
      getProject: (slug) => ({
        id: slug,
        slug,
        name: slug,
        workingDirectory: directory,
        createdAt: '2026-10-15T00:00:00Z',
        updatedAt: '2026-10-15T00:00:00Z',
      }),
    },
  });
  const store = new EventStore(join(directory, 'events.sqlite'));
  const backing = store.createProjectTaskRoomWorkingState();
  const working = { ...backing, settle: vi.fn(backing.settle) };
  let current = true;
  const security = new EnvironmentSecurityService({ homeDir: directory });
  await security.initialize();
  const revisionEvidence = new ProjectTaskRoomRevisionEvidenceBridge({
    eventStore: store,
    security,
  });
  const room = new ProjectTaskRoomRuntime({
    taskGraph: service,
    revisionEvidence,
    projectForId: (id) => ({ id, slug: id }),
    history: (authority) => store.createProjectTaskRoomHistory(authority),
    working,
    requestAuthority: {
      isCurrent: () => current,
      resolve: async () =>
        current
          ? {
              kind: 'granted',
              operatorId: 'owner',
              deviceId: 'device',
              policyRevision: 'v1',
            }
          : { kind: 'revoked' },
    },
  });
  cleanups.push(async () => {
    await room.close();
    store.close();
  });
  const read = vi.fn(async () => outcome);
  const app = createTaskRoutes(service, {
    resolveProviderWorkItem: async () => undefined,
    githubIssueImport: {
      firstPrompt: (id) =>
        id === 'shaping-session' ? options.prompt : undefined,
      enabled: () => true,
      operator: () => true,
      repository: async () => ({ owner: 'acme', name: 'widgets' }),
      reader: {
        searchOpenIssues: vi.fn(),
        observeWorkItem: async (workItemRef) => ({
          status: 'observed',
          observation: {
            workItemRef,
            url: 'https://github.com/acme/widgets/issues/42',
            state: 'open',
            title: 'Installer progress',
            labels: [],
            observedAt: '2026-12-12T00:00:00Z',
            updatedAt: '2026-12-10T00:00:00Z',
          },
        }),
      },
    },
    taskDispatcher: { dispatch: vi.fn() },
    readAuthorityForRequest: () =>
      sessionReadAuthorityFromRequest('owner', undefined, undefined),
    canReadSession: () => true,
    canChangeSession: options.canChangeSession ?? (() => true),
    readAssistantTurn: read,
    seedProposalBrief: (input) => room.seedProposalBrief(input),
    ...(options.automationChatHold
      ? { automationChatHold: options.automationChatHold }
      : {}),
    ...(options.checkLedgerBeforeCreate === false
      ? {}
      : { proposalBriefRefusal: (text) => room.proposalBriefRefusal(text) }),
  });
  const accept = (
    changes: Partial<typeof input> & {
      agentId?: string;
      githubIssueImport?: true;
      workItemRef?: string;
    } = {},
  ) =>
    app.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...input, ...changes }),
    });
  return {
    directory,
    app,
    service,
    read,
    accept,
    room,
    revisionEvidence,
    working,
    revoke: () => {
      current = false;
    },
  };
}

test('acceptance durably commits the brief and first Session link, and retries keep one Task', async () => {
  const { directory, service, accept, read, room, working } = await fixture();
  expect(service.listTasks()).toEqual([]);
  const response = await accept();
  expect(response.status, await response.text()).toBe(201);
  expect(read).toHaveBeenCalledWith(
    expect.objectContaining({
      sessionId: 'shaping-session',
      turnId: 'shaping-turn',
    }),
  );
  const reopened = new TaskGraphService(directory);
  const [task] = reopened.listTasks();
  expect(task).toMatchObject({
    title: 'Installer progress',
    description: 'Show progress.',
  });
  expect(task.sessionId).toBeUndefined();
  expect(task.agentId).toBeUndefined();
  expect(reopened.readSessionRelations('shaping-session').links).toEqual([
    expect.objectContaining({
      sourceId: task.id,
      targetId: 'shaping-session',
      relationType: 'spawned_session',
      source: 'user',
      createdAt: task.createdAt,
      metadata: { shapingTurnId: 'shaping-turn', proposalBriefSaved: true },
    }),
  ]);
  const request = new Request('http://station.test');
  expect(await room.document({ taskId: task.id, request })).toMatchObject({
    text: brief,
  });
  expect(working.settle.mock.calls[0][0].operations).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        actor: {
          actorId: `human:${createHash('sha256').update('owner\0device').digest('hex')}`,
          kind: 'human',
        },
      }),
    ]),
  );
  const edit = await room.editPlan({
    taskId: task.id,
    request,
    intentId: 'later-edit',
    desiredText: 'A later human edit',
    selection: { anchor: 0, focus: 0 },
  });
  if (edit.kind !== 'planned') throw new Error('Expected a plan');
  expect(
    await room.submitBatch({
      taskId: task.id,
      request,
      intentId: edit.intentId,
      intentDigest: edit.digest,
    }),
  ).toMatchObject({ kind: 'committed' });
  expect((await accept()).status).toBe(201);
  expect(await room.document({ taskId: task.id, request })).toMatchObject({
    text: 'A later human edit',
  });
  expect(reopened.listTasks()).toHaveLength(1);
});

test.each([
  { status: 'not-found' },
  { status: 'unavailable' },
  {
    status: 'found',
    sessionId: 'shaping-session',
    turnId: 'shaping-turn',
    projectSlug: 'other-project',
    message: { id: 'answer', role: 'assistant', parts: [] },
  },
] satisfies SessionAssistantTurnQueryOutcome[])(
  'refuses an unreadable or out-of-project shaping source: $status',
  async (outcome) => {
    const { service, accept } = await fixture({}, outcome);
    expect((await accept()).status).toBe(
      outcome.status === 'unavailable' ? 503 : 404,
    );
    expect(service.listTasks()).toEqual([]);
    expect(service.readSessionRelations('shaping-session').links).toEqual([]);
  },
);

test('revoking source access during workspace capture commits neither Task nor link', async () => {
  const directory = temp('station-proposal-revoked-');
  let current = true;
  const service = new TaskGraphService(directory, {
    projectService: {
      getProject: () => {
        current = false;
        return {
          id: 'alpha',
          slug: 'alpha',
          name: 'Alpha',
          workingDirectory: directory,
          createdAt: '2026-10-15T00:00:00Z',
          updatedAt: '2026-10-15T00:00:00Z',
        };
      },
    },
  });
  await expect(
    service.createTask(input, undefined, undefined, () => current),
  ).rejects.toThrow('Shaping source is no longer available');
  expect(new TaskGraphService(directory).listTasks()).toEqual([]);
  expect(service.readSessionRelations('shaping-session').links).toEqual([]);
});

test('a document that stays unwritable reports recoverable creation and retry seeds the same Task', async () => {
  const { working, service, accept, room } = await fixture();
  const fault = vi
    .spyOn(working, 'settle')
    .mockResolvedValue({ kind: 'unavailable' });
  const failed = await accept();
  // Tried again on its own first; only then does the person hear about it.
  expect(fault.mock.calls.length).toBeGreaterThan(1);
  expect(failed.status).toBe(503);
  expect(await failed.json()).toMatchObject({
    code: 'task_proposal_brief_unsaved',
    error: expect.stringContaining(
      'Task created, but its brief could not be saved',
    ),
  });
  const [task] = service.listTasks();
  expect(task.description).toBe('Show progress.');
  expect(
    service.readSessionRelations('shaping-session').links[0].metadata
      ?.proposalBriefSaved,
  ).toBeUndefined();
  fault.mockRestore();
  expect((await accept()).status).toBe(201);
  expect(service.listTasks().map((task) => task.id)).toEqual([task.id]);
  expect(
    await room.document({
      taskId: task.id,
      request: new Request('http://station.test'),
    }),
  ).toMatchObject({ text: brief });
});

test('a document write that fails once is repeated without the person', async () => {
  const { working, service, accept, room } = await fixture();
  vi.spyOn(working, 'settle').mockResolvedValueOnce({ kind: 'unavailable' });
  expect((await accept()).status).toBe(201);
  const [task, ...others] = service.listTasks();
  expect(others).toEqual([]);
  expect(
    await room.document({
      taskId: task.id,
      request: new Request('http://station.test'),
    }),
  ).toMatchObject({ text: brief });
});

test('document authority loss reports a recoverable failure without writing under another principal', async () => {
  const { revoke, service, accept, working } = await fixture();
  revoke();
  const settle = vi.spyOn(working, 'settle');
  expect((await accept()).status).toBe(503);
  expect(service.listTasks()).toHaveLength(1);
  expect(settle).not.toHaveBeenCalled();
});

test('accepted proposals remain unassigned work and reconciliation publishes no agent activity', async () => {
  const { service, accept, room } = await fixture();
  expect((await accept()).status).toBe(201);
  const [task] = service.listTasks();
  expect(task.sessionId).toBeUndefined();
  expect(task.agentId).toBeUndefined();
  await room.reconcileAgentLifecycles([task.id]);
  const history = await room.history({
    taskId: task.id,
    request: new Request('http://station.test'),
  });
  expect(history.kind).toBe('available');
  if (history.kind !== 'available')
    throw new Error('Expected readable history');
  expect(
    history.records.filter(
      (record) => record.body.kind === 'live-work-started',
    ),
  ).toEqual([]);
});

test('two Projects accepting one proposal create only one Task and disclose no destination in the refusal', async () => {
  const { accept, service } = await fixture(
    {},
    {
      status: 'found',
      sessionId: 'shaping-session',
      turnId: 'shaping-turn',
      message: {
        id: 'answer',
        role: 'assistant',
        parts: [{ type: 'text', text: proposalAnswer }],
      },
    },
  );
  const results = await Promise.all([accept(), accept({ projectId: 'beta' })]);
  expect(results.map((response) => response.status).sort()).toEqual([201, 400]);
  expect(
    await results.find((response) => response.status === 400)?.json(),
  ).toEqual({
    success: false,
    code: 'task_proposal_other_project',
    error:
      'This proposal was accepted in another Project. Ask for a new proposal to create a separate Task.',
  });
  expect(service.listTasks()).toHaveLength(1);
});

test('concurrent acceptance saves one brief and both callers succeed', async () => {
  const { accept, room, service } = await fixture();
  // Both plans observe the empty document before either submission commits.
  const submit = room.submitBatch.bind(room);
  let release!: () => void;
  const bothPlanned = new Promise<void>((resolve) => {
    release = resolve;
  });
  let arrivals = 0;
  vi.spyOn(room, 'submitBatch').mockImplementation(async (input) => {
    if (++arrivals === 2) release();
    await bothPlanned;
    return submit(input);
  });
  const responses = await Promise.all([accept(), accept()]);
  expect(responses.map((response) => response.status)).toEqual([201, 201]);
  expect(service.listTasks()).toHaveLength(1);
  expect(
    await room.document({
      taskId: service.listTasks()[0].id,
      request: new Request('http://station.test'),
    }),
  ).toMatchObject({ text: brief });
});

test.each([
  { title: 'Invented title' },
  { description: 'Invented goal' },
  { proposalBrief: 'Invented brief' },
])(
  'rejects client proposal edits before creating any Task: %j',
  async (changes) => {
    const { accept, service } = await fixture();
    expect((await accept(changes)).status).toBe(409);
    expect(service.listTasks()).toEqual([]);
  },
);

test('a readable ordinary answer cannot attest a proposal', async () => {
  const { read, accept, service } = await fixture();
  read.mockResolvedValue({
    status: 'found',
    sessionId: 'shaping-session',
    turnId: 'shaping-turn',
    projectSlug: 'alpha',
    message: {
      id: 'ordinary',
      role: 'assistant',
      parts: [{ type: 'text', text: 'Plain answer' }],
    },
  });
  expect((await accept()).status).toBe(409);
  expect(service.listTasks()).toEqual([]);
});

test('rejects an assigned agent on proposal acceptance without creating a Task', async () => {
  const { accept, service } = await fixture();
  const response = await accept({ agentId: 'station' });
  expect(response.status).toBe(409);
  expect(service.listTasks()).toEqual([]);
  expect(service.readSessionRelations('shaping-session').links).toEqual([]);
});

test('accepts and durably seeds a long proposal brief (#4007)', async () => {
  const goal = 'g'.repeat(11_700);
  const long = { ...proposal, goal };
  const { read, accept, service, working, room } = await fixture();
  read.mockResolvedValue({
    status: 'found',
    sessionId: 'shaping-session',
    turnId: 'shaping-turn',
    projectSlug: 'alpha',
    message: {
      id: 'answer',
      role: 'assistant',
      parts: [
        {
          type: 'text',
          text: `\`\`\`station-task-proposal\n${JSON.stringify(long)}\n\`\`\``,
        },
      ],
    },
  });
  const longBrief = `## Goal\n\n${goal}\n\n## Done when\n\n- [ ] Steps have counts.\n\n## Suggested first step\n\nFind the installer.`;
  expect(longBrief.length).toBeGreaterThan(5_479);
  expect(longBrief.length).toBeLessThanOrEqual(12_000);
  const response = await accept({
    description: goal,
    proposalBrief: longBrief,
  });
  expect(response.status, await response.clone().text()).toBe(201);
  const tasks = service.listTasks();
  expect(tasks).toHaveLength(1);
  expect(working.settle).toHaveBeenCalled();
  expect(
    await room.document({
      taskId: tasks[0].id,
      request: new Request('http://station'),
    }),
  ).toMatchObject({ kind: 'snapshot', text: longBrief });
});

/**
 * Fill the Station-wide ledger (#4055) with signed snapshots from other Tasks,
 * demanding a capacity refusal even for the smallest filler document.
 */
async function fillRevisionLedger(
  service: TaskGraphService,
  room: ProjectTaskRoomRuntime,
  bridge: ProjectTaskRoomRevisionEvidenceBridge,
  working: Awaited<ReturnType<typeof fixture>>['working'],
) {
  const request = new Request('http://station.test');
  const fillers: string[] = [];
  for (const size of [
    120_000, 60_000, 30_000, 15_000, 7_500, 2_000, 500, 50, 1,
  ]) {
    const filler = await service.createTask({
      projectId: 'alpha',
      title: `Ledger filler ${size}`,
      description: 'Fills the ledger.',
      createdBy: 'user',
    } as Parameters<TaskGraphService['createTask']>[0]);
    fillers.push(filler.id);
    await room.discover({ taskId: filler.id, request });
    let text = 'f'.repeat(size);
    for (let index = 0; ; index += 1) {
      if (index > 20) throw new Error('the revision ledger never filled');
      const plan = await room.editPlan({
        taskId: filler.id,
        request,
        intentId: `fill-${size}-${index}`,
        desiredText: text,
        selection: { anchor: 0, focus: 0 },
      });
      if (plan.kind !== 'planned') throw new Error(`plan was ${plan.kind}`);
      const result = await room.submitBatch({
        taskId: filler.id,
        request,
        intentId: plan.intentId,
        intentDigest: plan.digest,
      });
      expect(result).toMatchObject({ kind: 'committed' });
      const document = await room.readPlanForReview(filler.id, request);
      if (document.kind !== 'available') throw new Error('expected plan');
      const candidate = await working.readRevisionPublication({
        scope: {
          projectId: 'alpha',
          taskId: filler.id,
          documentId: document.documentId,
        },
      });
      if (candidate.kind !== 'available') {
        throw new Error(`revision publication was ${candidate.kind}`);
      }
      expect(candidate.publication.workingRevision).toBe(document.revision);
      const recorded = bridge.recordPublication(candidate.publication);
      if (recorded.kind === 'refused') {
        expect(recorded.reason).toBe('capacity_exceeded');
        break;
      }
      expect(recorded.kind).toBe('recorded');
      text += 'g';
    }
  }
  expect(await working.revisionLedgerUsage?.()).toMatchObject({
    kind: 'available',
    count: expect.any(Number),
  });
  const usage = await working.revisionLedgerUsage?.();
  if (usage?.kind !== 'available')
    throw new Error('Expected real ledger usage');
  expect(usage.count).toBeGreaterThan(1);
  expect(usage.count).toBeLessThanOrEqual(256);
  return fillers;
}

test.each([true, false])(
  'with the revision ledger full, proposal acceptance still seeds the Task (precheck=%s)',
  async (checkLedgerBeforeCreate) => {
    const { accept, service, room, revisionEvidence, working } = await fixture({
      checkLedgerBeforeCreate,
    });
    const fillers = await fillRevisionLedger(
      service,
      room,
      revisionEvidence,
      working,
    );
    const response = await accept();
    expect(response.status, await response.clone().text()).toBe(201);
    const created = ((await response.json()) as { data: { id: string } }).data;
    expect(service.listTasks()).toHaveLength(fillers.length + 1);
    expect(
      await room.document({
        taskId: created.id,
        request: new Request('http://station.test'),
      }),
    ).toMatchObject({ text: brief });
  },
  300_000,
);

test('re-accepting an accepted proposal while the revision ledger is full returns the existing Task (#4007, #4055)', async () => {
  const { accept, service, room, revisionEvidence, working } = await fixture();
  const first = await accept();
  expect(first.status, await first.clone().text()).toBe(201);
  const accepted = ((await first.json()) as { data: { id: string } }).data;
  await fillRevisionLedger(service, room, revisionEvidence, working);
  // A lost response or a double-click: the same source again.
  const again = await accept();
  expect(again.status, await again.clone().text()).toBe(201);
  expect(((await again.json()) as { data: { id: string } }).data.id).toBe(
    accepted.id,
  );
  expect(
    await room.document({
      taskId: accepted.id,
      request: new Request('http://station.test'),
    }),
  ).toMatchObject({ text: brief });
}, 300_000);

test('a chat no automation rule started shapes a Task after the hold is asked (#5869)', async () => {
  const forSession = vi.fn(() => undefined);
  const { service, accept, read } = await fixture({
    automationChatHold: {
      forSession,
      forConversation: () => undefined,
      heldFrom: () => false,
      peerStationRequest: () => false,
    },
  });
  const response = await accept();
  expect(response.status, await response.text()).toBe(201);
  expect(forSession).toHaveBeenCalledWith('shaping-session');
  expect(read).toHaveBeenCalled();
  expect(service.listTasks()).toHaveLength(1);
});

test('an approved interview keeps the verified issue and its exact chat turn together', async () => {
  const goal =
    'Show progress.\nSource: https://github.com/acme/widgets/issues/42';
  const { accept, service } = await fixture(
    {},
    {
      status: 'found',
      sessionId: 'shaping-session',
      turnId: 'shaping-turn',
      projectSlug: 'alpha',
      message: {
        id: 'answer',
        role: 'assistant',
        parts: [
          {
            type: 'text',
            text: proposalAnswer.replace(
              'Show progress.',
              JSON.stringify(goal).slice(1, -1),
            ),
          },
        ],
      },
    },
  );
  const changes = {
    description: goal,
    proposalBrief: brief.replace('Show progress.', goal),
    githubIssueImport: true as const,
    workItemRef: 'github:acme/widgets#42',
  };
  expect(
    (await accept({ ...changes, workItemRef: 'github:acme/widgets#77' }))
      .status,
  ).toBe(422);
  expect(service.listTasks()).toHaveLength(0);
  const result = await accept(changes);
  expect(result.status, await result.clone().text()).toBe(201);
  expect((await accept(changes)).status).toBe(201);
  expect(service.listTasks()).toMatchObject([
    {
      workItemRef: changes.workItemRef,
      description: goal,
      sourceProvider: 'github',
      status: 'todo',
    },
  ]);
  expect(service.readSessionRelations('shaping-session').links).toContainEqual(
    expect.objectContaining({
      metadata: expect.objectContaining({
        shapingTurnId: 'shaping-turn',
        proposalBriefSaved: true,
      }),
    }),
  );
});

test('restores a selected issue from the first prompt and accepts a later proposal without a Source line', async () => {
  const { app, accept, service } = await fixture({
    prompt:
      'Help me turn https://github.com/acme/widgets/issues/42 into a Station backlog Task.\nAsk about scope.',
  });
  const response = await app.request('/sessions/shaping-session/relations');
  expect(await response.json()).toMatchObject({
    data: { shapingIssueRef: 'github:acme/widgets#42' },
  });
  const wrong = await accept({
    githubIssueImport: true,
    workItemRef: 'github:acme/widgets#77',
  });
  expect(wrong.status).toBe(422);
  expect(service.listTasks()).toHaveLength(0);
  const created = await accept({
    githubIssueImport: true,
    workItemRef: 'github:acme/widgets#42',
  });
  expect(created.status, await created.clone().text()).toBe(201);
  expect(service.listTasks()).toMatchObject([
    { workItemRef: 'github:acme/widgets#42', description: input.description },
  ]);
});

test('a chat that the caller may read but not change shapes no Task', async () => {
  const { service, accept, read } = await fixture({
    canChangeSession: () => false,
  });
  // The Task would show the chat's words to everybody who sees the Task.
  expect((await accept()).status).toBe(404);
  expect(read).not.toHaveBeenCalled();
  expect(service.listTasks()).toEqual([]);
  expect(service.readSessionRelations('shaping-session').links).toEqual([]);
});
