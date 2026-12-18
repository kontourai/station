import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { sessionReadAuthorityFromRequest } from '@kontourai/station-contracts/tenancy';
import type { FlowFleetRequest } from '@kontourai/station-contracts/work-item-provider';
import { Hono } from 'hono';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { createWorkItemRoutes } from '../../../routes/orchestration/work-items.js';
import {
  delegateTask,
  inspectRemoteDelegationAttempt,
  observeRemoteDelegatedChild,
} from '../../../tools/station-control-delegation.js';
import { AssignmentClaimService } from '../../evidence/assignment-claim-service.js';
import { EventStore } from '../../orchestration/event-store.js';
import { createRemoteStationForwarder } from '../../remote-stations/remote-station-forwarder.js';
import type { FlowFleetPorts } from '../flow-fleet-dispatch.js';

const makeTempDir = trackTempDirs();
const stores = new Set<EventStore>();
afterEach(() => {
  for (const store of stores) store.close();
  stores.clear();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});
const endpoint = '/api/projects/alpha/work-items';
const ref = 'github:acme/repo#12';
const peer = 'station-b';
const target = 'https://b.example.test';
const taskId = 'task:55555555-5555-4555-8555-555555555555';

function fixture() {
  const current = 'http://flow-claims.test';
  vi.stubEnv('STATION_API_BASE', current);
  vi.stubEnv('STATION_INTERNAL_API_TOKEN', 'internal-test-token');
  const workspace = makeTempDir('flow-dispatch-');
  const file = join(workspace, 'events.sqlite');
  const open = () => {
    const store = new EventStore(file);
    stores.add(store);
    return store;
  };
  let store = open();
  const identity = {
    kind: 'flow-agents-github' as const,
    label: 'GitHub',
    id: 'github:acme/repo',
  };
  const provider = {
    listWorkItems: vi.fn(async () => ({
      providers: [
        {
          identity,
          available: true,
          capabilities: {
            readOnly: true,
            supportsDispatch: false,
            supportsStatusWrite: false,
          },
          items: [
            {
              id: ref,
              workItemRef: ref,
              status: 'ready' as const,
              title: 'private issue title',
              provider: identity,
            },
          ],
        },
      ],
    })),
  };
  const settings = {
    enabled: true,
    owner: true,
    workspace,
    localProjectId: 'local-alpha',
    rejectionCode: '',
    rejectionExtra: {} as Record<string, unknown>,
    online: true,
    joined: false,
    loseReply: false,
    receipt: true,
    refused: false,
    credential: 'fake',
    terminal: 'unrelated',
  };
  const claims = new AssignmentClaimService();
  expect(claims.isPackageAvailable).toBe(true);
  const remote = createRemoteStationForwarder({
    ssh: {
      list: () => [],
      connect: async () => {
        throw new Error('unexpected SSH');
      },
    },
    peers: {
      get: (environmentId) =>
        environmentId === peer
          ? {
              environmentId,
              apiBase: target,
              credential: settings.credential,
              createdAt: 0,
              updatedAt: 1,
              scope: 'orchestration:read orchestration:operate',
              label: 'Station B',
            }
          : null,
    },
  });
  const posts: Record<string, unknown>[] = [];
  const fetcher = vi.fn(
    async (url: string | URL | Request, init?: RequestInit) => {
      const path = String(url);
      if (path === `${current}/.well-known/station/v1`)
        return Response.json({ environmentId: 'station-a' });
      if (path === `${target}/.well-known/station/v1`)
        return Response.json({
          environmentId: peer,
          capabilities: {
            portableExecutionOffers: true,
            delegationAttemptClaims: true,
            delegationAttemptSettlement: true,
          },
        });
      if (path === `${target}/api/orchestration/delegations`) {
        posts.push(JSON.parse(String(init?.body)));
        if (settings.loseReply) throw new Error('lost after sending');
        if (settings.rejectionCode)
          return Response.json(
            {
              success: false,
              code: settings.rejectionCode,
              ...settings.rejectionExtra,
            },
            { status: 409 },
          );
        return Response.json({
          success: true,
          data: {
            taskId,
            turnId: 'turn-b',
            status: 'dispatched',
            target: { kind: 'agent', id: 'reviewer' },
          },
        });
      }
      if (
        path ===
        `${target}/api/orchestration/delegations/attempts/${posts[0]?.attemptId}`
      )
        return Response.json({
          success: true,
          data: settings.refused
            ? { attemptId: posts[0]!.attemptId, state: 'refused' }
            : settings.receipt
              ? {
                  attemptId: posts[0]!.attemptId,
                  state: 'accepted',
                  taskId,
                  turnId: 'turn-b',
                }
              : { state: 'unknown' },
        });
      if (
        path.startsWith(
          `${target}/api/orchestration/delegations/${encodeURIComponent(taskId)}?`,
        ) &&
        new URL(path).searchParams.get('settlementAttemptId') ===
          posts[0]?.attemptId
      )
        return Response.json({
          success: true,
          data: {
            taskId,
            conversationId: taskId,
            turnId: 'turn-b',
            status: 'completed',
            resultSettlement: {
              eventId: 'done',
              turnId: settings.terminal,
              output: 'private peer output',
              outcome: 'completed',
            },
          },
        });
      throw new Error(`Unexpected request ${path}`);
    },
  );
  vi.stubGlobal('fetch', fetcher);
  const authority = () =>
    sessionReadAuthorityFromRequest('owner', undefined, undefined);

  const ports: FlowFleetPorts = {
    claims,
    lockRoot: workspace,
    store: () => store.flowAssignmentStore(),
    enabled: () => settings.enabled,
    owner: () => settings.owner,
    projectId: () => settings.localProjectId,
    workspace: async () => settings.workspace,
    authority,
    unjoined: () => !settings.joined,
    matches: (input, directory) =>
      directory === settings.workspace &&
      input.portableProjectId === 'portable-alpha' &&
      input.resourceId === 'repo',
    compare: async (input, current) => {
      const valid =
        input.destinations[0]?.environmentId === peer &&
        input.destinations[0]?.updatedAt === 1;
      return {
        current,
        result: {
          checkedAt: Date.now(),
          candidates: [
            {
              environmentId: peer,
              outcome: !valid
                ? 'connection-changed'
                : settings.online
                  ? 'available'
                  : 'offline',
            },
          ],
          recommendedId: valid && settings.online ? peer : null,
        },
      };
    },
    delegate: (input) => delegateTask(input, undefined, remote),
    inspect: (attempt) => inspectRemoteDelegationAttempt(attempt, remote),
    observe: (attempt, id) =>
      observeRemoteDelegatedChild(attempt.environmentId, id, remote, attempt),
  };
  const app = new Hono();
  app.route(
    '/api/projects/:slug/work-items',
    createWorkItemRoutes(provider, {
      getWorkspacePath: () => settings.workspace,
      getSessionReadAuthority: authority,
      assignmentClaimService: claims,
      fleet: ports,
    }),
  );
  const input: FlowFleetRequest = {
    requestId: randomUUID(),
    localProjectId: 'local-alpha',
    portableProjectId: 'portable-alpha',
    environmentId: peer,
    peerUpdatedAt: 1,
    resourceId: 'repo',
    workItemRef: ref,
    agentId: 'reviewer',
  };
  const call = async (body: unknown) => {
    const response = await app.request(`${endpoint}/assignments`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() };
  };
  const send = (changes: Partial<FlowFleetRequest> = {}) =>
    call({ action: 'send', input: { ...input, ...changes } });
  const act = (action: string) =>
    call({
      action,
      localProjectId: input.localProjectId,
      requestId: input.requestId,
    });
  const claim = async () =>
    (
      await app.request(
        `${endpoint}/claim?subjectId=${encodeURIComponent(ref)}`,
      )
    ).json();
  const list = async () =>
    (
      await app.request(`${endpoint}/assignments?localProjectId=local-alpha`)
    ).json();
  const reopen = () => {
    store.close();
    stores.delete(store);
    store = open();
  };
  return {
    ports,
    input,
    send,
    act,
    claim,
    list,
    reopen,
    settings,
    posts,
    claims,
    workspace,
    provider,
    fetcher,
  };
}

