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
  let contentChanged: ((change: 'document') => void) | undefined;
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
      room: {
        watchSharedTask: (
          _taskId: string,
          notify: (change: 'document') => void,
        ) => {
          contentChanged = notify;
          return () => {
            contentChanged = undefined;
          };
        },
      } as never,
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
      legacy?: boolean;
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
        ...(options.legacy ? {} : { 'X-Station-Typing': '1' }),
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
    people,
    controls,
    changeDocument: () => contentChanged?.('document'),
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

test('another guest leaving before delivery still lets the publisher hide, without revealing the departed guest', async () => {
  const h = fixture();
  const bob = await h.show(h.bob);
  const { generation, people } = await h.read(h.alice);
  expect(people).toHaveLength(1);
  const visitId = randomUUID();
  const pending = await h.request(h.alice, {
    command: 'show',
    generation,
    visitId,
  });
  expect(pending.status).toBe(200);
  const after = await h.read(h.bob, { ...bob, command: 'hide' });
  expect(after.people).toHaveLength(1);
  const { data } = (await pending.json()) as {
    data: ProjectSharedTaskPresence;
  };
  expect(data.people).toEqual([]);
  expect(data.leaseId).toBeTruthy();
  await h.read(h.alice, {
    command: 'hide',
    generation,
    visitId,
    leaseId: data.leaseId,
  });
  expect((await h.read(h.bob)).people).toEqual([]);
});

