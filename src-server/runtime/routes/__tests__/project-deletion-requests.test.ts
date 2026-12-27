import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import type { delegateTask } from '../../../tools/station-control-delegation.js';
import { projectAuthorityFixture } from './helpers/project-authority-fixture.js';

/**
 * What a person asked an agent in a Task stays with the Task when its Project
 * is deleted. No agent may start for it then. The agent is a stand-in that
 * makes the last check a real start makes.
 */
type Start = Parameters<typeof delegateTask>[0];
const agent = vi.hoisted(() => ({
  /** Runs before the last check. */
  onItsWay: async () => {},
  started: [] as string[],
}));
vi.mock('../../../tools/station-control-delegation.js', async (original) => ({
  ...(await original<
    typeof import('../../../tools/station-control-delegation.js')
  >()),
  delegateTask: async (input: Start) => {
    await agent.onItsWay();
    await input.taskRoomInvocationAdmission!.recheck();
    agent.started.push(input.prompt);
    return { sessionId: input.sessionId };
  },
}));
afterEach(() => {
  agent.onItsWay = async () => {};
  agent.started = [];
});

/** Every request Station keeps, wherever it keeps it. */
function kept(home: string): { prompt: string; state: string }[] {
  const files = readdirSync(home, { recursive: true, encoding: 'utf8' }).filter(
    (name) => /task-room-work.*\.json$/.test(name),
  );
  return files.flatMap(
    (name) => JSON.parse(readFileSync(join(home, name), 'utf8')).records ?? [],
  );
}

async function taskToAskIn() {
  const f = await projectAuthorityFixture();
  const { id, slug } = await f.projects.createProject({
    name: 'Harbour',
    slug: 'harbour',
    workingDirectory: f.checkout,
  });
  const task = await f.graph.createTask({
    projectId: id,
    title: 'Paint boats',
  });
  const ask = (prompt: string) =>
    f.operatorRequest('/api/orchestration/delegations', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        clientTurnId: prompt,
        prompt,
        target: {
          environment: { kind: 'current' },
          agent: 'researcher',
          workspace: { kind: 'project', projectSlug: slug },
        },
        taskRoomRequest: {
          taskId: task.id,
          taskCreatedAt: task.createdAt,
          operationId: prompt,
        },
      }),
    });
  const deleteProject = async () => {
    const deleted = await f.operatorRequest(`/api/projects/${slug}`, {
      method: 'DELETE',
    });
    expect(deleted.status, await deleted.clone().text()).toBe(200);
  };
  return { f, ask, deleteProject };
}

test('a request that is on its way when the Project is deleted starts no agent', async () => {
  const { f, ask, deleteProject } = await taskToAskIn();
  const first = await ask('before');
  expect(first.status, await first.clone().text()).toBe(200);
  expect(agent.started).toEqual(['before']);

  agent.onItsWay = deleteProject;
  expect((await ask('on its way')).status).toBe(403);
  agent.onItsWay = async () => {};
  expect(agent.started).toEqual(['before']);
  // Both stay with the Task.
  expect(kept(f.home)).toMatchObject([
    { prompt: 'before', state: 'dispatched' },
    { prompt: 'on its way', state: 'refused' },
  ]);

  await f.restart();
  for (const prompt of ['before', 'on its way', 'after'])
    expect((await ask(prompt)).status, prompt).toBe(403);
  expect(agent.started).toEqual(['before']);
});

test('nor does one that was cut off by a stop before', async () => {
  const { f, ask, deleteProject } = await taskToAskIn();
  let reached!: () => void;
  const onItsWay = new Promise<void>((resolve) => {
    reached = resolve;
  });
  let goOn!: () => void;
  agent.onItsWay = () => {
    reached();
    return new Promise((resolve) => {
      goOn = resolve;
    });
  };
  const cutOff = ask('cut off');
  await onItsWay;
  // What the stop leaves on the disk.
  expect(kept(f.home)).toMatchObject([
    { prompt: 'cut off', state: 'starting' },
  ]);
  await f.restart();
  agent.onItsWay = async () => {};
  await deleteProject();
  await f.restart();
  expect((await ask('cut off')).status).toBe(403);
  expect(agent.started).toEqual([]);

  goOn();
  await cutOff;
  expect(agent.started).toEqual([]);
});
