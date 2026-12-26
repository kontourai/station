import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type {
  ProjectTaskRoomGrant,
  ProjectTaskRoomGrantKind,
} from '@kontourai/station-contracts/project-task-room';
import { Hono } from 'hono';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { createPersonalHomeAuthorityDatabase } from '../../../runtime/bootstrap/personal-home-authority-database.js';
import { configureRuntimeHttp } from '../../../runtime/bootstrap/runtime-http.js';
import { prepareContinuityDirectory } from '../../../security/continuity-storage.js';
import { getRuntimeAuthenticatedRequestPrincipal } from '../../../security/runtime-request-security.js';
import { FeaturePreviewRegistry } from '../../../services/feature-previews/feature-preview-registry.js';
import type { EventBus } from '../../../services/orchestration/event-bus.js';
import { EventStore } from '../../../services/orchestration/event-store.js';
import {
  probeHomeTransferRoom,
  readHomeTransferRoomSeal,
  transferHomeRoomReplica,
} from '../../../services/orchestration/home-transfer-room-probe.js';
import { projectTaskRoomChannelId } from '../../../services/orchestration/project-task-room-history.js';
import { replicaDigest } from '../../../services/orchestration/project-task-room-replica.js';
import { ProjectTaskRoomRuntime } from '../../../services/orchestration/project-task-room-runtime.js';
import { PeerCredentialStore } from '../../../services/peers/peer-credential-store.js';
import { TaskGraphService } from '../../../services/projects/task-graph-service.js';
import { EnvironmentSecurityService } from '../../../services/ssh/environment-security-service.js';
import { createLogger } from '../../../utils/logger.js';
import { createHomeAuthorityRoutes } from '../home-authority-routes.js';
import { createHomeTransferRoomRoutes } from '../home-transfer-room-routes.js';

const roots: string[] = [];

afterEach(() => {
  vi.unstubAllEnvs();
  for (const root of roots.splice(0))
    rmSync(root, { recursive: true, force: true });
});

function temporaryRoot(name: string): string {
  const root = mkdtempSync(join(tmpdir(), name));
  roots.push(root);
  return root;
}

function configureAuthenticatedApp(security: EnvironmentSecurityService): Hono {
  const app = new Hono();
  configureRuntimeHttp({
    app: app as never,
    logger: createLogger({ name: 'remote-home-transfer-test', level: 'error' }),
    eventBus: { emit() {} } as unknown as EventBus,
    security: {
      verifyCredential: (candidate, request) =>
        request !== undefined &&
        security.authorizeCredential(candidate, request),
      recognizeCredential: (candidate) => security.verifyCredential(candidate),
      resolveGrantedScope: (candidate) =>
        security.resolveGrantedScope(candidate),
      resolveCredentialAuthority: (candidate) =>
        security.verifyOperatorCredential(candidate)
          ? 'operator-credential'
          : 'device-credential',
      resolveCredentialDeviceId: (candidate) =>
        security.identifyDevice(candidate)?.id,
      allowedOrigins: [],
    },
  });
  return app;
}

function pair(
  security: EnvironmentSecurityService,
  endpoint: string,
  name: string,
) {
  const offer = security.devicePairing.createOffer({
    endpoint,
    scope: 'home:transfer',
  });
  const request = security.devicePairing.requestPairing({
    requesterPosition: 'off-box',
    offerId: offer.offerId,
    proof: offer.challenge,
    deviceName: name,
  });
  security.devicePairing.confirmRequest(
    request.requestId,
    {
      kind: 'presented-credential',
    },
    undefined,
    { matchNumber: request.matchNumber, mayDeny: true },
  );
  return security.devicePairing.exchange({
    offerId: offer.offerId,
    proof: offer.challenge,
    requestId: request.requestId,
  });
}

