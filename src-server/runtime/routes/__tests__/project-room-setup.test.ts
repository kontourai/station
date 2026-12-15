import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { humanPrincipal } from '@kontourai/station-contracts/principal';
import { describe, expect, test } from 'vitest';
import { ProjectRoomService } from '../../../services/projects/project-room-service.js';
import { createProjectRoomRuntime } from '../../../services/projects/project-room-store.js';
import { createProjectRoomAccess } from '../project-room-access.js';
import {
  createRoomStandbyRoutes,
  createRoomStandbySetup,
} from '../project-room-setup.js';
import { mirrorSetupPath } from '../project-room-setup-storage.js';
import { roomSetupHosts } from './fixtures/project-room-continuity.js';

function barrier() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

async function fixture() {
  const { a, b, configureAuthenticatedApp, listen, pair, dispose } =
    await roomSetupHosts();
  let now = Date.now(),
    enabled = true,
    generation = 0,
    installs = 0,
    loseAck = false;
  let offline = false,
    calls = 0,
    pausedKind = 'copy',
    pause: (() => Promise<void>) | undefined,
    loseActivation = false;
  const fetcher: typeof fetch = async (url, init) => {
    calls++;
    if (offline) throw new Error('standby asleep');
    const command = init?.body
      ? JSON.parse(String(init.body)).command?.kind
      : undefined;
    if (
      pause &&
      init?.body &&
      (command ?? JSON.parse(String(init.body)).kind) === pausedKind
    )
      await pause();
    const response = await fetch(url, init);
    if (command === 'activate' && response.ok && loseActivation) {
      loseActivation = false;
      throw new Error('activation acknowledgement lost');
    }
    if (init?.body && JSON.parse(String(init.body)).kind === 'install') {
      installs++;
      if (loseAck && response.ok) {
        loseAck = false;
        await response.body?.cancel();
        throw new Error('lost installation acknowledgement');
      }
    }
    return response;
  };
  async function start(host: typeof a) {
    const scope = {
      stationId: host.id,
      localProjectSlug: host.project.slug,
      localProjectId: host.project.id,
      portableProjectId: host.manifests.readRecord(host.project.slug)!.id,
    };
    const app = configureAuthenticatedApp(host.security);
    const runtime = createProjectRoomRuntime(host.home);
    dispose.push(runtime.close);
    const create = () =>
      createRoomStandbySetup({
        ...host,
        rooms: runtime.store,
        now: () => now,
        fetcher,
        generation: () => generation,
        preview: {
          select: (arms) => (enabled ? arms.enabled() : arms.disabled()),
        },
      });
    let manager = create();
    dispose.push(() => manager.close());
    app.get('/.well-known/station/v1', async (c) =>
      c.json(await host.security.getPublicHandshake()),
    );
    app.all('/api/home-authority/project-rooms/*', (c) =>
      createRoomStandbyRoutes(manager).fetch(c.req.raw),
    );
    const origin = await listen(app);
    const url = `${origin}/api/home-authority/project-rooms/setup/${host.project.slug}/${host.project.id}`;
    const mint = (mintKind?: 'local-grant' | 'ui-bootstrap') =>
      host.security.devicePairing.mintDeviceSession({
        endpoint: origin,
        deviceName: mintKind ?? 'Ordinary device',
        ...(mintKind ? { locality: 'home-possession' as const, mintKind } : {}),
      }).credential;
    const request = (action?: unknown, credential = host.record.credential) =>
      fetch(url, {
        method: action ? 'POST' : 'GET',
        headers: {
          Authorization: `Bearer ${credential}`,
          'Content-Type': 'application/json',
        },
        body: action ? JSON.stringify(action) : undefined,
      });
    async function view(action?: unknown) {
      const response = await request(action);
      expect(response.status).toBe(200);
      expect(response.headers.get('Cache-Control')).toContain('no-store');
      const body = await response.text();
      expect(body).not.toMatch(
        /secret|credential|permit|fingerprint|[a-f0-9]{64}/i,
      );
      return JSON.parse(body).data;
    }
    const owner = humanPrincipal('fixture', 'owner', 'Ada');
    const access = createProjectRoomAccess({
      ...host,
      stationId: host.id,
      member: async () => undefined,
      current: () => true,
      allows: () => true,
      authority: () => ({
        current: async () => ({ principal: owner, verifiedEmails: [] }),
        operator: async () => {},
      }),
      mirrorWrite: (scope, current, operation) =>
        manager.write(scope, current, operation),
    });
    const service = new ProjectRoomService(runtime.store, access);
    dispose.push(() => service.close());
    const post = async (text: string) => {
      const request = new Request(
        `http://station.test/api/projects/${host.project.slug}/room`,
      );
      const { data } = await service.discover(request, host.project.slug);
      return service.append(
        request,
        host.project.slug,
        {
          expectedProjectId: host.project.id,
          expectedActorId: owner.id,
          expectedRoomId: data.roomId,
        },
        { intentId: randomUUID(), text },
      );
    };
    const open = () =>
      manager.write(
        scope,
        () => {},
        () => runtime.store.ensureRoom(scope, () => {}),
      );
    return {
      request,
      mint,
      revoke(credential: string) {
        const device = host.security.identifyDevice(credential)!;
        host.security.devicePairing.revokeDevice(
          device.id,
          'operator-credential',
        );
      },
      view,
      origin,
      open,
      post,
      messages: () => runtime.store.history(scope).messages.map((m) => m.text),
      lookup: () => runtime.store.lookupRoom(scope),
      reserve: () =>
        runtime.store.reserveRequest(
          scope,
          { id: 'ada', kind: 'person', displayName: 'Ada' },
          {
            intentId: randomUUID(),
            agentId: 'worker',
            text: 'pending request',
          },
          () => {},
        ),
      restart() {
        manager.close();
        manager = create();
      },
      tick: () => manager.tick(),
      follow: () => manager.follow(scope),
      installed: () => existsSync(mirrorSetupPath(host.home)),
      unsafeParent: () =>
        mkdirSync(dirname(mirrorSetupPath(host.home)), { mode: 0o500 }),
    };
  }
  const source = await start(a),
    target = await start(b);
  const grant = pair(b.security, target.origin, 'Laptop');
  const save = (label = 'Studio') =>
    a.peers.upsert({
      environmentId: b.id,
      apiBase: target.origin,
      credential: grant.credential,
      scope: 'home:transfer',
      label,
    });
  const allow = { kind: 'allow', deviceId: grant.device.id };
  const check = { kind: 'check', peerId: b.id };
  await source.open();
  return {
    source,
    target,
    save,
    allow,
    check,
    grant,
    toggle() {
      enabled = !enabled;
      generation++;
    },
    advance(ms: number) {
      now += ms;
    },
    asleep(value: boolean) {
      offline = value;
    },
    calls: () => calls,
    loseActivation() {
      loseActivation = true;
    },
    hold(kind = 'copy') {
      pausedKind = kind;
      const entered = barrier(),
        release = barrier();
      pause = async () => {
        entered.resolve();
        await release.promise;
      };
      return {
        entered: entered.promise,
        release() {
          pause = undefined;
          release.resolve();
        },
      };
    },
    installs: () => installs,
    loseAck() {
      loseAck = true;
    },
  };
}
async function enrolled() {
  const f = await fixture();
  await f.save();
  await f.target.view(f.allow);
  const review = await f.source.view(f.check);
  await f.source.view({ kind: 'start', ticket: review.ticket });
  await f.source.tick();
  return f;
}

