import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import type { ProjectMemberView } from '@kontourai/station-contracts/project-membership';
import type { ProjectSharedTaskPresence } from '@kontourai/station-contracts/project-shared-task';
import type { TaskRecord } from '@kontourai/station-contracts/task-graph';
import { Hono } from 'hono';
import { afterEach, expect, test, vi } from 'vitest';
import { createTaskMemberAdmission } from '../../../runtime/routes/task-member-admission.js';
import { setRuntimeAuthenticatedRequestPrincipal } from '../../../security/runtime-request-security.js';
import { deploymentAccountPrincipal } from '../../../services/identity/deployment-authentication-service.js';
import { ProjectSharedTaskService } from '../../../services/projects/project-shared-task-service.js';
import { ProjectSharedTaskStore } from '../../../services/projects/project-shared-task-store.js';
import { createSharedTaskPresence } from '../../../services/projects/shared-task-presence.js';
import { createProjectSharedTaskRoutes } from '../project-shared-tasks.js';

const scope = {
  stationId: 'station',
  localProjectId: 'p1',
  localProjectSlug: 'demo',
  portableProjectId: 'portable',
};
const task = { id: 't1', createdAt: '2026-01-01T00:00:00.000Z' };
const issuer = 'https://example.test';
const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const dispose of cleanups.splice(0)) dispose();
  vi.useRealTimers();
});

function person(subject: string) {
  const principal = deploymentAccountPrincipal(issuer, subject, subject);
  const member: ProjectMemberView = {
    principal,
    role: 'viewer',
    actions: ['view'],
    status: 'active',
    revision: 1,
    grantedBy: principal,
    updatedAt: task.createdAt,
  };
  return {
    principal,
    member,
    signed: true,
    deviceActive: true,
    read: true,
    write: true,
    session: {
      kind: 'provider-session',
      issuer,
      principalId: principal.id,
      sessionId: randomUUID(),
      authenticatedAt: task.createdAt,
      expiresAt: '2030-01-01T00:00:00.000Z',
    },
    device: {
      deviceId: randomUUID(),
      grantId: randomUUID(),
      environmentId: 'test',
      approvalId: randomUUID(),
      approvedAt: 1,
    },
    paired: { kind: 'account', issuer, subject, displayName: subject },
  };
}

type Person = ReturnType<typeof person>;

function fixture() {
  const db = new DatabaseSync(':memory:');
  const store = new ProjectSharedTaskStore(db);
  const publish = () =>
    store.share({
      scope,
      taskId: task.id,
      taskCreatedAt: task.createdAt,
      sharedBy: 'owner',
    });
  const original = publish();
  const projection = { ...task, projectId: 'p1' } as TaskRecord;
  const controls = { enabled: true, epoch: 1, beforeCommit: () => {} };
  const service = new ProjectSharedTaskService({
    store,
    readTask: () => projection,
    projectCandidates: () => [{ id: 'p1', slug: 'demo' }],
    withTaskReadFence: async (operation) => {
      controls.beforeCommit();
      return operation();
    },
  });
  const alice = person('Alice Private');
  const bob = person('Bob Private');
  const people = [alice, bob];
  const requests = new WeakMap<Request, Person>();
  const access = createTaskMemberAdmission({
    task: () => projection,
    share: (id) => store.admission(id),
    projects: () => [{ id: 'p1', slug: 'demo' }],
    portableId: () => scope.portableProjectId,
    admissions: (id) =>
      people
        .filter((p) => p.principal.id === id)
        .map((p) => ({ scope, member: p.member })),
    principalId: (req) => requests.get(req)?.principal.id,
  });
  const accounts = {
    captureSharedTaskSession(request: Request) {
      const who = requests.get(request)!;
      return who.signed
        ? {
            principalId: who.principal.id,
            reference: who.session,
            current: () => who.signed,
          }
        : undefined;
    },
    async recoverSharedTaskSession(ref: Person['session']) {
      const who = people.find((p) => p.session.sessionId === ref.sessionId)!;
      return { principalId: ref.principalId, current: () => who.signed };
    },
  };
  const pairing = {
    identifyDevice(deviceId: string) {
      const who = people.find((p) => p.device.deviceId === deviceId);
      return who?.deviceActive
        ? { id: deviceId, principalBinding: who.paired }
        : undefined;
    },
    captureSharedTaskDevice: vi.fn(
      (credential: string) =>
        people.find((p) => p.device.deviceId === credential)?.device,
    ),
    sharedTaskDeviceCurrent: (d: Person['device']) =>
      people.some(
        (p) => p.device.grantId === d.grantId && p.deviceActive && p.write,
      ),
  };
  const presence = createSharedTaskPresence({
    enabled: () => controls.enabled,
    generation: () => controls.epoch,
    mayAccess: (request, method) =>
      method === 'GET'
        ? requests.get(request)!.read
        : requests.get(request)!.write,
    owners: { accounts, pairing } as never,
    access,
  });
  const app = new Hono().route(
    '/api/projects',
    createProjectSharedTaskRoutes({
      service,
      presence,
      scope: async () => scope,
      authority: async (request) => ({
        current: async () => ({
          principalId: requests.get(request)!.principal.id,
        }),
        requireProjectRead: async () => {},
        operator: async () => {
          throw new Error('unexpected operator request');
        },
      }),
      room: { watchSharedTask: () => () => {} } as never,
    }),
  );
  cleanups.push(() => {
    presence.stop();
    db.close();
  });
  function request(
    who: Person,
    command?: unknown,
    options: {
      header?: string;
      share?: string;
      stream?: AbortSignal;
    } = {},
  ) {
    const url = new URL(
      '/api/projects/demo/shared-work/t1/' +
        (options.stream ? 'history' : 'presence'),
      issuer,
    );
    url.searchParams.set('share', options.share ?? original.shareId);
    const req = new Request(url, {
      method: command ? 'POST' : 'GET',
      headers: {
        'Content-Type': 'application/json',
        Accept: options.stream ? 'text/event-stream' : 'application/json',
        'X-Station-Presence':
          options.header ??
          encodeURIComponent(
            JSON.stringify({
              project: scope,
              task,
              principalId: who.principal.id,
            }),
          ),
      },
      body: command ? JSON.stringify(command) : undefined,
      signal: options.stream,
    });
    requests.set(req, who);
    setRuntimeAuthenticatedRequestPrincipal(req, {
      kind: 'credential',
      source: 'session',
      authority: 'device-credential',
      deviceKind: 'device',
      deviceId: who.device.deviceId,
      credential: who.device.deviceId,
    });
    return app.request(req);
  }
  async function read(who: Person, command?: unknown) {
    const res = await request(who, command);
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toContain('no-store');
    return ((await res.json()) as { data: ProjectSharedTaskPresence }).data;
  }
  async function show(who: Person) {
    const { generation } = await read(who);
    const visitId = randomUUID();
    const data = await read(who, { command: 'show', generation, visitId });
    expect(data.leaseId).toBeTruthy();
    return { visitId, generation, leaseId: data.leaseId! };
  }
  return {
    alice,
    bob,
    controls,
    original,
    service,
    store,
    publish,
    read,
    request,
    show,
    pairing,
    projection,
    presence,
  };
}

