import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, join } from 'node:path';
import { getRequestListener } from '@hono/node-server';
import { Hono } from 'hono';
import { afterEach, expect, vi } from 'vitest';
import { trackTempDirs } from '../../../../__test-utils__/temp-dirs.js';
import { FileStorageAdapter } from '../../../../domain/file-storage-adapter.js';
import { prepareContinuityDirectory } from '../../../../security/continuity-storage.js';
import type { EventBus } from '../../../../services/orchestration/event-bus.js';
import { PeerCredentialStore } from '../../../../services/peers/peer-credential-store.js';
import { ProjectManifestStore } from '../../../../services/projects/project-manifest-store.js';
import { ProjectService } from '../../../../services/projects/project-service.js';
import { EnvironmentSecurityService } from '../../../../services/ssh/environment-security-service.js';
import { createLogger } from '../../../../utils/logger.js';
import { configureRuntimeHttp } from '../../../bootstrap/runtime-http.js';
import { createProjectRoomContinuityRoutes } from '../../project-room-continuity.js';

import { startRoomHost } from './project-room-host.js';

const temp = trackTempDirs();
const dispose: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  for (const close of dispose.splice(0).reverse()) await close();
  vi.unstubAllEnvs();
});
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
      resolveCredentialLocality: (credential) =>
        security.credentialLocality(credential),
      resolveCredentialMintKind: (credential) =>
        security.credentialMintKind(credential),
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
): { credential: string; device: { id: string } } {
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
async function station(slug: string) {
  const home = join(temp('station-mirror-'), 'home');
  mkdirSync(home, { mode: 0o700 });
  const storage = new FileStorageAdapter(home);
  const manifests = new ProjectManifestStore(home, storage);
  const project = await new ProjectService(storage, manifests).createProject({
    name: slug,
    slug,
  });
  const security = new EnvironmentSecurityService({ homeDir: home });
  const record = await security.initialize();
  return {
    home,
    storage,
    manifests,
    security,
    record,
    id: security.devicePairing.environmentId(),
    peers: new PeerCredentialStore(home),
    project,
    path: join(temp('station-private-'), 'enrollment', 'mirror.json'),
  };
}
export async function listen(app: Hono) {
  const server = createServer(getRequestListener(app.fetch));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  dispose.push(async () => {
    server.close();
    server.closeAllConnections();
    await once(server, 'close');
  });
  const address = server.address();
  if (!address || typeof address === 'string')
    throw new Error('missing test listener');
  return `http://127.0.0.1:${address.port}`;
}
export async function roomSetupHosts() {
  vi.stubEnv('STATION_HOSTED_TENANT_REGISTRY_FILE', undefined);
  const a = await station('source'),
    b = await station('target');
  const manifest = (s: typeof a) =>
    join(s.home, 'projects', s.project.slug, 'manifest.json');
  copyFileSync(manifest(a), manifest(b));
  return { a, b, configureAuthenticatedApp, listen, pair, dispose };
}
export async function pairedRoomHosts(witnessed = false) {
  const { a, b } = await roomSetupHosts();
  const transfer = {
    sourceStationId: a.id,
    targetStationId: b.id,
    sourceLocalProjectId: a.project.id,
    targetLocalProjectId: b.project.id,
    portableProjectId: a.manifests.readRecord('source')!.id,
    operationId: randomUUID(),
  };
  const app = configureAuthenticatedApp(b.security);
  const traffic: Array<{
    method: string;
    authorization: boolean;
    body: boolean;
  }> = [];
  app.get('/.well-known/station/v1', async (c) => {
    if (c.req.header('Authorization') !== undefined) return c.body(null, 403);
    const peer = failure === 'wrong-identity' ? a : b;
    return c.json(await peer.security.getPublicHandshake());
  });
  const targetOrigin = await listen(app);
  const paired = pair(b.security, targetOrigin, 'Room source');
  const config = {
    transfer,
    targetOrigin,
    deviceId: paired.device.id,
    secret: randomBytes(32).toString('hex'),
  };
  await a.peers.upsert({
    environmentId: b.id,
    apiBase: targetOrigin,
    credential: paired.credential,
    scope: 'home:transfer',
  });
  let now = Date.now(),
    enabled = true;
  let failure:
    | 'standby-offline'
    | 'witness-offline'
    | 'after-settle'
    | 'after-promote'
    | 'after-checkpoint'
    | 'before-publish'
    | 'after-publish'
    | 'after-grant'
    | 'wrong-identity'
    | 'tamper'
    | undefined;
  const replay = new Map<string, () => Promise<Response>>();
  const witnessBodies: string[] = [];
  let witness:
    | {
        origin: string;
        stationId: string;
        secret: string;
        sourceDeviceId: string;
        targetDeviceId: string;
      }
    | undefined;
  const fetcher: typeof fetch = async (url, init) => {
    traffic.push({
      method: init?.method ?? 'GET',
      authorization: new Headers(init?.headers).has('Authorization'),
      body: init?.body != null,
    });
    const origin = new URL(String(url)).origin;
    if (
      (failure === 'standby-offline' && origin === targetOrigin) ||
      (failure === 'witness-offline' && origin === witness?.origin)
    )
      throw new Error('test partition');
    if (String(url) === `${origin}/.well-known/station/v1`) {
      expect(new Headers(init?.headers).has('Authorization')).toBe(false);
      return fetch(url, init);
    }
    const body = String(init?.body);
    const { command } = JSON.parse(body);
    if (origin === witness?.origin) witnessBodies.push(body);
    if (
      command.kind === 'arm' ||
      command.kind === 'heartbeat' ||
      command.kind === 'checkpoint' ||
      command.kind === 'grant' ||
      command.kind === 'enroll'
    )
      replay.set(command.kind, () =>
        fetch(url, { ...init, signal: undefined }),
      );
    if (failure === 'before-publish' && command.kind === 'publish')
      throw new Error('network interrupted');
    const response = await fetch(
      url,
      failure === 'tamper' ? { ...init, body: `${body} ` } : init,
    );
    if (!response.ok)
      throw new Error(`refused ${command.kind}: ${response.status}`);
    if (failure === `after-${command.kind}`) throw new Error('response lost');
    return response;
  };
  function start(host: typeof a) {
    const runtime = startRoomHost(
      host,
      fetcher,
      () => now,
      () => enabled,
    );
    dispose.push(runtime.close);
    return runtime;
  }
  let restartWitness: (() => void) | undefined;
  let revokeWitness: ((role: 'source' | 'target') => void) | undefined;
  let witnessStatus: (() => Promise<unknown>) | undefined;
  if (witnessed) {
    const w = await station('witness');
    const app = configureAuthenticatedApp(w.security);
    app.get('/.well-known/station/v1', async (c) =>
      c.json(await w.security.getPublicHandshake()),
    );
    const origin = await listen(app);
    async function register(host: typeof a) {
      const grant = pair(w.security, origin, host.project.slug);
      await host.peers.upsert({
        environmentId: w.id,
        apiBase: origin,
        credential: grant.credential,
        scope: 'home:transfer',
      });
      return grant.device.id;
    }
    const descriptor = {
      origin,
      stationId: w.id,
      sourceDeviceId: await register(a),
      targetDeviceId: await register(b),
    };
    prepareContinuityDirectory(dirname(w.path));
    writeFileSync(w.path, JSON.stringify({ transfer, witness: descriptor }), {
      mode: 0o600,
    });
    let witnessHost = start(w);
    witness = { ...descriptor, secret: readFileSync(`${w.path}.key`, 'utf8') };
    app.route(
      '/',
      createProjectRoomContinuityRoutes({
        receive: (c, next) => witnessHost.mirror.receive(c, next),
        status: (c, next) => witnessHost.mirror.status(c, next),
      }),
    );
    witnessStatus = async () => {
      const response = await fetch(
        `${origin}/api/home-authority/project-rooms/status`,
        { headers: { Authorization: `Bearer ${w.record.credential}` } },
      );
      expect(response.status).toBe(200);
      return response.json();
    };
    restartWitness = () => {
      witnessHost.close();
      witnessHost = start(w);
    };
    revokeWitness = (role) =>
      w.security.devicePairing.revokeDevice(
        role === 'source'
          ? descriptor.sourceDeviceId
          : descriptor.targetDeviceId,
        'operator-credential',
      );
  }
  for (const host of [a, b]) {
    prepareContinuityDirectory(dirname(host.path));
    writeFileSync(
      host.path,
      JSON.stringify({ ...config, witness, slug: host.project.slug }),
      { mode: 0o600 },
    );
  }

  let target = start(b);
  app.route(
    '/',
    createProjectRoomContinuityRoutes({
      receive: (c, next) => target.mirror.receive(c, next),
      status: (c, next) => target.mirror.status(c, next),
    }),
  );
  const denied = await fetch(
    `${targetOrigin}/api/home-authority/project-rooms/status`,
    { headers: { Authorization: `Bearer ${paired.credential}` } },
  );
  expect(denied.status).toBe(403);
  const status = async () => {
    const response = await fetch(
      `${targetOrigin}/api/home-authority/project-rooms/status`,
      { headers: { Authorization: `Bearer ${b.record.credential}` } },
    );
    expect(response.status).toBe(200);
    return response.json();
  };
  return {
    replay,
    witnessBodies,
    restartWitness,
    revokeWitness,
    witnessStatus,
    sourceHome: a.home,
    sourcePath: a.path,
    startSource: () => start(a),
    /** The original's Project goes away, as Delete does it. */
    deleteSourceProject: () => a.storage.deleteProject(a.project.slug),
    /** A new Project there with the same name and the same identity file. */
    async addSourceProjectAgain() {
      const project = await new ProjectService(
        a.storage,
        a.manifests,
      ).createProject({ name: a.project.slug, slug: a.project.slug });
      copyFileSync(
        join(b.home, 'projects', b.project.slug, 'manifest.json'),
        join(a.home, 'projects', a.project.slug, 'manifest.json'),
      );
      return { ...project, wasId: a.project.id };
    },
    sourceStationId: a.id,
    targetStationId: b.id,
    traffic,
    get target() {
      return target;
    },
    status,
    restartTarget: () => {
      target.close();
      target = start(b);
    },
    disable: () => {
      enabled = false;
    },
    revoke: () =>
      b.security.devicePairing.revokeDevice(
        paired.device.id,
        'operator-credential',
      ),
    advance: () => {
      now += 91_000;
    },
    interrupt: (mode: typeof failure) => {
      failure = mode;
    },
  };
}
