/**
 * #6397: maintainers, suspension and accepted transfer over the real store.
 *
 * The orchestration is a set of running turns that drops one only when
 * `interruptTurn` names it, so a stop that skips any turn leaves it running.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AgentStewardshipAction } from '@kontourai/station-contracts/agent-stewardship';
import { expect, test } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import {
  AgentStewardshipService,
  type StewardshipActor,
} from '../agent-stewardship-service.js';
import { AgentStewardshipStore } from '../agent-stewardship-store.js';

const temp = trackTempDirs();
const PROJECT = 'project-1';
const person = (name: string) => ({ principalId: name, display: name });

function harness() {
  const home = temp('stewardship-');
  const store = new AgentStewardshipStore(home);
  /** People who may run work in the Project now. */
  const workers = new Set(['ada', 'ben', 'cy']);
  const admins = new Set(['ada']);
  const sessions = new Map<string, string[]>([
    ['t1', ['reviewer']],
    ['t2', ['reviewer']],
    ['t3', ['builder']],
  ]);
  const running = new Set(sessions.keys());
  const offers: string[] = [];
  const service = new AgentStewardshipService({
    store,
    mayMaintain: (projectId, id) => projectId === PROJECT && workers.has(id),
    listActiveTurnThreadIds: () => [...running],
    resolveSessionAgentIds: (id) => sessions.get(id) ?? [],
    interruptTurn: async (id) => {
      running.delete(id);
    },
    offered: ({ to }) => offers.push(to.principalId),
    sleep: async () => {},
  });
  const actor = (name: string): StewardshipActor => ({
    person: person(name),
    administers: admins.has(name),
    eligible: workers.has(name),
    operator: false,
  });
  const candidates = () => [...workers].map(person);
  const act = (
    name: string,
    action: AgentStewardshipAction,
    options: { to?: string; from?: number } = {},
  ) =>
    service.apply(
      {
        slug: 'reviewer',
        projectId: PROJECT,
        action,
        to: options.to,
        expectedRevision:
          options.from ?? store.record('reviewer')?.revision ?? 0,
        candidates,
      },
      async () => actor(name),
    );
  const view = (name: string) =>
    service.view('reviewer', PROJECT, actor(name), candidates);
  return {
    home,
    store,
    service,
    workers,
    admins,
    sessions,
    running,
    offers,
    act,
    view,
  };
}

test('an Agent with no record works as before and can be claimed only by an admin', async () => {
  const h = harness();
  expect(h.service.admitTurn({ threadId: 't1' })).toEqual({ allowed: true });
  expect(existsSync(join(h.home, 'security', 'agent-stewardship.json'))).toBe(
    false,
  );
  expect(h.view('ben').may).toEqual([]);
  await expect(h.act('ben', 'claim')).rejects.toMatchObject({
    code: 'forbidden',
  });
  expect((await h.act('ada', 'claim')).maintainer).toEqual(person('ada'));
});

test('a handover changes nothing until the person named accepts it', async () => {
  const h = harness();
  await h.act('ada', 'claim');
  await h.act('ada', 'offer', { to: 'ben' });
  expect(h.offers).toEqual(['ben']);
  expect(h.view('ada').maintainer).toEqual(person('ada'));
  expect(h.view('cy').may).toEqual([]);
  await expect(h.act('cy', 'accept')).rejects.toMatchObject({
    code: 'forbidden',
  });
  await h.act('ben', 'accept');
  const view = h.view('ben');
  expect(view.maintainer).toEqual(person('ben'));
  expect(view.offer).toBeUndefined();
  expect(view.history.map((event) => event.kind)).toEqual([
    'claim',
    'offer',
    'accept',
  ]);
});

test('a declined offer keeps the maintainer, and an offer to someone without access is refused', async () => {
  const h = harness();
  await h.act('ada', 'claim');
  await h.act('ada', 'offer', { to: 'ben' });
  await h.act('ben', 'decline');
  expect(h.view('ada').maintainer).toEqual(person('ada'));
  await expect(h.act('ada', 'offer', { to: 'zoe' })).rejects.toMatchObject({
    code: 'conflict',
  });
});

test('someone who loses access before accepting cannot become maintainer', async () => {
  const h = harness();
  await h.act('ada', 'claim');
  await h.act('ada', 'offer', { to: 'ben' });
  h.workers.delete('ben');
  expect(h.view('ben').may).toEqual(['decline']);
  await expect(h.act('ben', 'accept')).rejects.toMatchObject({
    code: 'forbidden',
  });
});

test('suspending refuses new turns and stops only this Agent’s work', async () => {
  const h = harness();
  await h.act('ada', 'suspend');
  expect(h.service.admitTurn({ threadId: 't1' })).toMatchObject({
    allowed: false,
  });
  expect(h.service.admitTurn({ threadId: 't3' })).toEqual({ allowed: true });
  expect(await h.service.stop('reviewer')).toEqual({
    interrupted: 2,
    stillRunning: 0,
    failed: 0,
  });
  expect([...h.running]).toEqual(['t3']);
  await h.act('ada', 'resume');
  expect(h.service.admitTurn({ threadId: 't1' })).toEqual({ allowed: true });
});