test('a signed viewer joins only by consent, with a publication alias and no private data', async () => {
  const h = fixture();
  const before = await h.read(h.alice);
  expect(before.people).toEqual([]);
  expect((await h.read(h.bob)).people).toEqual([]);
  expect(h.pairing.captureSharedTaskDevice).not.toHaveBeenCalled();
  const visit = await h.show(h.alice);
  expect((await h.read(h.alice)).people).toEqual([]);
  const visible = await h.read(h.bob);
  expect(visible.people).toEqual([
    { key: expect.any(String), label: before.selfLabel },
  ]);
  expect(visible.people[0]?.label).toMatch(/^Participant [0-9]{1,10}$/);
  const raw = JSON.stringify(visible);
  for (const privateValue of [
    'Alice Private',
    h.alice.principal.id,
    h.alice.device.deviceId,
    h.alice.session.sessionId,
    visit.leaseId,
  ])
    expect(raw).not.toContain(privateValue);
  expect((await h.request(h.bob, { ...visit, command: 'hide' })).status).toBe(
    404,
  );
  await h.read(h.alice, { ...visit, command: 'renew' });
  await h.read(h.alice, { ...visit, command: 'hide' });
  expect(
    (await h.request(h.alice, { ...visit, command: 'renew' })).status,
  ).toBe(404);
  expect((await h.read(h.bob)).people).toEqual([]);
});

test('two tabs count once, a third is bounded and the last visit expires', async () => {
  vi.useFakeTimers();
  const h = fixture();
  const first = await h.show(h.alice);
  const next = await h.show(h.alice);
  expect((await h.read(h.bob)).people).toHaveLength(1);
  const extra = {
    command: 'show',
    generation: first.generation,
    visitId: randomUUID(),
  };
  expect((await h.request(h.alice, extra)).status).toBe(429);
  await h.read(h.alice, { ...first, command: 'hide' });
  vi.advanceTimersByTime(20_000);
  await h.read(h.alice, { ...next, command: 'renew' });
  vi.advanceTimersByTime(29_999);
  expect((await h.read(h.bob)).people).toHaveLength(1);
  vi.advanceTimersByTime(1);
  expect((await h.read(h.bob)).people).toEqual([]);
  expect((await h.request(h.alice, { ...next, command: 'renew' })).status).toBe(
    404,
  );
});