describe.skipIf(process.platform === 'win32')(
  'operator room standby setup',
  () => {
    test('only a current desktop local grant can approve from the app', async () => {
      const f = await fixture();
      expect((await f.target.request(f.allow, f.target.mint())).status).toBe(
        404,
      );
      expect(
        (await f.target.request(f.allow, f.target.mint('ui-bootstrap'))).status,
      ).toBe(404);
      const grant = f.target.mint('local-grant');
      expect((await f.target.request(f.allow, grant)).status).toBe(200);
      expect(await f.target.view()).toMatchObject({ phase: 'allowing' });
    });
    test('revoking the desktop during a destination check blocks installation', async () => {
      const f = await fixture();
      await f.save();
      await f.target.view(f.allow);
      const review = await f.source.view(f.check);
      const desktop = f.source.mint('local-grant');
      const paused = f.hold('check');
      const start = f.source.request(
        { kind: 'start', ticket: review.ticket },
        desktop,
      );
      try {
        await paused.entered;
        f.source.revoke(desktop);
      } finally {
        paused.release();
      }
      expect((await start).status).toBe(409);
      expect(f.installs()).toBe(0);
      expect(f.source.installed()).toBe(false);
      expect(f.target.installed()).toBe(false);
    });
    test('requires a current operator on each side, an empty standby and an explicit paired peer', async () => {
      const f = await fixture();
      expect(await f.source.view()).toEqual({
        phase: 'choose',
        devices: [],
        peers: [],
      });
      expect((await f.source.request(f.check)).status).toBe(409);
      f.toggle();
      expect((await f.target.request()).status).toBe(404);
      f.toggle();
      expect((await f.target.request(f.allow, f.grant.credential)).status).toBe(
        403,
      );
      expect(await f.target.view()).toMatchObject({
        phase: 'choose',
        devices: [{ name: 'Laptop', id: f.allow.deviceId }],
      });
      await f.target.open();
      expect((await f.target.request(f.allow)).status).toBe(409);
      expect(f.target.installed()).toBe(false);
    });
    test('cancelling, replacing and expiring an approval invalidates the source review without enrolling', async () => {
      const f = await fixture();
      await f.save();
      expect((await f.source.request(f.check)).status).toBe(409);
      expect(await f.target.view(f.allow)).toMatchObject({
        phase: 'allowing',
        name: 'Laptop',
      });
      await expect(f.target.open()).rejects.toMatchObject({
        code: 'writer_unavailable',
      });
      const review = await f.source.view(f.check);
      expect(review).toMatchObject({ phase: 'review', name: 'Studio' });
      expect(await f.target.view({ kind: 'cancel' })).toMatchObject({
        phase: 'choose',
      });
      await f.target.view(f.allow);
      expect(
        (await f.source.request({ kind: 'start', ticket: review.ticket }))
          .status,
      ).toBe(409);
      const next = await f.source.view(f.check);
      f.advance(300001);
      expect(
        (await f.source.request({ kind: 'start', ticket: next.ticket })).status,
      ).toBe(409);
      expect(await f.target.view()).toMatchObject({ phase: 'choose' });
      await f.target.view(f.allow);
      f.toggle();
      f.toggle();
      expect(await f.target.view()).toMatchObject({ phase: 'choose' });
      expect(f.source.installed()).toBe(false);
      expect(f.target.installed()).toBe(false);
      await f.target.open();
    });
    test('points to unfinished work without starting a copy', async () => {
      const f = await fixture();
      await f.save();
      f.source.reserve();
      await f.target.view(f.allow);
      const result = await f.source.request(f.check);
      expect(result.status).toBe(409);
      expect(await result.json()).toMatchObject({
        success: false,
        code: 'room_standby_conflict',
      });
      expect(f.source.installed()).toBe(false);
      expect(f.target.installed()).toBe(false);
    });
    test('an unsafe sibling closes setup without preventing ordinary room access', async () => {
      const f = await fixture();
      f.source.unsafeParent();
      f.source.restart();
      expect((await f.source.request()).status).toBe(503);
      expect((await f.source.open()).roomId).toBe(f.source.lookup()?.roomId);
    });
    test('review inherits the remaining approval and cannot change destinations after checking', async () => {
      const f = await fixture();
      await f.save();
      const approval = await f.target.view(f.allow);
      f.advance(270_000);
      const review = await f.source.view(f.check);
      expect(review.expiresAt).toBe(approval.expiresAt);
      await f.save('Renamed');
      expect(
        (await f.source.request({ kind: 'start', ticket: review.ticket }))
          .status,
      ).toBe(409);
      expect(f.source.installed()).toBe(false);
      expect(f.installs()).toBe(0);
    });
    test('checking and starting a copy never block a local message', async () => {
      const f = await fixture();
      await f.save();
      await f.target.view(f.allow);
      async function whileChecking(action: unknown, message: string) {
        const paused = f.hold('check');
        const result = f.source.view(action);
        try {
          await paused.entered;
          await f.source.post(message);
        } finally {
          paused.release();
        }
        return result;
      }
      const review = await whileChecking(f.check, 'during check');
      await whileChecking(
        { kind: 'start', ticket: review.ticket },
        'during setup',
      );
      await f.source.tick();
      const { moveTicket } = await f.source.view();
      await f.source.view({ kind: 'move', ticket: moveTicket });
      expect(f.target.messages()).toEqual(['during check', 'during setup']);
    });
    test('a sleeping or stalled destination never holds the Project lock or a local send', async () => {
      const f = await enrolled();
      f.asleep(true);
      const before = f.calls();
      await f.source.post('first');
      expect(f.calls()).toBe(before);
      expect(await f.source.view()).toMatchObject({
        phase: 'behind',
        version: 1,
      });
      await expect(f.source.tick()).rejects.toBeDefined();
      expect(await f.source.view()).toMatchObject({
        phase: 'interrupted',
        version: 1,
      });
      await f.source.post('offline');
      f.asleep(false);
      const hold = f.hold();
      const copying = f.source.tick();
      try {
        await hold.entered;
        const before = f.calls();
        await f.source.post('during copy');
        expect(f.calls()).toBe(before);
      } finally {
        hold.release();
        await copying;
      }
      await f.source.tick();
      const ready = await f.source.view();
      expect(ready.phase).toBe('ready');
      expect(ready.version).toBeGreaterThan(1);
      f.advance(86400000);
      await f.target.tick();
      expect(f.target.lookup()).toBeNull();
      await f.source.post('latest');
      const { moveTicket } = await f.source.view();
      expect(
        await f.source.view({ kind: 'move', ticket: moveTicket }),
      ).toMatchObject({ phase: 'moved' });
      expect(f.target.messages()).toEqual([
        'first',
        'offline',
        'during copy',
        'latest',
      ]);
      await expect(f.source.post('old home')).rejects.toMatchObject({
        code: 'writer_unavailable',
      });
      await f.target.post('new home');
    });
    test('a new message during final confirmation wins over moving an outdated copy', async () => {
      const f = await enrolled();
      const { moveTicket } = await f.source.view();
      const pause = f.hold();
      const moving = f.source.request({ kind: 'move', ticket: moveTicket });
      try {
        await pause.entered;
        await f.source.post('arrived during confirmation');
      } finally {
        pause.release();
      }
      expect((await moving).status).toBe(409);
      expect(f.target.lookup()).toBeNull();
      await f.source.post('still local');
      expect(f.source.messages()).toEqual([
        'arrived during confirmation',
        'still local',
      ]);
    });
    test('never seals on a stale move request or while the receiver is unreachable', async () => {
      const f = await enrolled();
      const { moveTicket } = await f.source.view();
      f.advance(300001);
      expect(
        (await f.source.request({ kind: 'move', ticket: moveTicket })).status,
      ).toBe(409);
      const next = await f.source.view();
      f.asleep(true);
      expect(
        (await f.source.request({ kind: 'move', ticket: next.moveTicket }))
          .status,
      ).toBe(409);
      await f.source.post('kept here');
      expect(f.source.messages()).toEqual(['kept here']);
      expect(f.target.lookup()).toBeNull();
    });
    test('reconciles a lost activation acknowledgement after restart without replacing new messages', async () => {
      const f = await enrolled();
      const { moveTicket } = await f.source.view();
      f.loseActivation();
      expect(
        (await f.source.request({ kind: 'move', ticket: moveTicket })).status,
      ).toBe(409);
      await f.target.post('kept there');
      await expect(f.source.post('stale')).rejects.toBeDefined();
      f.source.restart();
      f.target.restart();
      await f.source.tick();
      expect(await f.source.view()).toMatchObject({ phase: 'moved' });
      expect(f.target.messages()).toEqual(['kept there']);
    });
    test('uses one key exchange across a lost reply and restart, then transfers sole write access', async () => {
      const f = await fixture();
      await f.save();
      expect(await f.source.view()).toMatchObject({
        peers: [{ id: f.check.peerId, name: 'Studio' }],
      });
      await f.target.view(f.allow);
      const { ticket } = await f.source.view(f.check);
      expect(f.source.installed()).toBe(false);
      expect(await f.source.view({ kind: 'start', ticket })).toMatchObject({
        phase: 'waiting',
        role: 'source',
      });
      f.loseAck();
      await expect(f.source.tick()).rejects.toThrow(
        'lost installation acknowledgement',
      );
      expect(f.target.installed()).toBe(true);
      expect(await f.source.view()).toMatchObject({ phase: 'interrupted' });
      f.source.restart();
      f.target.restart();
      await f.source.tick();
      expect(f.installs()).toBe(1);
      expect(await f.source.view()).toMatchObject({
        phase: 'ready',
        role: 'source',
      });
      expect(await f.target.view()).toMatchObject({
        phase: 'ready',
        role: 'standby',
      });
      await expect(f.target.open()).rejects.toMatchObject({
        code: 'writer_unavailable',
      });
      const initial = f.source.follow();
      expect(initial).toMatchObject({ role: 'source', targetSlug: 'target' });
      f.advance(91_000);
      await f.target.tick();
      expect(f.target.lookup()).toBeNull();
      const { moveTicket } = await f.source.view();
      await f.source.view({ kind: 'move', ticket: moveTicket });
      expect(await f.target.view()).toMatchObject({ phase: 'active' });
      expect(f.target.follow()).toMatchObject({
        role: 'active',
        operationId: initial?.operationId,
      });
      expect((await f.target.open()).roomId).toBe(f.source.lookup()?.roomId);
      await expect(f.source.post('stale')).rejects.toMatchObject({
        code: 'writer_unavailable',
      });
    });
  },
);