function grant<K extends ProjectTaskRoomGrantKind>(
  capability: K,
): ProjectTaskRoomGrant<K> {
  return Object.freeze({
    schemaVersion: 'station.project-task-room-grant/v1',
    capability,
    opaqueToken: `fixture-operator-${capability}`,
  }) as ProjectTaskRoomGrant<K>;
}

async function createRemoteHome(
  origin: string,
  projectId: string,
  taskId: string,
) {
  const root = temporaryRoot('station-remote-home-');
  const security = new EnvironmentSecurityService({ homeDir: root });
  const identity = await security.initialize();
  const previews = new FeaturePreviewRegistry(
    root,
    createLogger({ name: 'replica-test', level: 'error' }),
  );
  previews.setEnabled('station-fleet-dashboard', true);
  const graph = new TaskGraphService(root, {
    projectService: {
      getProject: (slug) => ({
        id: slug,
        slug,
        name: slug,
        workingDirectory: root,
        createdAt: '2026-09-06T00:00:00.000Z',
        updatedAt: '2026-09-06T00:00:00.000Z',
      }),
    },
  });
  const task = await graph.createTask(
    { projectId, title: 'Remote transfer room' },
    undefined,
    taskId,
  );
  const databasePath = join(root, 'orchestration.sqlite');
  const scope = {
    projectId: task.projectId,
    projectSlug: projectId,
    taskId: task.id,
  };
  let store: EventStore;
  let runtime: ProjectTaskRoomRuntime;
  let open = false;

  const compose = () => {
    store = new EventStore(databasePath);
    runtime = new ProjectTaskRoomRuntime({
      taskGraph: graph,
      projectForId: (id) =>
        id === projectId ? { id, slug: projectId } : undefined,
      history: (authority) =>
        store.createProjectTaskRoomHistory({
          capabilities: authority.capabilities,
          agents: authority.agents,
        }),
      working: store.createProjectTaskRoomWorkingState(),
      requestAuthority: {
        resolve: async (request) => {
          const principal = getRuntimeAuthenticatedRequestPrincipal(request);
          if (principal?.authority !== 'device-credential')
            return { kind: 'revoked' as const };
          const device = security.identifyDevice(principal.credential);
          return device
            ? {
                kind: 'granted' as const,
                operatorId: `paired:${device.id}`,
                deviceId: device.id,
                policyRevision: device.scope,
              }
            : { kind: 'revoked' as const };
        },
      },
    });
    open = true;
  };
  compose();

  // These Hono apps model separately persisted HTTP owners in one test
  // process. They are not independent Station hosts and run no cloud or Agent.
  const app = configureAuthenticatedApp(security);
  const catchUp = vi.fn(async (_taskId: string) => {});
  app.route(
    '/api/home-authority/rooms',
    createHomeTransferRoomRoutes({
      security,
      catchUp,
      preview: previews.stationFleet,
      roomRuntime: {
        transferRoomReplica: (input) => runtime.transferRoomReplica(input),
        inspectTransferRoom: (input) => runtime.inspectTransferRoom(input),
        readTransferSourceSeal: (input) =>
          runtime.readTransferSourceSeal(input),
      },
    }),
  );

  const operatorHistory = () =>
    store.createProjectTaskRoomHistory({
      capabilities: {
        resolve: async ({ grant: presented, required }) =>
          presented.opaqueToken === `fixture-operator-${required}` &&
          presented.capability === required
            ? {
                kind: 'granted' as const,
                receipt: {
                  receiptId: `fixture-operator-${required}`,
                  capability: required,
                  scope,
                  principal: {
                    kind: 'operator' as const,
                    operatorId: 'fixture-operator',
                    deviceId: 'fixture-device',
                  },
                  policyRevision: `project-task-room-policy/v1:${projectId}:${taskId}`,
                },
              }
            : { kind: 'denied' as const },
      },
    });

  return {
    origin,
    app,
    catchUp,
    security,
    identity,
    task,
    scope,
    databasePath,
    graph,
    reopenedGraph: () => new TaskGraphService(root),
    operatorHistory,
    working: () => store.createProjectTaskRoomWorkingState(),
    previews,
    async closeStorage() {
      if (!open) return;
      await runtime.close();
      expect(store.close()).toEqual({ kind: 'closed' });
      open = false;
    },
    reopenStorage() {
      if (open) throw new Error('Remote storage is already open');
      compose();
    },
  };
}