test.each([
  'disabled',
  'unbound',
  'principal',
  'device',
  'view',
  'read',
  'scope',
  'incarnation',
  'missing header',
  'prior share',
])('refuses a %s observation', async (reason) => {
  const h = fixture();
  const target = {
    project: { ...scope },
    task: { ...task },
    principalId: h.bob.principal.id,
  };
  if (reason === 'disabled') h.controls.enabled = false;
  if (reason === 'unbound') h.bob.signed = false;
  if (reason === 'principal') target.principalId = h.alice.principal.id;
  if (reason === 'device') h.bob.deviceActive = false;
  if (reason === 'view') h.bob.member.actions = [];
  if (reason === 'read') h.bob.read = false;
  if (reason === 'scope') target.project.portableProjectId = 'another';
  if (reason === 'incarnation') target.task.createdAt = 'other';
  const res = await h.request(h.bob, undefined, {
    header:
      reason === 'missing header'
        ? ''
        : encodeURIComponent(JSON.stringify(target)),
    share: reason === 'prior share' ? randomUUID() : h.original.shareId,
  });
  expect(res.status).toBe(404);
  expect(h.pairing.captureSharedTaskDevice).not.toHaveBeenCalled();
});

test('a read-only Device cannot publish and a body cannot smuggle draft data', async () => {
  const h = fixture();
  const { generation } = await h.read(h.bob);
  const command = { command: 'show', generation, visitId: randomUUID() };
  expect(
    (await h.request(h.bob, { ...command, text: 'unsubmitted' })).status,
  ).toBe(404);
  expect(
    (await h.request(h.bob, { ...command, command: 'typing' })).status,
  ).toBe(404);
  h.bob.write = false;
  expect((await h.read(h.bob)).canPublish).toBe(false);
  expect((await h.request(h.bob, command)).status).toBe(404);
  expect((await h.read(h.alice)).people).toEqual([]);
  expect(h.pairing.captureSharedTaskDevice).not.toHaveBeenCalled();
});

test.each(['membership', 'session', 'Device grant', 'preview'])(
  'evicts a visible person after losing %s and rejects the old renewal',
  async (reason) => {
    const h = fixture();
    const visit = await h.show(h.alice);
    expect((await h.read(h.bob)).people).toHaveLength(1);
    if (reason === 'membership') h.alice.member.revision++;
    if (reason === 'session') h.alice.signed = false;
    if (reason === 'Device grant') h.alice.device.grantId = randomUUID();
    if (reason === 'preview') h.controls.epoch += 2;
    expect((await h.read(h.bob)).people).toEqual([]);
    expect(
      (await h.request(h.alice, { ...visit, command: 'renew' })).status,
    ).toBe(404);
  },
);

test('a new share of the same Task cannot see or renew an old visit', async () => {
  const h = fixture();
  const visit = await h.show(h.alice);
  h.store.unshare(task.id, h.original.shareId);
  const next = h.publish();
  const response = await h.request(h.bob, undefined, { share: next.shareId });
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ data: { people: [] } });
  expect(
    (
      await h.request(
        h.alice,
        { ...visit, command: 'renew' },
        { share: next.shareId },
      )
    ).status,
  ).toBe(404);
  expect((await h.request(h.bob)).status).toBe(404);
});

test('a membership change at the effect fence refuses show and an in-flight roster is withheld after revocation', async () => {
  const h = fixture();
  const { generation } = await h.read(h.alice);
  h.controls.beforeCommit = () => {
    h.alice.member.revision++;
  };
  expect(
    (
      await h.request(h.alice, {
        command: 'show',
        visitId: randomUUID(),
        generation,
      })
    ).status,
  ).toBe(404);
  h.controls.beforeCommit = () => {};
  expect((await h.read(h.bob)).people).toEqual([]);
  await h.show(h.alice);
  const response = await h.request(h.bob);
  expect(response.status).toBe(200);
  h.alice.signed = false;
  await expect(response.json()).rejects.toThrow();
});

test('eligible history observers receive empty presence hints only while admitted', async () => {
  const h = fixture();
  const abort = new AbortController();
  try {
    const response = await h.request(h.bob, undefined, {
      stream: abort.signal,
    });
    const reader = response.body!.getReader();
    const frame = async () =>
      new TextDecoder().decode((await reader.read()).value);
    expect(await frame()).toBe('event: changed\ndata: {}\n\n');
    expect(await frame()).toBe('event: document-changed\ndata: {}\n\n');
    expect(await frame()).toBe('event: presence-available\ndata: {}\n\n');
    await h.show(h.alice);
    expect(await frame()).toBe('event: presence-changed\ndata: {}\n\n');
    h.bob.read = false;
    h.presence.refresh();
    expect(await frame()).toBe('event: presence-unavailable\ndata: {}\n\n');
  } finally {
    abort.abort();
  }
});
