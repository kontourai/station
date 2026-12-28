import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { humanPrincipal } from '@kontourai/station-contracts/principal';
import { Hono } from 'hono';
import { afterEach, describe, expect, test } from 'vitest';
import { readJson } from '../../../__test-utils__/read-json.js';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { createOrchestrationRequestPrincipalResolver } from '../../../runtime/bootstrap/orchestration-request-principal.js';
import { configureRuntimeHttp } from '../../../runtime/bootstrap/runtime-http.js';
import { EventBus } from '../../../services/orchestration/event-bus.js';
import { EventStore } from '../../../services/orchestration/event-store.js';
import { EnvironmentSecurityService } from '../../../services/ssh/environment-security-service.js';
import {
  getInternalApiToken,
  INTERNAL_API_TOKEN_HEADER,
  INTERNAL_INGRESS_IDENTITY_HEADER,
} from '../../../utils/internal-api-token.js';
import { createLogger } from '../../../utils/logger.js';
import { createLinkedConversationHistoryRoutes } from '../linked-conversation-history.js';

const temp = trackTempDirs();
const origin = 'https://station.test';
const account = 'me@github';
const stores: EventStore[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) store.close();
});

async function fixture(ownerDevice = false) {
  const home = temp('history-link-');
  const store = new EventStore(join(home, 'events.sqlite'));
  stores.push(store);
  const security = new EnvironmentSecurityService({ homeDir: home });
  const { environmentId, credential: operator } = await security.initialize();
  const pairing = security.devicePairing;
  function pair() {
    const offer = pairing.createOffer({
      endpoint: origin,
      scope: ownerDevice
        ? undefined
        : 'orchestration:read orchestration:operate',
    });
    const pending = pairing.requestPairing({
      offerId: offer.offerId,
      proof: offer.challenge,
      deviceName: 'Phone',
      requesterPosition: 'unproven',
      source: 'same-origin',
    });
    pairing.confirmRequest(
      pending.requestId,
      { kind: 'presented-credential' },
      undefined,
      { matchNumber: pending.matchNumber, mayDeny: true },
    );
    return pairing.exchange({
      offerId: offer.offerId,
      proof: offer.challenge,
      requestId: pending.requestId,
    });
  }
  const { device, credential } = pair();
  const owner = humanPrincipal('device', device.id, device.id).id;
  const remote = humanPrincipal('tailscale-serve', account, account).id;
  function seed(threadId: string, userId: string, metadata = {}) {
    const createdAt = '2026-12-01T00:00:00.000Z';
    const base = { threadId, provider: 'acp', createdAt };
    store.upsertSession({ ...base, status: 'ready', updatedAt: createdAt });
    store.appendEvent({
      ...base,
      eventId: `${threadId}-start`,
      method: 'session.started',
      sessionId: threadId,
      metadata: { userId, environmentId, ...metadata },
    });
    const turn = {
      ...base,
      turnId: `${threadId}-turn`,
      invocationId: `${threadId}-invocation`,
    };
    store.appendEvent({
      ...turn,
      eventId: `${threadId}-prompt`,
      method: 'turn.started',
      prompt: `Read ${threadId}`,
    });
    store.appendEvent({
      ...turn,
      eventId: `${threadId}-reply`,
      method: 'turn.completed',
      outputText: `Answer ${threadId}`,
    });
  }
  seed('direct', owner);
  seed('tailscale', remote);
  seed('project', remote, { projectSlug: 'private' });
  seed('task', remote, { taskId: 'private' });
  seed('foreign', remote, { environmentId: 'elsewhere' });
  seed('tenant', remote, { tenantId: 'company' });
  seed('other', 'human:device:other');
  let enabled = true;
  function mount() {
    const app = new Hono();
    configureRuntimeHttp({
      app: app as never,
      eventBus: new EventBus(),
      logger: createLogger({ name: 'history-link-tests' }),
      security: {
        verifyCredential: (value, request) =>
          request
            ? security.authorizeCredential(value, request)
            : security.verifyCredential(value),
        recognizeCredential: (value) => security.verifyCredential(value),
        resolveCredentialAuthority: (value) =>
          security.verifyOperatorCredential(value)
            ? 'operator-credential'
            : security.identifyDevice(value)
              ? 'device-credential'
              : undefined,
        resolveGrantedScope: (value) => security.resolveGrantedScope(value),
        resolveCredentialDeviceId: (value) =>
          security.identifyDevice(value)?.id,
        resolveCredentialOwnerStanding: (value) =>
          security.credentialHasOwnerStanding(value),
        resolveCredentialDeviceKind: (value) =>
          security.identifyDevice(value)?.kind,
        allowedOrigins: [origin],
      },
    });
    app.route(
      '/api/auth',
      createLinkedConversationHistoryRoutes({
        security,
        home,
        store,
        preview: {
          select: (branches) =>
            enabled ? branches.enabled() : branches.disabled(),
        },
        resolveRequestPrincipal: createOrchestrationRequestPrincipalResolver({
          environmentSecurityService: security,
        }),
        stationName: async () => 'Studio',
      }),
    );
    return app;
  }
  let app = mount();
  const request = async (
    options: {
      subject?: string;
      as?: string;
      forged?: boolean;
      body?: unknown;
      query?: string;
    } = {},
  ) => {
    const { subject, as = credential, forged, body, query } = options;
    const headers = new Headers({ authorization: `Bearer ${as}`, origin });
    if (subject) {
      if (!forged)
        headers.set(INTERNAL_API_TOKEN_HEADER, getInternalApiToken());
      headers.set(
        INTERNAL_INGRESS_IDENTITY_HEADER,
        Buffer.from(
          JSON.stringify({ provider: 'tailscale-serve', login: subject }),
        ).toString('base64url'),
      );
    }
    if (body) headers.set('Content-Type', 'application/json');
    return app.request(
      origin +
        '/api/auth/history-link' +
        (query ? `/conversations?${query}` : ''),
      {
        headers,
        method: body ? 'POST' : 'GET',
        body: body ? JSON.stringify(body) : undefined,
      },
      { incoming: { socket: { remoteAddress: '127.0.0.1' } } },
    );
  };
  const link = async () => {
    const review = await readJson(await request({ subject: account }));
    expect(review).toMatchObject({
      state: 'available',
      stationName: 'Studio',
      deviceName: 'Phone',
      decision: { account, environmentId, deviceId: device.id, action: 'link' },
    });
    const result = await readJson(
      await request({ subject: account, body: review.decision }),
    );
    expect(result).toMatchObject({
      state: 'linked',
      decision: { action: 'unlink', revision: expect.any(String) },
    });
    return {
      review,
      saved: result,
      query: `revision=${result.decision.revision}`,
    };
  };
  return {
    request,
    seed,
    link,
    pair,
    operator,
    store,
    device,
    credential,
    pairing,
    home,
    owner,
    remote,
    disable: () => {
      enabled = false;
    },
    restart: () => {
      app = mount();
    },
  };
}

