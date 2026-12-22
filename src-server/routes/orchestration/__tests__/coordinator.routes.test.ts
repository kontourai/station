/**
 * #3628: the person's coordinator designation routes over the real store.
 */
import { join } from 'node:path';
import { COORDINATOR_PICTURE_MAX_ITEMS } from '@kontourai/station-contracts/coordinator';
import { Hono } from 'hono';
import { afterEach, describe, expect, test } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import {
  bindStationControlRequestAuthority,
  stationControlRequestAuthority,
} from '../../../security/station-control-request-authority.js';
import {
  FeaturePreviewRegistry,
  type FeaturePreviewSelector,
} from '../../../services/feature-previews/feature-preview-registry.js';
import { EventStore } from '../../../services/orchestration/event-store.js';
import {
  STATION_CONTROL_ORIGIN_AGENT_TOOL,
  STATION_CONTROL_ORIGIN_HEADER,
} from '../../../tools/station-control-shared.js';
import type { Logger } from '../../../utils/logger.js';
import { createCoordinatorRoutes } from '../coordinator.js';

const makeTempDir = trackTempDirs();
const stores: EventStore[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) store.close();
});
const ENABLED: FeaturePreviewSelector = { select: ({ enabled }) => enabled() };

function app(options: {
  userId?: string;
  writable?: (conversationId: string) => boolean;
  store?: 'none';
  revoke?: (conversationId: string) => void;
  preview?: FeaturePreviewSelector;
}) {
  const store = new EventStore(
    join(makeTempDir('coordinator-routes-'), 'orchestration.sqlite'),
  );
  stores.push(store);
  const userId = options.userId ?? 'human:local:owner';
  const routes = createCoordinatorRoutes({
    store: options.store === 'none' ? undefined : store.coordinatorStore(),
    preview: options.preview ?? ENABLED,
    person: () => ({
      userId,
      mayRead: () => true,
      mayMutate: options.writable ?? (() => true),
    }),
    dispatchActor: () => ({ userId }),
    revokeCoordinatorCredentials: options.revoke,
  });
  const hono = new Hono();
  hono.route('/api/orchestration', routes);
  const call = (method: string, body?: unknown, agent = false) =>
    hono.request('/api/orchestration/coordinator', {
      method,
      headers: {
        'content-type': 'application/json',
        ...(agent
          ? {
              [STATION_CONTROL_ORIGIN_HEADER]:
                STATION_CONTROL_ORIGIN_AGENT_TOOL,
            }
          : {}),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  return { call, store };
}

describe('coordinator routes', () => {
  test('designate, read, refuse a second, replace explicitly, undesignate', async () => {
    const revoked: string[] = [];
    const { call } = app({ revoke: (id) => revoked.push(id) });
    expect(await (await call('GET')).json()).toEqual({
      success: true,
      data: { designation: null },
    });
    const first = await call('PUT', { conversationId: 'chat-a' });
    expect(first.status).toBe(200);
    expect(await first.json()).toMatchObject({
      data: { designation: { conversationId: 'chat-a' } },
    });
    const second = await call('PUT', { conversationId: 'chat-b' });
    expect(second.status).toBe(409);
    expect(await second.json()).toEqual({
      success: false,
      code: 'coordinator_already_designated',
    });
    expect(
      (await call('PUT', { conversationId: 'chat-b', replace: true })).status,
    ).toBe(200);
    expect(await (await call('GET')).json()).toMatchObject({
      data: { designation: { conversationId: 'chat-b' } },
    });
    expect(await (await call('DELETE')).json()).toEqual({
      success: true,
      data: { undesignated: true },
    });
    expect(await (await call('GET')).json()).toMatchObject({
      data: { designation: null },
    });
    expect(revoked).toEqual(['chat-a', 'chat-b', 'chat-a', 'chat-b']);
  });

  test('a conversation the person cannot send to is not found, and a bad body is refused', async () => {
    const { call, store } = app({ writable: (id) => id !== 'someone-else' });
    expect((await call('PUT', { conversationId: 'someone-else' })).status).toBe(
      404,
    );
    expect((await call('PUT', { conversationId: '' })).status).toBe(400);
    expect(
      (await call('PUT', { conversationId: 'chat-a', replace: 'yes' })).status,
    ).toBe(400);
    expect(store.coordinatorStore().designations()).toEqual([]);
  });

  test('an agent cannot designate itself or read the designation', async () => {
    const { call, store } = app({});
    expect((await call('PUT', { conversationId: 'chat-a' }, true)).status).toBe(
      403,
    );
    expect((await call('GET', undefined, true)).status).toBe(403);
    expect((await call('DELETE', undefined, true)).status).toBe(403);
    expect(store.coordinatorStore().designations()).toEqual([]);
  });

  test('a hosted Station (no store) answers unavailable', async () => {
    const { call } = app({ store: 'none' });
    expect((await call('GET')).status).toBe(503);
    expect((await call('PUT', { conversationId: 'chat-a' })).status).toBe(503);
  });
});

describe('coordinator routes: targets that stop being the coordinator', () => {
  function appWith(options: { readable?: (id: string) => boolean }) {
    const store = new EventStore(
      join(makeTempDir('coordinator-routes-retire-'), 'orchestration.sqlite'),
    );
    stores.push(store);
    const retired: string[] = [];
    const hono = new Hono().route(
      '/api/orchestration',
      createCoordinatorRoutes({
        store: store.coordinatorStore(),
        preview: ENABLED,
        person: () => ({
          userId: 'human:local:owner',
          mayRead: options.readable ?? (() => true),
          mayMutate: () => true,
        }),
        dispatchActor: () => ({ userId: 'human:local:owner' }),
        wakes: {
          retire: (_user, conversationId) => {
            retired.push(conversationId);
            return 0;
          },
        },
        delivery: (conversationId) => ({
          wakes: conversationId === 'chat-codex' ? 'blocked' : 'ready',
          toolsPending: true,
        }),
      }),
    );
    const call = (method: string, body?: unknown) =>
      hono.request('/api/orchestration/coordinator', {
        method,
        headers: { 'content-type': 'application/json' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    return { call, retired };
  }

  test('replacing and removing withdraw the old target; reads carry delivery', async () => {
    const { call, retired } = appWith({});
    expect(
      await (await call('PUT', { conversationId: 'chat-codex' })).json(),
    ).toMatchObject({
      data: { delivery: { wakes: 'blocked', toolsPending: true } },
    });
    expect(retired).toEqual([]);
    await call('PUT', { conversationId: 'chat-b', replace: true });
    expect(retired).toEqual(['chat-codex']);
    expect(await (await call('GET')).json()).toMatchObject({
      data: {
        designation: { conversationId: 'chat-b' },
        delivery: { wakes: 'ready' },
      },
    });
    await call('DELETE');
    expect(retired).toEqual(['chat-codex', 'chat-b']);
  });

  test('a designation the person can no longer read is replaced without asking', async () => {
    let gone = false;
    const { call, retired } = appWith({
      readable: (id) => !(gone && id === 'chat-deleted'),
    });
    await call('PUT', { conversationId: 'chat-deleted' });
    gone = true;
    expect(await (await call('GET')).json()).toMatchObject({
      data: { designation: null },
    });
    const next = await call('PUT', { conversationId: 'chat-new' });
    expect(next.status).toBe(200);
    expect(retired).toEqual(['chat-deleted']);
  });
});

describe('coordinator working picture', () => {
  test('a verified coordinator writes its owner picture, and each read rechecks source access', async () => {
    const store = new EventStore(
      join(makeTempDir('coordinator-picture-route-'), 'store.sqlite'),
    );
    stores.push(store);
    const coordinator = store.coordinatorStore();
    coordinator.designate({
      conversationId: 'coordinator',
      actor: { userId: 'owner' },
      replace: false,
      now: 1,
    });
    const denied = new Set<string>();
    let callerConversation = 'coordinator';
    let callerCurrent = true;
    let observedCaller: (() => void) | undefined;
    let sessionPreview = true;
    const routes = createCoordinatorRoutes({
      store: coordinator,
      preview: {
        select: ({ enabled, disabled }) =>
          sessionPreview ? enabled() : disabled(),
      },
      person: () => ({
        userId: 'owner',
        mayRead: (id) => !denied.has(id),
        mayMutate: () => true,
      }),
      dispatchActor: () => ({ userId: 'owner' }),
      isInternalRequest: () => true,
      resolvePictureCaller: (request) => {
        const authority = stationControlRequestAuthority(request);
        observedCaller?.();
        return callerCurrent && authority?.kind === 'caller'
          ? authority.caller
          : null;
      },
      agentMayRead: (_caller, id) => !denied.has(id),
    });
    const app = new Hono();
    app.use('*', async (c, next) => {
      if (c.req.path.includes('/station-control/'))
        bindStationControlRequestAuthority(c.req.raw, {
          kind: 'caller',
          boundOperator: true,
          caller: {
            sessionId: 'coordinator',
            conversationId: callerConversation,
            assurance: 'bound',
            principal: {
              id: 'owner',
              source: 'session-owner',
              elevationEligible: true,
            },
          },
        });
      await next();
    });
    app.route('/api/orchestration', routes);
    const send = (path: string, method = 'GET', body?: unknown) =>
      app.request(`/api/orchestration/${path}`, {
        method,
        headers: { 'content-type': 'application/json' },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
    expect(
      (
        await send('station-control/coordinator-picture', 'POST', {
          conversationId: 'work-a',
          status: 'waiting',
          summary: 'Needs review',
        })
      ).status,
    ).toBe(200);
    expect(await (await send('coordinator/picture')).json()).toMatchObject({
      data: { items: [{ conversationId: 'work-a', summary: 'Needs review' }] },
    });
    callerConversation = 'other-chat';
    expect((await send('station-control/coordinator-picture')).status).toBe(
      404,
    );
    callerConversation = 'coordinator';
    // Coordinator chat off: no note is read or written, and the refusal
    // names Coordinator chat. There is no separate notes switch.
    sessionPreview = false;
    for (const response of [
      await send('coordinator/picture'),
      await send('station-control/coordinator-picture'),
      await send('station-control/coordinator-picture', 'POST', {
        conversationId: 'work-b',
        status: 'waiting',
        summary: 'No write while the coordinator is off',
      }),
    ])
      expect(await response.json()).toMatchObject({
        code: 'feature_preview_disabled',
        previewId: 'coordinator-session',
      });
    expect(coordinator.pictureItems('owner')).toHaveLength(1);
    sessionPreview = true;
    let finishBody!: (text: string) => void;
    let started!: () => void;
    const admitted = new Promise<void>((resolve) => {
      started = resolve;
    });
    observedCaller = started;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        finishBody = (text) => {
          controller.enqueue(new TextEncoder().encode(text));
          controller.close();
        };
      },
    });
    const request = new Request(
      'http://station.test/api/orchestration/station-control/coordinator-picture',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body,
        duplex: 'half',
      } as RequestInit & { duplex: 'half' },
    );
    const inFlight = app.fetch(request);
    await admitted;
    callerCurrent = false;
    finishBody(
      JSON.stringify({
        conversationId: 'work-b',
        status: 'waiting',
        summary: 'Must not be written',
      }),
    );
    expect((await inFlight).status).toBe(404);
    expect(
      coordinator
        .pictureItems('owner')
        .some((item) => item.conversationId === 'work-b'),
    ).toBe(false);
    callerCurrent = true;
    observedCaller = undefined;
    coordinator.setPictureItem({
      userId: 'owner',
      conversationId: 'expired',
      status: 'finished',
      summary: 'Old finished work',
      now: 1,
    });
    expect(await (await send('coordinator/picture')).json()).not.toMatchObject({
      data: {
        items: expect.arrayContaining([
          expect.objectContaining({ summary: 'Old finished work' }),
        ]),
      },
    });
    denied.add('work-a');
    expect(await (await send('coordinator/picture')).json()).toMatchObject({
      data: { items: [] },
    });
    expect(
      await (await send('station-control/coordinator-picture')).json(),
    ).toMatchObject({ data: { items: [] } });
    expect(
      (
        await send('station-control/coordinator-picture', 'POST', {
          conversationId: 'work-a',
          status: 'finished',
          summary: 'Done',
        })
      ).status,
    ).toBe(404);
    denied.delete('work-a');
    expect(await (await send('coordinator/picture')).json()).toMatchObject({
      data: { items: [{ summary: 'Needs review' }] },
    });
  });

  test('a removed or replaced coordinator loses the picture at once, the person keeps it, and unreadable notes cannot fill it for good', async () => {
    const store = new EventStore(
      join(makeTempDir('coordinator-picture-revoke-'), 'store.sqlite'),
    );
    stores.push(store);
    const coordinator = store.coordinatorStore();
    const designate = (conversationId: string) =>
      coordinator.designate({
        conversationId,
        actor: { userId: 'owner' },
        replace: true,
        now: 1,
      });
    designate('coordinator');
    const denied = new Set<string>();
    // Sources only the coordinator's narrower scope cannot read.
    const agentDenied = new Set<string>();
    let callerConversation = 'coordinator';
    const routes = createCoordinatorRoutes({
      store: coordinator,
      preview: ENABLED,
      person: () => ({
        userId: 'owner',
        mayRead: (id) => !denied.has(id),
        mayMutate: () => true,
      }),
      dispatchActor: () => ({ userId: 'owner' }),
      isInternalRequest: () => true,
      resolvePictureCaller: (request) => {
        const authority = stationControlRequestAuthority(request);
        return authority?.kind === 'caller' ? authority.caller : null;
      },
      agentMayRead: (_caller, id) => !denied.has(id) && !agentDenied.has(id),
      now: () => 1_000,
    });
    const hono = new Hono();
    hono.use('*', async (c, next) => {
      if (c.req.path.includes('/station-control/'))
        bindStationControlRequestAuthority(c.req.raw, {
          kind: 'caller',
          boundOperator: true,
          caller: {
            sessionId: callerConversation,
            conversationId: callerConversation,
            assurance: 'bound',
            principal: {
              id: 'owner',
              source: 'session-owner',
              elevationEligible: true,
            },
          },
        });
      await next();
    });
    hono.route('/api/orchestration', routes);
    const send = (path: string, method = 'GET', body?: unknown) =>
      hono.request(`/api/orchestration/${path}`, {
        method,
        headers: { 'content-type': 'application/json' },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
    const write = (conversationId: string, summary = 'In progress') =>
      send('station-control/coordinator-picture', 'POST', {
        conversationId,
        status: 'in-flight',
        summary,
      });
    expect((await write('work-a', 'First note')).status).toBe(200);

    // Removed: the former coordinator can neither read nor write.
    expect(coordinator.undesignate('owner')).toBe(true);
    expect((await send('station-control/coordinator-picture')).status).toBe(
      404,
    );
    expect((await write('work-b')).status).toBe(404);
    expect(coordinator.pictureItems('owner')).toHaveLength(1);
    // Replaced: only the new coordinator is admitted, and it finds the
    // person's picture where the old one left it.
    designate('replacement');
    expect((await send('station-control/coordinator-picture')).status).toBe(
      404,
    );
    callerConversation = 'replacement';
    expect(
      await (await send('station-control/coordinator-picture')).json(),
    ).toMatchObject({ data: { items: [{ summary: 'First note' }] } });
    expect(await (await send('coordinator/picture')).json()).toMatchObject({
      data: { items: [{ summary: 'First note' }] },
    });

    // Fill the picture, then lose access to two of its sources.
    for (let i = 1; i < COORDINATOR_PICTURE_MAX_ITEMS; i++)
      coordinator.setPictureItem({
        userId: 'owner',
        conversationId: `work-${i}`,
        status: 'in-flight',
        summary: 'In progress',
        now: 500 + i,
      });
    expect(coordinator.pictureItems('owner')).toHaveLength(
      COORDINATOR_PICTURE_MAX_ITEMS,
    );
    denied.add('work-a');
    denied.add('work-2');
    // Neither reader sees them, and the coordinator cannot remove them.
    for (const response of [
      await send('coordinator/picture'),
      await send('station-control/coordinator-picture'),
    ]) {
      const { data } = (await response.json()) as {
        data: { items: Array<{ conversationId: string }> };
      };
      expect(data.items).toHaveLength(COORDINATOR_PICTURE_MAX_ITEMS - 2);
    }
    expect(
      (
        await send('station-control/coordinator-picture', 'POST', {
          conversationId: 'work-a',
          status: 'remove',
        })
      ).status,
    ).toBe(404);
    // A new note still lands, in place of the oldest unreadable one
    // (work-2 at 502; work-a was written at 1,000).
    expect((await write('work-new')).status).toBe(200);
    const stored = new Set(
      coordinator.pictureItems('owner').map((item) => item.conversationId),
    );
    expect(stored.has('work-2')).toBe(false);
    expect(stored.has('work-a')).toBe(true);
    expect(stored.has('work-new')).toBe(true);
    expect(stored.size).toBe(COORDINATOR_PICTURE_MAX_ITEMS);

    // A note the person still sees on Home is never dropped, even when the
    // coordinator's scope cannot read it: the full picture refuses instead.
    denied.delete('work-a');
    agentDenied.add('work-a');
    expect((await write('work-newer')).status).toBe(400);
    const kept = new Set(
      coordinator.pictureItems('owner').map((item) => item.conversationId),
    );
    expect(kept.has('work-a')).toBe(true);
    expect(kept.has('work-newer')).toBe(false);
    const home = (await (await send('coordinator/picture')).json()) as {
      data: { items: Array<{ conversationId: string }> };
    };
    expect(home.data.items.map((item) => item.conversationId)).toContain(
      'work-a',
    );
  });

  test('removing the coordinator keeps the person’s notes hidden until the next designation brings them back', async () => {
    const store = new EventStore(
      join(makeTempDir('coordinator-picture-redesignate-'), 'store.sqlite'),
    );
    stores.push(store);
    const coordinator = store.coordinatorStore();
    const revoked: string[] = [];
    const routes = createCoordinatorRoutes({
      store: coordinator,
      preview: ENABLED,
      person: () => ({
        userId: 'owner',
        mayRead: () => true,
        mayMutate: () => true,
      }),
      dispatchActor: () => ({ userId: 'owner' }),
      revokeCoordinatorCredentials: (id) => void revoked.push(id),
      isInternalRequest: () => true,
      resolvePictureCaller: (request) => {
        const authority = stationControlRequestAuthority(request);
        return authority?.kind === 'caller' ? authority.caller : null;
      },
      agentMayRead: () => true,
      now: () => 1_000,
    });
    const hono = new Hono();
    hono.use('*', async (c, next) => {
      if (c.req.path.includes('/station-control/'))
        bindStationControlRequestAuthority(c.req.raw, {
          kind: 'caller',
          boundOperator: true,
          caller: {
            sessionId: 'coordinator',
            conversationId: 'coordinator',
            assurance: 'bound',
            principal: {
              id: 'owner',
              source: 'session-owner',
              elevationEligible: true,
            },
          },
        });
      await next();
    });
    hono.route('/api/orchestration', routes);
    const send = (path: string, method = 'GET', body?: unknown) =>
      hono.request(`/api/orchestration/${path}`, {
        method,
        headers: { 'content-type': 'application/json' },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
    const homeNotes = async () =>
      (
        (await (await send('coordinator/picture')).json()) as {
          data: { items: Array<{ summary: string }> };
        }
      ).data.items.map((item) => item.summary);

    expect(
      (await send('coordinator', 'PUT', { conversationId: 'coordinator' }))
        .status,
    ).toBe(200);
    expect(
      (
        await send('station-control/coordinator-picture', 'POST', {
          conversationId: 'work-a',
          status: 'waiting',
          summary: 'Needs review',
        })
      ).status,
    ).toBe(200);
    expect(await homeNotes()).toEqual(['Needs review']);

    // Removed through the person's own route: nothing is shown, the
    // former coordinator is shut out, and the note stays stored.
    expect(await (await send('coordinator', 'DELETE')).json()).toEqual({
      success: true,
      data: { undesignated: true },
    });
    expect(revoked).toContain('coordinator');
    expect(await homeNotes()).toEqual([]);
    expect((await send('station-control/coordinator-picture')).status).toBe(
      404,
    );
    expect(coordinator.pictureItems('owner')).toHaveLength(1);

    // Designated again: the same note is back for the person and the
    // coordinator.
    expect(
      (await send('coordinator', 'PUT', { conversationId: 'coordinator' }))
        .status,
    ).toBe(200);
    expect(await homeNotes()).toEqual(['Needs review']);
    expect(
      await (await send('station-control/coordinator-picture')).json(),
    ).toMatchObject({ data: { items: [{ summary: 'Needs review' }] } });
  });
});

describe('coordinator-session preview', () => {
  const logger = {
    debug() {},
    info() {},
    warn() {},
    error() {},
  } as unknown as Logger;

  test('off by default, GET and PUT refuse and keep the stored designation; on again restores it', async () => {
    const registry = new FeaturePreviewRegistry(
      makeTempDir('coordinator-preview-home-'),
      logger,
    );
    const preview = registry.bind({
      id: 'coordinator-session',
      label: 'Coordinator chat',
      description: 'test',
    });
    const { call, store } = app({ preview });
    store.coordinatorStore().designate({
      conversationId: 'chat-a',
      actor: { userId: 'human:local:owner' },
      replace: false,
      now: 1,
    });
    const refusal = {
      success: false,
      code: 'feature_preview_disabled',
      previewId: 'coordinator-session',
      settingsPath:
        '/settings?view=feature-previews&highlight=feature-previews',
    };
    for (const response of [
      await call('GET'),
      await call('PUT', { conversationId: 'chat-b', replace: true }),
    ]) {
      expect(response.status).toBe(404);
      expect(await response.json()).toMatchObject(refusal);
    }
    // An agent's request is still refused as an agent's, preview or not.
    expect((await call('GET', undefined, true)).status).toBe(403);
    expect(
      store
        .coordinatorStore()
        .designations()
        .map((record) => record.conversationId),
    ).toEqual(['chat-a']);

    await registry.setEnabled('coordinator-session', true);
    expect(await (await call('GET')).json()).toMatchObject({
      data: { designation: { conversationId: 'chat-a' } },
    });
    await registry.setEnabled('coordinator-session', false);
    expect((await call('GET')).status).toBe(404);
  });

  test('while off, a person can still remove their own designation, and an agent cannot', async () => {
    const revoked: string[] = [];
    const { call, store } = app({
      preview: { select: ({ disabled }) => disabled() },
      revoke: (id) => revoked.push(id),
    });
    store.coordinatorStore().designate({
      conversationId: 'chat-a',
      actor: { userId: 'human:local:owner' },
      replace: false,
      now: 1,
    });
    expect((await call('DELETE', undefined, true)).status).toBe(403);
    expect(store.coordinatorStore().designations()).toHaveLength(1);
    expect(await (await call('DELETE')).json()).toEqual({
      success: true,
      data: { undesignated: true },
    });
    expect(store.coordinatorStore().designations()).toEqual([]);
    expect(revoked).toEqual(['chat-a']);
  });

  test('a designation whose body arrives after the preview was turned off is refused', async () => {
    const registry = new FeaturePreviewRegistry(
      makeTempDir('coordinator-preview-race-'),
      logger,
    );
    const preview = registry.bind({
      id: 'coordinator-session',
      label: 'Coordinator chat',
      description: 'test',
    });
    await registry.setEnabled('coordinator-session', true);
    const store = new EventStore(
      join(makeTempDir('coordinator-routes-race-'), 'orchestration.sqlite'),
    );
    stores.push(store);
    const hono = new Hono().route(
      '/api/orchestration',
      createCoordinatorRoutes({
        store: store.coordinatorStore(),
        preview,
        person: () => ({
          userId: 'owner',
          mayRead: () => true,
          mayMutate: () => true,
        }),
        dispatchActor: () => ({ userId: 'owner' }),
      }),
    );
    let finish!: () => void;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        finish = () => {
          controller.enqueue(
            new TextEncoder().encode(
              JSON.stringify({ conversationId: 'chat-a' }),
            ),
          );
          controller.close();
        };
      },
    });
    const inFlight = hono.fetch(
      new Request('http://station.test/api/orchestration/coordinator', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body,
        duplex: 'half',
      } as RequestInit & { duplex: 'half' }),
    );
    await registry.setEnabled('coordinator-session', false);
    finish();
    const response = await inFlight;
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({
      code: 'feature_preview_disabled',
    });
    expect(store.coordinatorStore().designations()).toEqual([]);
  });
});