test('a publisher losing participation before delivery gets no lease and disappears for others', async () => {
  const h = fixture();
  const { generation } = await h.read(h.alice);
  const pending = await h.request(h.alice, {
    command: 'show',
    generation,
    visitId: randomUUID(),
  });
  expect(pending.status).toBe(200);
  expect((await h.read(h.bob)).people).toHaveLength(1);
  h.alice.write = false;
  await expect(pending.json()).rejects.toThrow('Project authorization ended');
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

test('disabled GET and POST return the preview refusal before publication or Device access', async () => {
  const h = fixture();
  const admit = vi.spyOn(h.service, 'admitRead');
  h.controls.enabled = false;
  for (const body of [undefined, { command: 'show' }]) {
    const res = await h.request(h.alice, body);
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({
      success: false,
      error: expect.any(String),
      code: 'feature_preview_disabled',
      previewId: 'shared-task-presence',
      settingsPath:
        '/settings?view=feature-previews&highlight=feature-previews',
    });
  }
  expect(admit).not.toHaveBeenCalled();
  expect(h.pairing.captureSharedTaskDevice).not.toHaveBeenCalled();
});

test('a hint queued before revocation is withheld at release without interrupting the Brief', async () => {
  const h = fixture();
  const abort = new AbortController();
  try {
    const res = await h.request(h.bob, undefined, { stream: abort.signal });
    const reader = res.body!.getReader();
    const frame = async () =>
      new TextDecoder().decode((await reader.read()).value);
    expect(await frame()).toContain('event: changed');
    expect(await frame()).toContain('event: document-changed');
    expect(await frame()).toContain('event: presence-available');
    await h.show(h.alice);
    const revalidate = h.service.revalidate.bind(h.service);
    vi.spyOn(h.service, 'revalidate').mockImplementationOnce(
      async (...args) => {
        await revalidate(...args);
        h.bob.read = false;
      },
    );
    expect(await frame()).toBe('event: presence-unavailable\ndata: {}\n\n');
    h.changeDocument();
    expect(await frame()).toBe('event: document-changed\ndata: {}\n\n');
  } finally {
    abort.abort();
  }
});

test.each(['legacy', 'disabled', 'refused'])(
  '%s history watches have no presence frames or sweep',
  async (kind) => {
    vi.useFakeTimers();
    const h = fixture();
    const abort = new AbortController();
    if (kind === 'disabled') h.controls.enabled = false;
    if (kind === 'refused') h.bob.read = false;
    try {
      const res = await h.request(h.bob, undefined, {
        stream: abort.signal,
        header: kind === 'legacy' ? '' : undefined,
      });
      const reader = res.body!.getReader();
      const frame = async () =>
        new TextDecoder().decode((await reader.read()).value);
      expect(await frame()).toContain('event: changed');
      expect(await frame()).toContain('event: document-changed');
      expect(vi.getTimerCount()).toBe(1);
      h.changeDocument();
      expect(await frame()).toBe('event: document-changed\ndata: {}\n\n');
    } finally {
      abort.abort();
    }
  },
);

test('renewal keeps a single lease alive and hide releases its timer immediately', async () => {
  vi.useFakeTimers();
  const h = fixture();
  const baseline = vi.getTimerCount();
  const visit = await h.show(h.alice);
  expect(vi.getTimerCount()).toBe(baseline + 1);
  await h.read(h.alice, { ...visit, command: 'renew' });
  await h.read(h.alice, { ...visit, command: 'hide' });
  expect(vi.getTimerCount()).toBe(baseline);
});

test('colliding provisional aliases require fresh consent and stay distinct while both are visible', async () => {
  const h = fixture();
  const labels = new Map<string, Person>();
  // Every seed maps into 900 candidate labels, so this always reaches a
  // collision without depending on particular server randomness.
  for (let i = 0; i <= 900; i++) {
    const guest = person(`guest-${i}`);
    h.people.push(guest);
    const before = await h.read(guest);
    expect(before.selfLabel).toMatch(/^Participant [1-9][0-9]{2}$/);
    const other = labels.get(before.selfLabel!);
    if (!other) {
      labels.set(before.selfLabel!, guest);
      continue;
    }
    const visit = await h.show(other);
    const stale = await h.request(guest, {
      command: 'show',
      generation: before.generation,
      visitId: randomUUID(),
    });
    expect(stale.status).toBe(404);
    const fresh = await h.read(guest);
    expect(fresh.selfLabel).not.toBe(before.selfLabel);
    await h.show(guest);
    const members = (await h.read(h.bob)).people;
    expect(members.map((item) => item.label)).toEqual([
      before.selfLabel,
      fresh.selfLabel,
    ]);
    await h.read(other, { command: 'hide', ...visit });
    expect((await h.read(guest)).selfLabel).toBe(fresh.selfLabel);
    return;
  }
  throw new Error('No collision in the three-digit alias space');
});

test('typing requires discussion, a current visit and monotonic signals without draft data', async () => {
  const h = fixture();
  const { alice, bob } = h;
  expect((await h.read(alice)).canType).toBeUndefined();
  const visit = await h.show(alice);
  const start = { ...visit, command: 'typing', sequence: 1, typing: true };
  expect((await h.request(alice, start)).status).toBe(404);
  alice.member.actions = ['view', 'discuss'];
  alice.member.role = 'commenter';
  expect((await h.read(alice)).canType).toBe(true);
  for (const invalid of [
    { ...start, typing: 'my draft' },
    { ...start, text: 'draft' },
    { ...start, caret: 2 },
    { ...start, sequence: 0 },
    { ...start, sequence: 1.2 },
    { ...start, leaseId: randomUUID() },
  ])
    expect((await h.request(alice, invalid)).status).toBe(404);
  expect((await h.request(alice, start, { legacy: true })).status).toBe(404);
  expect((await h.request(bob, start)).status).toBe(404);
  const before = (await h.read(bob)).people;
  await h.read(alice, start);
  expect((await h.read(bob)).people).toEqual([{ ...before[0], typing: true }]);
  const legacy = await h.request(bob, undefined, { legacy: true });
  expect(legacy.status).toBe(200);
  expect(await legacy.json()).toMatchObject({
    success: true,
    data: { people: before },
  });
  expect(
    await (await h.request(bob, undefined, { legacy: true })).text(),
  ).not.toContain('"typing"');
  const held = await h.request(bob);
  await h.read(alice, { ...start, sequence: 3, typing: false });
  await expect(held.text()).rejects.toThrow(/authorization ended/);
  expect((await h.request(alice, { ...start, sequence: 2 })).status).toBe(404);
  expect((await h.read(bob)).people).toEqual(before);
});

test('typing expires independently across two visits and never extends a visit', async () => {
  vi.useFakeTimers();
  const h = fixture();
  const { alice, bob } = h;
  alice.member.actions = ['view', 'discuss'];
  const one = await h.show(alice);
  const two = await h.show(alice);
  const start = { command: 'typing', sequence: 1, typing: true };
  await h.read(alice, { ...one, ...start });
  await h.read(alice, { ...two, ...start });
  await h.read(alice, { ...one, command: 'hide' });
  vi.advanceTimersByTime(4900);
  expect((await h.read(bob)).people[0]?.typing).toBe(true);
  await h.read(alice, { ...two, ...start, sequence: 2 });
  vi.advanceTimersByTime(100);
  expect((await h.read(bob)).people[0]?.typing).toBe(true);
  vi.advanceTimersByTime(4900);
  expect((await h.read(bob)).people[0]?.typing).toBeUndefined();
  vi.advanceTimersByTime(20000);
  await h.read(alice, { ...two, ...start, sequence: 3 });
  expect((await h.read(bob)).people[0]?.typing).toBe(true);
  vi.advanceTimersByTime(100);
  expect((await h.read(bob)).people).toEqual([]);
});