describe('explicit paired phone history links', () => {
  test('proof of both identities is required, and device consent survives remount without joining owners', async () => {
    const f = await fixture();
    expect(await readJson(await f.request())).toEqual({ state: 'direct' });
    expect(
      await readJson(await f.request({ subject: account, forged: true })),
    ).toEqual({ state: 'direct' });
    const { decision } = await readJson(await f.request({ subject: account }));
    expect((await f.request({ body: decision })).status).toBe(409);
    expect(
      (
        await f.request({
          subject: account,
          body: { ...decision, account: 'impostor' },
        })
      ).status,
    ).toBe(409);
    const { query } = await f.link();
    f.restart();
    const direct = await f.request({ query });
    expect(direct.headers.get('cache-control')).toContain('no-store');
    expect(
      (await readJson(direct)).conversations.map(
        (row: { id: string }) => row.id,
      ),
    ).toEqual(['tailscale']);
    // RD-2 (inverted): a phone with no person binding is the operator's and
    // acts as the operator on both routes, which already reads its device
    // history; the linked view adds the account's chats on either route.
    expect(
      (
        await readJson(await f.request({ subject: account, query }))
      ).conversations.map((row: { id: string }) => row.id),
    ).toEqual(['tailscale']);
    expect(
      await readJson(
        await f.request({ query: `${query}&conversation=tailscale` }),
      ),
    ).toEqual({
      messages: [
        { role: 'user', text: 'Read tailscale' },
        { role: 'assistant', text: 'Answer tailscale' },
      ],
      truncated: false,
    });
    for (const id of [
      'project',
      'task',
      'foreign',
      'tenant',
      'other',
      'direct',
    ]) {
      expect(
        (await f.request({ query: `${query}&conversation=${id}` })).status,
        id,
      ).toBe(404);
    }
    expect((await f.request({ subject: 'other@github', query })).status).toBe(
      403,
    );
    expect(
      (await f.request({ subject: account, as: f.pair().credential, query }))
        .status,
    ).toBe(403);
    expect((await f.request({ as: f.operator, query })).status).toBe(403);
    expect(f.store.findSessionOwnerUserId('direct')).toBe(f.owner);
    expect(f.store.findSessionOwnerUserId('tailscale')).toBe(f.remote);
    expect(f.pairing.canSharePersonalConversation(f.owner, f.remote)).toBe(
      false,
    );
  });
  test('excluded rows stay private at a page boundary and a cursor cannot change owners', async () => {
    const f = await fixture();
    for (let index = 0; index < 20; index++)
      f.seed(`zz-project-${index}`, f.remote, { projectSlug: 'private' });
    const { query } = await f.link();
    const first = await readJson(await f.request({ query }));
    expect(first.conversations).toEqual([]);
    expect(first.next).toMatch(/^[a-f0-9-]{36}$/);
    const older = `${query}&cursor=${first.next}`;
    // RD-2 (inverted): the phone is the operator's on both routes, so the
    // cursor names the same owner on either and reads the same page.
    for (const subject of [account, undefined]) {
      const second = await readJson(await f.request({ query: older, subject }));
      expect(second.conversations.map((row: { id: string }) => row.id)).toEqual(
        ['tailscale'],
      );
    }
    // A cursor never changes owners. Replayed by a device bound to the
    // account's person, it is refused: that device is the person, never the
    // operator whose page the cursor names.
    const offer = f.pairing.createOffer({
      endpoint: origin,
      scope: 'orchestration:read orchestration:operate',
    });
    const pending = f.pairing.requestPairing({
      offerId: offer.offerId,
      proof: offer.challenge,
      deviceName: 'Account phone',
      requesterPosition: 'off-box',
      source: 'tailnet',
      requester: { provider: 'tailscale-serve', login: account },
    });
    f.pairing.confirmRequest(
      pending.requestId,
      { kind: 'presented-credential' },
      { principalId: 'human:local:operator', kind: 'verified-ingress' },
      { matchNumber: pending.matchNumber, mayDeny: true },
    );
    const personPhone = f.pairing.exchange({
      offerId: offer.offerId,
      proof: offer.challenge,
      requestId: pending.requestId,
    });
    expect(personPhone.device.principalBinding).toBeDefined();
    for (const subject of [account, undefined]) {
      const replayed = await f.request({
        query: older,
        subject,
        as: personPhone.credential,
      });
      expect(replayed.status).toBe(403);
      expect(JSON.stringify(await readJson(replayed))).not.toContain(
        'tailscale',
      );
    }
    // Replayed under another link (the operator's second phone, linked to
    // the same account with its own revision), it names a different owner
    // position and conflicts.
    const otherPhone = f.pair();
    const review = await readJson(
      await f.request({ subject: account, as: otherPhone.credential }),
    );
    const relinked = await readJson(
      await f.request({
        subject: account,
        as: otherPhone.credential,
        body: review.decision,
      }),
    );
    expect(relinked.state).toBe('linked');
    expect(relinked.decision.revision).not.toBe(
      older.match(/revision=([^&]+)/)?.[1],
    );
    expect(
      (
        await f.request({
          query: `revision=${relinked.decision.revision}&cursor=${first.next}`,
          as: otherPhone.credential,
        })
      ).status,
    ).toBe(409);
  });
  test('disabled preview refuses discovery and approval without writing a grant', async () => {
    const f = await fixture();
    const { decision } = await readJson(await f.request({ subject: account }));
    f.disable();
    for (const body of [undefined, decision]) {
      const denied = await f.request({ subject: account, body });
      expect(denied.status).toBe(404);
      expect(await readJson(denied)).toMatchObject({
        code: 'feature_preview_disabled',
        previewId: 'linked-conversation-history',
      });
    }
    expect(
      existsSync(join(f.home, 'security', 'linked-conversation-history.json')),
    ).toBe(false);
  });
  test('oversized or duplicate approvals cannot replace a live grant', async () => {
    const f = await fixture();
    const { decision } = await readJson(await f.request({ subject: account }));
    expect(
      (
        await f.request({
          subject: account,
          body: { ...decision, padding: 'x'.repeat(4096) },
        })
      ).status,
    ).toBe(413);
    const responses = await Promise.all(
      [0, 1].map(() => f.request({ subject: account, body: decision })),
    );
    expect(responses.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(
      await readJson(await f.request({ subject: 'different@github' })),
    ).toEqual({ state: 'conflict' });
  });
  test('standard owner phones recover verified account history while both routes keep owner standing', async () => {
    const f = await fixture(true);
    const { query } = await f.link();
    for (const subject of [undefined, account]) {
      const page = await readJson(await f.request({ query, subject }));
      expect(page.conversations.map((row: { id: string }) => row.id)).toEqual([
        'tailscale',
      ]);
    }
    expect(f.pairing.credentialHasOwnerStanding(f.credential)).toBe(true);
  });
  test.each([false, true])(
    'unlinking through Tailscale cuts off both queued routes and leaves another device independent (owner %s)',
    async (owner) => {
      const f = await fixture(owner);
      const { query, saved } = await f.link();
      const second = f.pair();
      const secondAccount = 'someone-else@github';
      const otherOwner = humanPrincipal(
        'tailscale-serve',
        secondAccount,
        secondAccount,
      ).id;
      f.seed('their-chat', otherOwner);
      const asOther = { as: second.credential, subject: secondAccount };
      const decision = (await readJson(await f.request(asOther))).decision;
      const otherLink = await readJson(
        await f.request({ ...asOther, body: decision }),
      );
      const theirQuery = `revision=${otherLink.decision.revision}`;
      expect(otherLink.state).toBe('linked');
      expect((await f.request({ query: theirQuery })).status).toBe(403);
      expect((await f.request({ ...asOther, query })).status).toBe(403);
      expect(
        (await f.request({ query: `${query}&conversation=their-chat` })).status,
      ).toBe(404);
      expect(
        (await f.request({ ...asOther, body: saved.decision })).status,
      ).toBe(409);
      expect(
        (await f.request({ subject: secondAccount, body: saved.decision }))
          .status,
      ).toBe(409);
      const direct = await f.request({
        query: `${query}&conversation=tailscale`,
      });
      // RD-2: with or without owner standing the phone is the operator's, so
      // the Tailscale route reads the same account history.
      const tailnet = await f.request({
        query: `${query}&conversation=tailscale`,
        subject: account,
      });
      expect([direct.status, tailnet.status]).toEqual([200, 200]);
      const removed = await readJson(
        await f.request({ subject: account, body: saved.decision }),
      );
      expect(removed.state).toBe('available');
      for (const response of [direct, tailnet])
        await expect(response.text()).rejects.toThrow(
          'before response delivery',
        );
      for (const subject of [undefined, account])
        expect((await f.request({ query, subject })).status).toBe(403);
      const otherPage = await readJson(
        await f.request({ as: second.credential, query: theirQuery }),
      );
      expect(
        otherPage.conversations.map((row: { id: string }) => row.id),
      ).toEqual(['their-chat']);
      const relinked = await f.link();
      expect(relinked.query).not.toBe(query);
      expect((await f.request({ query })).status).toBe(403);
      expect(
        (await f.request({ subject: account, body: saved.decision })).status,
      ).toBe(409);
      expect((await f.request({ query: relinked.query })).status).toBe(200);
    },
  );

  test('unlink cuts off queued text and stale approvals without erasing history', async () => {
    const f = await fixture();
    const { query, review, saved } = await f.link();
    const queued = await f.request({
      query: `${query}&conversation=tailscale`,
    });
    expect(queued.status).toBe(200);
    expect(await readJson(await f.request({ body: saved.decision }))).toEqual({
      state: 'direct',
    });
    await expect(queued.text()).rejects.toThrow('before response delivery');
    expect((await f.request({ query })).status).toBe(403);
    expect(
      (await f.request({ subject: account, body: review.decision })).status,
    ).toBe(409);
    const journal = readFileSync(
      join(f.home, 'security', 'linked-conversation-history.json'),
      'utf8',
    );
    expect(journal).toContain('removedAt');
    expect(journal).not.toContain(f.credential);
    expect(f.store.findSessionOwnerUserId('tailscale')).toBe(f.remote);
  });
  test.each(['disable', 'revoke', 'narrow'] as const)(
    '%s prevents publication even after the list was prepared',
    async (action) => {
      const f = await fixture();
      const { query } = await f.link();
      const queued = await f.request({ query });
      const tailnet = await f.request({ query, subject: account });
      expect(queued.status).toBe(200);
      expect(tailnet.status).toBe(200);
      if (action === 'disable') f.disable();
      if (action === 'revoke')
        f.pairing.revokeDevice(f.device.id, 'operator-credential');
      if (action === 'narrow')
        f.pairing.setDeviceScope(f.device.id, ['orchestration:read'], {
          kind: 'presented-credential',
        });
      await expect(queued.text()).rejects.toThrow('before response delivery');
      await expect(tailnet.text()).rejects.toThrow('before response delivery');
      for (const subject of [undefined, account])
        expect((await f.request({ query, subject })).status).toBe(
          action === 'disable' ? 404 : action === 'revoke' ? 401 : 403,
        );
    },
  );
});