test('a session that runs a held Agent under another name is refused too', async () => {
  const h = harness();
  h.sessions.set('t4', ['front-desk', 'reviewer']);
  await h.act('ada', 'suspend');
  expect(h.service.admitTurn({ threadId: 't4' })).toMatchObject({
    allowed: false,
  });
});

test('a maintainer who leaves holds the Agent until someone accepts it, even if their access returns', async () => {
  const h = harness();
  await h.act('ada', 'offer', { to: 'ben' });
  await h.act('ben', 'accept');
  h.workers.delete('ben');
  // Refused before the departure is recorded.
  expect(h.service.admitTurn({ threadId: 't1' })).toMatchObject({
    allowed: false,
  });
  await h.service.reconcile(PROJECT);
  expect([...h.running]).toEqual(['t3']);
  h.workers.add('ben');
  expect(h.service.admitTurn({ threadId: 't1' })).toMatchObject({
    allowed: false,
  });
  expect(h.view('ben').may).toEqual([]);
  await h.act('ada', 'offer', { to: 'cy' });
  expect(h.service.admitTurn({ threadId: 't1' })).toMatchObject({
    allowed: false,
  });
  await h.act('cy', 'accept');
  expect(h.service.admitTurn({ threadId: 't1' })).toEqual({ allowed: true });
  expect(h.view('cy').history.map((event) => event.kind)).toEqual([
    'offer',
    'accept',
    'maintainer-left',
    'offer',
    'accept',
  ]);
});

test('accepting a handover does not lift a suspension', async () => {
  const h = harness();
  await h.act('ada', 'suspend');
  await h.act('ada', 'offer', { to: 'ben' });
  await h.act('ben', 'accept');
  expect(h.service.holdReason('reviewer')).toContain('suspended');
  expect(h.view('ben').may).toContain('resume');
});

test('two people acting on the same revision: the second is told it changed', async () => {
  const h = harness();
  await h.act('ada', 'claim');
  const from = h.view('ada').revision;
  const outcomes = await Promise.allSettled([
    h.act('ada', 'suspend', { from }),
    h.act('ada', 'offer', { to: 'ben', from }),
  ]);
  expect(outcomes.map((outcome) => outcome.status).sort()).toEqual([
    'fulfilled',
    'rejected',
  ]);
});

test('holds, maintainers and history survive a restart', async () => {
  const h = harness();
  await h.act('ada', 'claim');
  await h.act('ada', 'suspend');
  const reopened = new AgentStewardshipStore(h.home);
  expect(() => reopened.assertMayWork('reviewer')).toThrow('suspended');
  expect(reopened.record('reviewer')).toEqual(h.store.record('reviewer'));
  await reopened.forget('reviewer');
  expect(() => reopened.assertMayWork('reviewer')).not.toThrow();
});

test('an unreadable record refuses work instead of lifting the hold', async () => {
  const h = harness();
  await h.act('ada', 'suspend');
  const file = join(h.home, 'security', 'agent-stewardship.json');
  writeFileSync(file, '{');
  writeFileSync(`${file}.previous`, '{');
  expect(() => h.service.admitTurn({ threadId: 't1' })).toThrow();
  expect(readFileSync(file, 'utf8')).toBe('{');
});

test('moving the Agent to another Project drops its people and keeps a suspension', async () => {
  const h = harness();
  await h.act('ada', 'claim');
  await h.act('ada', 'suspend');
  const moved = h.service.view(
    'reviewer',
    'project-2',
    { person: person('op'), administers: true, eligible: true, operator: true },
    () => [],
  );
  expect(moved.maintainer).toBeUndefined();
  expect(moved.history).toEqual([]);
  expect(moved.suspended).toBeDefined();
});

test('only the operator is told whether the Agent is working', async () => {
  const h = harness();
  expect(h.view('ada').activity).toBeUndefined();
  const operator = {
    person: person('op'),
    administers: true,
    eligible: true,
    operator: true,
  };
  const read = () =>
    h.service.view('reviewer', PROJECT, operator, () => []).activity;
  expect(read()).toBe('working');
  h.running.clear();
  expect(read()).toBe('idle');
});

test('saved teams are per Project, uniquely named and revision checked', async () => {
  const { store } = harness();
  const members = [{ id: 'reviewer', revision: 'a'.repeat(64) }];
  const allow = async () => {};
  const team = await store.saveTeam(
    PROJECT,
    { name: 'Triage', members, expectedRevision: 0 },
    allow,
  );
  expect(store.teams('project-2')).toEqual([]);
  await expect(
    store.saveTeam(
      PROJECT,
      { name: 'triage', members, expectedRevision: 0 },
      allow,
    ),
  ).rejects.toMatchObject({ code: 'conflict' });
  const renamed = await store.saveTeam(
    PROJECT,
    { id: team.id, name: 'Bug triage', members, expectedRevision: 1 },
    allow,
  );
  await expect(
    store.removeTeam(PROJECT, team.id, 1, allow),
  ).rejects.toMatchObject({ code: 'conflict' });
  expect(store.teams(PROJECT)).toEqual([renamed]);
  await store.removeTeam(PROJECT, team.id, 2, allow);
  expect(store.teams(PROJECT)).toEqual([]);
});
