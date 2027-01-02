import { join } from 'node:path';
import type { TaskRecord } from '@kontourai/station-contracts/task-graph';
import { expect, test } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { EventStore } from '../event-store.js';
import { ProjectTaskRoomRuntime } from '../project-task-room-runtime.js';

const makeTempDir = trackTempDirs();
const task: TaskRecord = {
  id: 'task-1',
  projectId: 'project-1',
  title: 'Shared task',
  description: '',
  priority: 'normal',
  status: 'ready',
  createdBy: 'owner',
  createdAt: '2026-10-15T00:00:00.000Z',
  updatedAt: '2026-10-15T00:00:00.000Z',
  agentId: 'scout',
  sessionId: 'private-chat',
};
/** What only the owner may read: the agent, its answers, its chat and runs. */
const PRIVATE =
  /scout|Scout|private-chat|private-turn|orchestration:|ANSWER|Status → |THREAD/;

function open() {
  const store = new EventStore(
    join(makeTempDir('room-member-reader-'), 'events.sqlite'),
  );
  const owner = new Request('http://station');
  const member = new Request('http://station');
  /** Was in the Project, and has left it. */
  const gone = new Request('http://station');
  const state = { answers: 1, finished: false };
  const runtime = new ProjectTaskRoomRuntime({
    taskGraph: { readTaskView: () => task },
    projectForId: (id) => ({ id, slug: 'project' }),
    history: (authority) => store.createProjectTaskRoomHistory(authority),
    working: store.createProjectTaskRoomWorkingState(),
    requestAuthority: {
      resolve: async (request) => ({
        kind: 'granted',
        ...(request === owner ? {} : { member: true as const }),
        operatorId:
          request === owner ? 'owner' : request === member ? 'maya' : 'lena',
        displayName:
          request === owner ? 'OWNER' : request === member ? 'Maya' : 'Lena',
        deviceId: request === owner ? 'computer' : 'phone',
        policyRevision: 'test',
      }),
    },
    readAgentRequests: async () => [
      {
        sessionId: 'private-chat',
        agentId: 'scout',
        ownerOperatorId: 'owner',
        taskCreatedAt: task.createdAt,
        createdAt: task.createdAt,
      },
    ],
    readAgentLifecycle: async () => ({
      provider: 'claude',
      ...(state.finished ? { outcome: 'completed' as const } : {}),
    }),
    readDisplayName: async (id) =>
      ({ maya: 'Maya', lena: 'Lena', owner: 'OWNER' })[id],
    readVisibleName: async (id) => ({ maya: 'Maya', owner: 'Owner' })[id],
    readAgentLabel: async () => 'Scout',
    readAgentAnswers: async () =>
      Array.from({ length: state.answers }, (_, index) => ({
        turnId: `private-turn-${index}`,
        text: `ANSWER ${index}`,
        occurredAt: task.createdAt,
      })),
  });
  return { store, runtime, owner, member, gone, state };
}

test('a member reads what people wrote and nothing of the owner’s agents, in the history and live', async () => {
  const f = open();
  const { runtime, owner, member, gone, state } = f;
  const taskId = task.id;
  const live: Record<'owner' | 'member', unknown[]> = { owner: [], member: [] };
  const subscriptions: Array<() => void> = [];
  try {
    await runtime.discover({ taskId, request: owner });
    for (const [request, proposalId, text, correlationId] of [
      [owner, 'question', 'Can you check the prices?', undefined],
      [owner, 'status', 'Status → In review', 'room-status'],
      [owner, 'thread', 'THREAD reply', 'room-thread:private-chat'],
      [member, 'reply', 'I would like to know too.', undefined],
      [gone, 'bye', 'See you.', undefined],
    ] as const)
      expect(
        (
          await runtime.message({
            taskId,
            request,
            proposalId,
            text,
            ...(correlationId ? { correlationId } : {}),
          })
        ).kind,
      ).toBe('committed');
    // The agent starts and gives its first answer, then goes on working.
    await runtime.reconcileAgentLifecycles([taskId]);

    for (const [who, request] of [
      ['owner', owner],
      ['member', member],
    ] as const) {
      const subscribed = await runtime.subscribe({
        taskId,
        request,
        emit: (event) => live[who].push(event),
      });
      if (subscribed.kind !== 'subscribed') throw new Error('not subscribed');
      live[who].push(subscribed.initial);
      subscriptions.push(subscribed.unsubscribe);
      subscribed.activate();
    }
    // The owner's page announces them when they open the Task.
    for (const command of ['join', 'announce'] as const)
      live.owner.push(await runtime.live({ taskId, request: owner, command }));
    live.member.push(
      await runtime.live({ taskId, request: member, command: 'join' }),
      await runtime.live({ taskId, request: member, command: 'announce' }),
      await runtime.liveActivity({ request: member }),
    );
    // A second answer, and the end of its work, while both are watching.
    state.answers = 2;
    state.finished = true;
    await runtime.reconcileAgentLifecycles([taskId]);
    await runtime.message({
      taskId,
      request: owner,
      proposalId: 'thanks',
      text: 'Thanks!',
    });
    await expect.poll(() => JSON.stringify(live.member)).toContain('Thanks!');

    const read = (request: Request) =>
      runtime.history({ taskId, request, project: true });
    const theirs = await read(member);
    if (theirs.kind !== 'available') throw new Error(theirs.kind);
    const records = theirs.records as unknown as Array<{
      actor: { label: string };
      body: object;
    }>;
    expect(
      records.map(({ actor, body }) => ({ label: actor.label, body })),
    ).toEqual([
      {
        label: 'Owner',
        body: { kind: 'human-message', text: 'Can you check the prices?' },
      },
      {
        label: 'Maya',
        body: { kind: 'human-message', text: 'I would like to know too.' },
      },
      {
        label: expect.stringMatching(/^Participant [0-9a-f]{12}$/),
        body: { kind: 'human-message', text: 'See you.' },
      },
      { label: 'Owner', body: { kind: 'human-message', text: 'Thanks!' } },
    ]);
    expect(JSON.stringify(theirs)).not.toMatch(PRIVATE);
    expect(JSON.stringify(live.member)).not.toMatch(PRIVATE);
    // Nobody is there who didn't ask to be: themselves, not the owner.
    expect(JSON.stringify(live.member)).toContain('"label":"Maya"');
    expect(JSON.stringify([theirs, live.member])).not.toMatch(/OWNER|Lena/);

    // The owner's own view is as before.
    const all = JSON.stringify(await read(owner));
    for (const part of ['ANSWER 0', 'ANSWER 1', 'private-chat', 'THREAD'])
      expect(all).toContain(part);
    expect(all).toContain('Lena');
    expect(JSON.stringify(live.owner)).toMatch(/Scout/);
    expect(JSON.stringify(live.owner)).toContain('"label":"OWNER"');
  } finally {
    for (const unsubscribe of subscriptions) unsubscribe();
    await runtime.close();
    f.store.close();
  }
});