describe('Flow dispatch through a saved Station', () => {
  test('one concurrent dispatch wins the real Flow lease, survives reopen and releases only the exact turn', async () => {
    const h = fixture();
    const responses = await Promise.all([h.send(), h.send()]);
    expect(
      responses.map((row) => row.status).sort(),
      JSON.stringify(responses),
    ).toEqual([200, 409]);
    expect(h.posts).toHaveLength(1);
    expect(JSON.stringify(h.posts)).not.toContain('private issue title');
    expect(h.posts[0]).toMatchObject({
      target: {
        workspace: {
          kind: 'project-portable',
          portableProjectId: 'portable-alpha',
          resourceId: 'repo',
        },
      },
    });
    expect(await h.claim()).toMatchObject({
      data: {
        state: 'claimed',
        actor: { host: peer, sessionId: h.posts[0]!.attemptId },
      },
    });
    const artifactRoot = join(h.workspace, '.kontourai', 'flow-agents');
    const local = await h.claims.claim({
      artifactRoot,
      subjectId: ref,
      actor: { runtime: 'station', session_id: 'other', host: 'A' },
      branch: 'other',
      artifactDir: join(artifactRoot, ref),
      reason: 'local task',
    });
    expect(local).toMatchObject({ outcome: 'blocked', kind: 'conflict' });
    h.reopen();
    expect(await h.list()).toMatchObject({
      data: [{ state: 'accepted', taskId, turnId: 'turn-b' }],
    });
    expect(await h.act('check')).toMatchObject({
      body: { data: { state: 'accepted' } },
    });
    expect(await h.claim()).toMatchObject({ data: { state: 'claimed' } });
    h.settings.terminal = 'turn-b';
    expect(await h.act('check')).toMatchObject({
      body: { data: { state: 'closed', outcome: 'completed' } },
    });
    expect(await h.claim()).toMatchObject({ data: { state: 'free' } });
    expect((await h.send()).status).toBe(409);
    expect(h.posts).toHaveLength(1);
    expect(JSON.stringify(await h.list())).not.toContain('private peer output');
  });
  test('lost replies and credential replacement never cause another send or a premature release', async () => {
    const h = fixture();
    h.settings.loseReply = true;
    expect(await h.send()).toMatchObject({ body: { data: { state: 'sent' } } });
    h.reopen();
    expect((await h.act('retry')).status).toBe(409);
    expect((await h.act('cancel')).status).toBe(409);
    expect((await h.send({ requestId: randomUUID() })).status).toBe(409);
    h.settings.receipt = false;
    expect(await h.act('check')).toMatchObject({
      body: { data: { state: 'sent' } },
    });
    h.settings.receipt = true;
    h.settings.credential = 'replacement';
    const count = h.fetcher.mock.calls.length;
    expect(await h.act('check')).toMatchObject({
      body: { data: { state: 'sent' } },
    });
    expect(h.fetcher.mock.calls.length).toBe(count);
    h.settings.credential = 'fake';
    expect(await h.act('check')).toMatchObject({
      body: { data: { state: 'accepted', taskId } },
    });
    expect(h.posts).toHaveLength(1);
    expect(await h.claim()).toMatchObject({ data: { state: 'claimed' } });
  });
  test('unavailable destinations wait for an explicit retry and can be canceled before sending', async () => {
    const h = fixture();
    h.settings.online = false;
    expect(await h.send()).toMatchObject({
      body: { data: { state: 'queued' } },
    });
    expect(await h.claim()).toMatchObject({ data: { state: 'free' } });
    h.reopen();
    h.settings.online = true;
    expect(await h.act('check')).toMatchObject({
      body: { data: { state: 'queued' } },
    });
    expect(await h.act('cancel')).toMatchObject({
      body: { data: { state: 'closed', outcome: 'canceled' } },
    });
    expect((await h.act('retry')).status).toBe(409);
    expect(h.posts).toHaveLength(0);
  });
  test('enforces owner, preview, Project identity, ready queue and existing local Task checks before any claim', async () => {
    const h = fixture();
    h.settings.enabled = false;
    expect((await h.send()).status).toBe(404);
    h.settings.enabled = true;
    h.settings.owner = false;
    expect((await h.send()).status).toBe(403);
    h.settings.owner = true;
    h.settings.joined = true;
    expect((await h.send()).status).toBe(409);
    h.settings.joined = false;
    expect((await h.send({ resourceId: 'other' })).status).toBe(409);
    expect((await h.send({ peerUpdatedAt: 2 })).status).toBe(409);
    expect(await h.list()).toMatchObject({ data: [] });
    expect((await h.send({ workItemRef: 'github:acme/repo#13' })).status).toBe(
      409,
    );
    expect(await h.claim()).toMatchObject({ data: { state: 'free' } });
    expect(h.posts).toHaveLength(0);
  });
  test('a queued item can be canceled after a folder move, but cannot be dispatched from there', async () => {
    const h = fixture();
    h.settings.online = false;
    expect(await h.send()).toMatchObject({
      body: { data: { state: 'queued' } },
    });
    h.settings.workspace = makeTempDir('flow-moved-');
    h.settings.online = true;
    expect((await h.act('retry')).status).toBe(409);
    h.settings.owner = false;
    expect((await h.act('cancel')).status).toBe(403);
    h.settings.owner = true;
    expect(await h.act('cancel')).toMatchObject({
      body: { data: { state: 'closed', outcome: 'canceled' } },
    });
    expect(h.posts).toHaveLength(0);
    expect(await h.send({ requestId: randomUUID() })).toMatchObject({
      body: { data: { state: 'accepted' } },
    });
  });

  test('a folder switch after claiming but before forwarding releases the original folder claim', async () => {
    const h = fixture();
    const delegate = h.ports.delegate;
    h.ports.delegate = (input) => {
      h.settings.workspace = makeTempDir('flow-moved-');
      return delegate(input);
    };
    expect(await h.send()).toMatchObject({
      body: { data: { state: 'closed', outcome: 'refused' } },
    });
    expect(h.posts).toHaveLength(0);
    h.settings.workspace = h.workspace;
    expect(await h.claim()).toMatchObject({ data: { state: 'free' } });
  });

  test('the same board-confirmed issue in two Projects with distinct folders launches once', async () => {
    const h = fixture();
    expect(await h.send()).toMatchObject({
      body: { data: { state: 'accepted' } },
    });
    h.settings.localProjectId = 'local-beta';
    h.settings.workspace = makeTempDir('flow-beta-');
    const second = () =>
      h.send({ requestId: randomUUID(), localProjectId: 'local-beta' });
    expect((await second()).status).toBe(409);
    expect(h.posts).toHaveLength(1);
    expect(await h.claim()).toMatchObject({ data: { state: 'free' } });
    expect(h.ports.store().list('local-beta')).toEqual([]);
    const beta = h.settings.workspace;
    h.settings.localProjectId = 'local-alpha';
    h.settings.workspace = h.workspace;
    h.settings.terminal = 'turn-b';
    expect(await h.act('check')).toMatchObject({
      body: { data: { state: 'closed' } },
    });
    h.settings.localProjectId = 'local-beta';
    h.settings.workspace = beta;
    expect(await second()).toMatchObject({
      body: { data: { state: 'accepted' } },
    });
    expect(h.posts).toHaveLength(2);
  });

  test.each([
    ['delegation_attempt_capacity', 'closed', 'free'],
    ['delegation_attempt_pending', 'sent', 'claimed'],
    ['delegation_attempt_conflict', 'sent', 'claimed'],
    ['unknown', 'sent', 'claimed'],
  ])(
    'the original POST returned %s and leaves the assignment %s',
    async (code, state, held) => {
      const h = fixture();
      h.settings.rejectionCode = code;
      expect(await h.send()).toMatchObject({ body: { data: { state } } });
      expect(await h.claim()).toMatchObject({ data: { state: held } });
      expect(h.posts).toHaveLength(1);
      expect((await h.act('retry')).status).toBe(409);
    },
  );

  test('a contradictory capacity response keeps the assignment fenced', async () => {
    const h = fixture();
    h.settings.rejectionCode = 'delegation_attempt_capacity';
    h.settings.rejectionExtra = { taskId };
    expect(await h.send()).toMatchObject({ body: { data: { state: 'sent' } } });
    expect((await h.act('retry')).status).toBe(409);
    expect(await h.claim()).toMatchObject({ data: { state: 'claimed' } });
  });

  test('a concurrent status check cannot release a lease while the peer handshake is pending', async () => {
    const h = fixture();
    const delegate = h.ports.delegate;
    let check: ReturnType<typeof h.act> | undefined;
    let heldBeforeSend = false;
    h.ports.delegate = async (input) => {
      check = h.act('check');
      const lease = (await h.claim()) as { data: { state: string } };
      heldBeforeSend =
        lease.data.state === 'claimed' &&
        existsSync(join(h.workspace, `flow-${input.clientTurnId}.mutation`));
      return delegate(input);
    };
    const response = await h.send();
    expect(heldBeforeSend).toBe(true);
    expect(response).toMatchObject({ body: { data: { state: 'accepted' } } });
    expect(await check).toMatchObject({
      body: { data: { state: 'accepted' } },
    });
    expect(h.posts).toHaveLength(1);
    expect(await h.claim()).toMatchObject({ data: { state: 'claimed' } });
  });
  test('an explicit retry claims once, and a proven refusal retries only failed cleanup', async () => {
    const h = fixture();
    h.settings.online = false;
    expect(await h.send()).toMatchObject({
      body: { data: { state: 'queued' } },
    });
    h.settings.online = true;
    h.settings.loseReply = true;
    expect(await h.act('retry')).toMatchObject({
      body: { data: { state: 'sent' } },
    });
    expect(h.posts).toHaveLength(1);
    h.settings.refused = true;
    vi.spyOn(h.claims, 'release').mockResolvedValueOnce({
      outcome: 'failed',
      reason: 'claim file busy',
    });
    expect(await h.act('check')).toMatchObject({
      body: { data: { state: 'releasing', outcome: 'refused' } },
    });
    expect(await h.claim()).toMatchObject({ data: { state: 'claimed' } });
    h.reopen();
    expect(await h.act('check')).toMatchObject({
      body: { data: { state: 'closed', outcome: 'refused' } },
    });
    expect(await h.claim()).toMatchObject({ data: { state: 'free' } });
    expect(h.posts).toHaveLength(1);
  });
  test('a local holder is never displaced or released by a failed peer assignment', async () => {
    const h = fixture();
    const artifactRoot = join(h.workspace, '.kontourai', 'flow-agents');
    const actor = { runtime: 'station', session_id: 'local-owner', host: 'A' };
    expect(
      await h.claims.claim({
        artifactRoot,
        subjectId: ref,
        actor,
        branch: 'other',
        artifactDir: join(artifactRoot, ref),
        reason: 'local task',
      }),
    ).toMatchObject({ outcome: 'claimed' });
    expect((await h.send()).status).toBe(409);
    expect(await h.claim()).toMatchObject({
      data: { state: 'claimed', actor: { sessionId: 'local-owner' } },
    });
    expect(h.posts).toHaveLength(0);
  });
  test('recovery after a pre-send crash cleans the exact claim without dispatching', async () => {
    const h = fixture();
    h.settings.online = false;
    expect(await h.send()).toMatchObject({
      body: { data: { state: 'queued' } },
    });
    const store = h.ports.store();
    const record = store.advance(
      store.read(h.input.requestId, h.input.localProjectId)!,
      { state: 'claiming' },
    );
    const artifactRoot = join(h.workspace, '.kontourai', 'flow-agents');
    const actor = {
      runtime: 'station',
      session_id: record.attemptId,
      host: peer,
    };
    expect(
      await h.claims.claim({
        artifactRoot,
        subjectId: ref,
        actor,
        branch: 'stale',
        artifactDir: join(artifactRoot, ref),
        reason: 'abandoned lease',
      }),
    ).toMatchObject({ outcome: 'claimed' });
    h.reopen();
    expect(await h.act('check')).toMatchObject({
      body: { data: { state: 'closed', outcome: 'refused' } },
    });
    expect(await h.claim()).toMatchObject({ data: { state: 'free' } });
    expect(h.posts).toHaveLength(0);
  });
});