describe('Task transfer with an external controller', () => {
  test('replicates a sealed room through paired HTTP after both operators approve and verifies it after restart', async () => {
    vi.stubEnv('STATION_HOSTED_TENANT_REGISTRY_FILE', undefined);
    const projectId = 'transfer-project';
    const taskId = '33333333-3333-4333-8333-333333333333';
    const source = await createRemoteHome(
      'https://source.example.test',
      projectId,
      taskId,
    );
    const target = await createRemoteHome(
      'https://target.example.test',
      projectId,
      taskId,
    );
    const controllerRoot = temporaryRoot('station-transfer-controller-');
    const controllerSecurity = new EnvironmentSecurityService({
      homeDir: controllerRoot,
    });
    const controllerIdentity = await controllerSecurity.initialize();
    const sourceParticipant = pair(
      controllerSecurity,
      'https://controller.example.test',
      'Source participant',
    );
    const targetParticipant = pair(
      controllerSecurity,
      'https://controller.example.test',
      'Target participant',
    );
    const controllerAtSource = pair(
      source.security,
      source.origin,
      'Transfer controller',
    );
    const controllerAtTarget = pair(
      target.security,
      target.origin,
      'Transfer controller',
    );
    const peers = new PeerCredentialStore(controllerRoot);
    await peers.upsert({
      environmentId: source.identity.environmentId,
      apiBase: source.origin,
      scope: 'home:transfer',
      credential: controllerAtSource.credential,
    });
    await peers.upsert({
      environmentId: target.identity.environmentId,
      apiBase: target.origin,
      scope: 'home:transfer',
      credential: controllerAtTarget.credential,
    });

    let tamperTargetSealNonce = false;
    let corruptArchive = false;
    let dropActivationReply = false;
    let wrongActivationDigest = false;
    let betweenReservationAndExport: (() => Promise<void>) | undefined;
    const fetchRemote: typeof fetch = async (input, init) => {
      let request = new Request(input, init);
      const url = new URL(request.url);
      if (url.origin === source.origin) {
        if (url.pathname.endsWith('/replica-export'))
          await betweenReservationAndExport?.();
        return source.app.fetch(request);
      }
      if (url.origin !== target.origin)
        throw new Error(`Unexpected transfer origin: ${url.origin}`);
      if (corruptArchive && url.pathname.endsWith('/replica-import')) {
        const original = (await request.json()) as Record<string, string>;
        const packet = original.packet.replace(
          'original room text',
          'forged room text!!',
        );
        expect(packet).not.toBe(original.packet);
        request = new Request(input, {
          ...init,
          body: JSON.stringify({
            ...original,
            packet,
            digest: replicaDigest(packet),
          }),
        });
      }
      if (wrongActivationDigest && url.pathname.endsWith('/replica-activate')) {
        request = new Request(input, {
          ...init,
          body: JSON.stringify({
            ...((await request.json()) as Record<string, string>),
            packetDigest: '0'.repeat(64),
          }),
        });
      }
      const response = await target.app.fetch(request);
      if (dropActivationReply && url.pathname.endsWith('/replica-activate')) {
        const reply = await response.json();
        if (
          !reply ||
          typeof reply !== 'object' ||
          !('kind' in reply) ||
          reply.kind !== 'activated'
        )
          throw new Error('Expected an activation receipt');
        throw new Error('Lost after commit');
      }
      if (!tamperTargetSealNonce || !url.pathname.endsWith('/seal-observation'))
        return response;
      const observation = (await response.json()) as Record<string, unknown>;
      return new Response(
        JSON.stringify({ ...observation, nonce: 'forged-target-nonce' }),
        { status: response.status, headers: response.headers },
      );
    };
    const authorityDirectory = join(
      temporaryRoot('station-transfer-authority-'),
      'authority',
    );
    prepareContinuityDirectory(authorityDirectory);
    const openAuthorityDatabase = createPersonalHomeAuthorityDatabase(
      controllerRoot,
      join(authorityDirectory, 'authority.sqlite'),
    );
    const controllerApp = configureAuthenticatedApp(controllerSecurity);
    controllerApp.route(
      '/api/home-authority',
      createHomeAuthorityRoutes(controllerSecurity, openAuthorityDatabase, {
        peers,
        preview: source.previews.stationFleet,
        transferReplica: (peer, input) =>
          transferHomeRoomReplica(peer, input, fetchRemote),
        probe: (peer, input) => probeHomeTransferRoom(peer, input, fetchRemote),
        readSeal: (peer, input) =>
          readHomeTransferRoomSeal(peer, input, fetchRemote),
      }),
    );
    const post = (path: string, credential: string, body: unknown) =>
      controllerApp.request(`/api/home-authority${path}`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${credential}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
      });

    let sourceOpen = true;
    let targetOpen = true;
    try {
      const sourceHistory = source.operatorHistory();
      const targetHistory = target.operatorHistory();
      const sourceRoom = await sourceHistory.open({ grant: grant('discover') });
      const targetRoom = await targetHistory.open({ grant: grant('discover') });
      expect(sourceRoom).toMatchObject({ kind: 'opened' });
      expect(targetRoom).toMatchObject({ kind: 'opened' });
      const channelId = projectTaskRoomChannelId(source.scope);
      expect(projectTaskRoomChannelId(target.scope)).toBe(channelId);

      for (const binding of [
        {
          controllerDeviceId: sourceParticipant.device.id,
          remoteEnvironmentId: source.identity.environmentId,
          remoteTaskId: source.task.id,
        },
        {
          controllerDeviceId: targetParticipant.device.id,
          remoteEnvironmentId: target.identity.environmentId,
          remoteTaskId: target.task.id,
        },
      ]) {
        const enrolled = await post(
          `/channels/${channelId}/bindings`,
          controllerIdentity.credential,
          binding,
        );
        expect(enrolled.status).toBe(200);
      }

      const owner = await post(
        `/channels/${channelId}/owner`,
        controllerIdentity.credential,
        {
          sourceDeviceId: sourceParticipant.device.id,
          policyRevision: 'fixture-policy-v1',
        },
      );
      expect(owner.status).toBe(200);
      const operationId = 'remote-fixture-transfer';
      const prepared = await post('/transfers', sourceParticipant.credential, {
        channelId,
        operationId,
        targetDeviceId: targetParticipant.device.id,
        policyRevision: 'fixture-policy-v1',
        expectedRevision: 0,
      });
      expect(prepared.status).toBe(200);

      const wrongCaller = await post(
        `/transfers/${operationId}/advance`,
        targetParticipant.credential,
        {},
      );
      expect(wrongCaller.status).toBe(403);
      expect(await wrongCaller.json()).toEqual({ kind: 'denied' });

      const firstAdvance = await post(
        `/transfers/${operationId}/advance`,
        sourceParticipant.credential,
        {},
      );
      expect(firstAdvance.status).toBe(202);
      expect(await firstAdvance.json()).toMatchObject({
        kind: 'stored',
        value: {
          schemaVersion: 'station.home-transfer-decision-advance/v1',
          outcome: 'pending',
          reason: 'source-not-closed',
          decision: {
            kind: 'transfer-decision',
            operationId,
            phase: 'prepared',
            executionAuthorityTransferred: false,
            executionResumeAvailable: false,
          },
          executionAuthorityTransferred: false,
          executionResumeAvailable: false,
        },
      });
      expect(
        await sourceHistory.readSourceSeal({ grant: grant('history-read') }),
      ).toEqual({ kind: 'unsealed' });
      expect(
        await targetHistory.readSourceSeal({ grant: grant('history-read') }),
      ).toEqual({ kind: 'unsealed' });

      const sourceHomeRef = `paired:${sourceParticipant.device.id}`;
      const targetHomeRef = `paired:${targetParticipant.device.id}`;
      const authorize = (
        home: typeof target,
        role: string,
        deviceId: string,
        credential = home.identity.credential,
      ) =>
        home.app.request(
          `/api/home-authority/rooms/${taskId}/replica-approval`,
          {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${credential}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              operationId,
              channelId,
              sourceHomeRef,
              targetHomeRef,
              role,
              deviceId,
            }),
          },
        );
      const activate = (credential = sourceParticipant.credential) =>
        post(`/transfers/${operationId}/activate`, credential, {});
      const replicate = () =>
        post(
          `/transfers/${operationId}/replicate`,
          sourceParticipant.credential,
          {},
        );
      source.previews.setEnabled('station-fleet-dashboard', false);
      expect((await replicate()).status).toBe(404);
      expect((await activate()).status).toBe(404);
      source.previews.setEnabled('station-fleet-dashboard', true);
      expect(
        (
          await authorize(
            source,
            'source',
            controllerAtSource.device.id,
            controllerAtSource.credential,
          )
        ).status,
      ).toBe(403);
      expect(
        (await authorize(source, 'source', controllerAtSource.device.id))
          .status,
      ).toBe(200);
      expect((await replicate()).status).toBe(503);
      expect(
        await sourceHistory.readSourceSeal({ grant: grant('history-read') }),
      ).toEqual({ kind: 'unsealed' });
      expect(
        (await authorize(target, 'target', controllerAtTarget.device.id))
          .status,
      ).toBe(200);
      expect(
        (
          await post(
            `/transfers/${operationId}/advance`,
            sourceParticipant.credential,
            {},
          )
        ).status,
      ).toBe(202);
      const original = await sourceHistory.append({
        grant: grant('message-write'),
        intent: {
          proposalId: 'before-copy',
          occurredAt: '2026-09-06T00:00:00.000Z',
          body: { kind: 'human-message', text: 'original room text' },
        },
      });
      expect(original.kind).toBe('committed');
      const working = source.working();
      const document = { projectId, taskId, documentId: 'plan' };
      const edit = await working.settle({
        scope: document,
        intentId: 'draft',
        intentDigest: replicaDigest('draft'),
        actorId: 'operator',
        epoch: 1,
        coalesceRevisionPublication: true,
        publicationPrincipal: {
          operatorId: 'operator',
          deviceId: 'device',
          policyRevision: 'v1',
        },
        operations: [
          {
            schemaVersion: 1,
            operationId: 'edit',
            documentId: 'plan',
            replicaId: 'source',
            actor: { actorId: 'operator', kind: 'human' },
            parents: [],
            authorizationEpoch: 1,
            kind: 'insert',
            after: null,
            text: 'shared draft',
          },
        ],
      });
      expect(edit.kind).toBe('committed');
      await working.close();
      await target.graph.updateTaskTitle(
        taskId,
        'Other Task',
        target.task.createdAt,
      );
      expect((await replicate()).status).toBe(409);
      expect(
        await sourceHistory.readSourceSeal({ grant: grant('history-read') }),
      ).toEqual({ kind: 'unsealed' });
      await target.graph.updateTaskTitle(
        taskId,
        source.task.title,
        target.task.createdAt,
      );
      // A chat that cannot catch up is not closed for good.
      source.catchUp.mockRejectedValue(new Error('Its answers are unreadable'));
      expect((await replicate()).status).toBe(503);
      expect(
        await sourceHistory.readSourceSeal({ grant: grant('history-read') }),
      ).toEqual({ kind: 'unsealed' });
      source.catchUp.mockResolvedValue(undefined);
      let racedWrite: unknown;
      let racedTitle: unknown;
      betweenReservationAndExport = async () => {
        racedWrite = await targetHistory.append({
          grant: grant('message-write'),
          intent: {
            proposalId: 'during-export',
            occurredAt: '2026-09-06T00:01:00.000Z',
            body: { kind: 'human-message', text: 'raced write' },
          },
        });
        racedTitle = await target
          .reopenedGraph()
          .updateTaskTitle(taskId, 'raced title', target.task.createdAt)
          .catch((error) => error);
      };
      corruptArchive = true;
      expect((await replicate()).status).toBe(409);
      expect(racedWrite).toEqual({ kind: 'denied' });
      expect(racedTitle).toBeInstanceOf(Error);
      expect(String(racedTitle)).toContain('locked for transfer');
      betweenReservationAndExport = undefined;
      expect(source.catchUp).toHaveBeenLastCalledWith(taskId);
      expect(target.catchUp).not.toHaveBeenCalled();
      const sealed = await sourceHistory.readSourceSeal({
        grant: grant('history-read'),
      });
      expect(sealed).toMatchObject({
        kind: 'sealed',
        seal: { checkpoint: { throughSeq: 1 } },
      });
      expect(
        await targetHistory.readSourceSeal({ grant: grant('history-read') }),
      ).toEqual({ kind: 'unsealed' });
      expect(
        await targetHistory.read({ grant: grant('history-read') }),
      ).toMatchObject({ kind: 'available', records: [] });
      corruptArchive = false;
      tamperTargetSealNonce = true;
      expect((await replicate()).status).toBe(409);
      expect(
        await targetHistory.readSourceSeal({ grant: grant('history-read') }),
      ).toEqual(sealed);
      await sourceHistory.close();
      await targetHistory.close();
      await source.closeStorage();
      sourceOpen = false;
      await target.closeStorage();
      targetOpen = false;
      source.reopenStorage();
      sourceOpen = true;
      target.reopenStorage();
      targetOpen = true;

      tamperTargetSealNonce = true;
      const forgedTargetObservation = await post(
        `/transfers/${operationId}/advance`,
        sourceParticipant.credential,
        {},
      );
      expect(forgedTargetObservation.status).toBe(409);
      expect(await forgedTargetObservation.json()).toEqual({
        kind: 'conflict',
      });
      const ownerAfterConflict = await controllerApp.request(
        `/api/home-authority/channels/${channelId}`,
        {
          headers: {
            Authorization: `Bearer ${sourceParticipant.credential}`,
          },
        },
      );
      expect(ownerAfterConflict.status).toBe(200);
      expect(await ownerAfterConflict.json()).toMatchObject({
        kind: 'stored',
        value: {
          kind: 'owner-binding',
          channelId,
          homeRef: sourceHomeRef,
          revision: 0,
        },
      });

      expect((await activate()).status).toBe(409);
      for (const home of [source, target]) {
        await expect(
          home
            .reopenedGraph()
            .updateTaskTitle(taskId, 'Stale change', home.task.createdAt),
        ).rejects.toThrow('locked for transfer');
      }
      tamperTargetSealNonce = false;
      const committed = await replicate();
      expect(committed.status).toBe(200);
      const committedBody = await committed.json();
      expect(committedBody).toMatchObject({
        kind: 'stored',
        value: {
          schemaVersion: 'station.home-transfer-decision-advance/v1',
          outcome: 'decision-committed',
          decision: {
            kind: 'transfer-decision',
            operationId,
            sourceHomeRef,
            targetHomeRef,
            phase: 'committed',
            executionAuthorityTransferred: false,
            executionResumeAvailable: false,
          },
          executionAuthorityTransferred: false,
          executionResumeAvailable: false,
        },
      });
      const repeated = await post(
        `/transfers/${operationId}/advance`,
        sourceParticipant.credential,
        {},
      );
      expect(repeated.status).toBe(200);
      expect(await repeated.json()).toEqual(committedBody);

      const reopenedSource = source.operatorHistory();
      const reopenedTarget = target.operatorHistory();
      expect(
        await reopenedTarget.read({ grant: grant('history-read') }),
      ).toMatchObject({
        kind: 'available',
        records: [
          { body: { kind: 'human-message', text: 'original room text' } },
        ],
      });
      const restoredWorking = target.working();
      expect(await restoredWorking.read({ scope: document })).toMatchObject({
        text: 'shared draft',
      });
      await restoredWorking.close();
      expect(
        await reopenedTarget.append({
          grant: grant('message-write'),
          intent: {
            proposalId: 'forbidden',
            occurredAt: '2026-09-06T00:00:00.000Z',
            body: { kind: 'human-message', text: 'sealed replica' },
          },
        }),
      ).toEqual({ kind: 'denied' });
      expect(
        await reopenedTarget.readSourceSeal({ grant: grant('history-read') }),
      ).toEqual(sealed);
      expect(
        await reopenedSource.append({
          grant: grant('message-write'),
          intent: {
            proposalId: 'write-after-seal',
            occurredAt: '2026-09-06T00:01:00.000Z',
            body: { kind: 'human-message', text: 'must remain sealed' },
          },
        }),
      ).toEqual({ kind: 'denied' });
      expect((await activate(targetParticipant.credential)).status).toBe(403);
      expect((await activate()).status).toBe(503);
      expect(
        (await authorize(target, 'activate', controllerAtTarget.device.id))
          .status,
      ).toBe(200);
      wrongActivationDigest = true;
      expect((await activate()).status).toBe(409);
      expect(
        await reopenedTarget.readSourceSeal({ grant: grant('history-read') }),
      ).toEqual(sealed);
      wrongActivationDigest = false;
      dropActivationReply = true;
      expect((await activate()).status).toBe(503);
      dropActivationReply = false;
      expect(
        await reopenedTarget.append({
          grant: grant('message-write'),
          intent: {
            proposalId: 'after-activation',
            occurredAt: '2026-09-06T00:02:00.000Z',
            body: { kind: 'human-message', text: 'next message' },
          },
        }),
      ).toMatchObject({ kind: 'committed' });
      await target
        .reopenedGraph()
        .updateTaskTitle(taskId, 'On successor', target.task.createdAt);
      await expect(
        source
          .reopenedGraph()
          .updateTaskTitle(taskId, 'Old source', source.task.createdAt),
      ).rejects.toThrow('locked for transfer');
      expect(
        await reopenedSource.readSourceSeal({ grant: grant('history-read') }),
      ).toEqual(sealed);
      const retried = await activate();
      expect(retried.status).toBe(200);
      expect(await retried.json()).toMatchObject({
        kind: 'stored',
        value: {
          roomActivated: true,
          executionAuthorityTransferred: false,
          executionResumeAvailable: false,
        },
      });
      expect(
        await reopenedTarget.read({ grant: grant('history-read') }),
      ).toMatchObject({
        kind: 'available',
        records: [
          { body: { text: 'original room text' } },
          { body: { text: 'next message' } },
        ],
      });
      expect(target.graph.readTaskView(taskId)?.title).toBe('On successor');
      await reopenedSource.close();
      await reopenedTarget.close();
      await source.closeStorage();
      sourceOpen = false;
      await peers.remove(source.identity.environmentId);
      await peers.remove(target.identity.environmentId);
      const offlineReplay = await post(
        `/transfers/${operationId}/advance`,
        sourceParticipant.credential,
        {},
      );
      expect(offlineReplay.status).toBe(200);
      expect(await offlineReplay.json()).toEqual(committedBody);
    } finally {
      if (sourceOpen) await source.closeStorage();
      if (targetOpen) await target.closeStorage();
    }
  });
});
