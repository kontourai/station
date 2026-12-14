import {
  PAIRING_SCOPE_HOME_TRANSFER,
  pairingScopeIncludes,
} from '@kontourai/station-contracts/environment-security';
import type { ProjectMembershipScope as Scope } from '@kontourai/station-contracts/project-membership';
import { type Handler, Hono } from 'hono';
import { parseProjectPortableIdentity } from '../../domain/project-identity-record.js';
import type { IStorageAdapter } from '../../domain/storage-adapter.js';
import { currentHomeTransferDevice } from '../../security/home-transfer-request.js';
import { getRuntimeAuthenticatedRequestPrincipal } from '../../security/runtime-request-security.js';
import type { FeaturePreviewSelector } from '../../services/feature-previews/feature-preview-registry.js';
import type { PeerCredentialStore } from '../../services/peers/peer-credential-store.js';
import type { ProjectManifestStore } from '../../services/projects/project-manifest-store.js';
import {
  createRoomSource,
  createRoomStandby,
} from '../../services/projects/project-room-continuity.js';
import {
  createMirrorJournal,
  createWitnessJournal,
  unavailable,
} from '../../services/projects/project-room-mirror-journal.js';
import { applyWitnessCommand } from '../../services/projects/project-room-mirror-witness.js';
import {
  ProjectRoomRefusal,
  type ProjectRoomStore,
} from '../../services/projects/project-room-store.js';
import type { EnvironmentSecurityService } from '../../services/ssh/environment-security-service.js';
import {
  createPersonalRuntimeRequestGuard,
  isHostedTenantExecutionRequired,
} from '../bootstrap/runtime-tenant-context.js';
import {
  createMirrorTransport,
  createWitnessTransport,
  MIRROR_ENDPOINT,
  readMirrorDeployment,
} from './project-room-mirror-transport.js';

export function createProjectRoomContinuity(deps: {
  home: string;
  path: string;
  security: EnvironmentSecurityService;
  storage: IStorageAdapter;
  manifests: Pick<ProjectManifestStore, 'readRecord'>;
  rooms: ProjectRoomStore;
  peers: Pick<PeerCredentialStore, 'get'>;
  preview: FeaturePreviewSelector;
  now?: () => number;
  fetcher?: typeof fetch;
  beforePrepare?: (current: () => void) => Promise<void>;
}) {
  const { home, path, security, rooms, preview, now = Date.now } = deps;
  const config = readMirrorDeployment(home, path);
  const { transfer } = config;
  const stationId = security.devicePairing.environmentId();
  let closed = false;
  const personal = createPersonalRuntimeRequestGuard();
  const enabled = () =>
    !closed &&
    security.devicePairing.environmentId() === stationId &&
    !isHostedTenantExecutionRequired() &&
    preview.select({ enabled: () => true, disabled: () => false });
  const operator = (request: Request) => {
    const principal = getRuntimeAuthenticatedRequestPrincipal(request);
    return (
      personal(request) &&
      principal?.authority === 'operator-credential' &&
      security.verifyOperatorCredential(principal.credential)
    );
  };
  const fetcher = deps.fetcher ?? fetch;
  if (!('slug' in config)) {
    const { witness } = config;
    if (witness.stationId !== stationId) unavailable();
    const { journal, secret } = createWitnessJournal(
      path,
      JSON.stringify(config),
    );
    const channel = (source: boolean) =>
      createWitnessTransport(
        transfer,
        { ...witness, secret },
        source,
        deps.peers,
        fetcher,
      );
    const source = channel(true);
    const target = channel(false);
    const receive: Handler = async (c) => {
      c.header('Cache-Control', 'no-store');
      if (!enabled()) return c.body(null, 404);
      const request = c.req.raw;
      const device = currentHomeTransferDevice(request, security)?.id;
      if (
        !personal(request) ||
        (device !== witness.sourceDeviceId && device !== witness.targetDeviceId)
      )
        return c.body(null, 403);
      try {
        const fromSource = device === witness.sourceDeviceId;
        const { command, acknowledgement } = await (fromSource
          ? source
          : target
        ).decode(request);
        if (
          !enabled() ||
          request.signal.aborted ||
          !personal(request) ||
          currentHomeTransferDevice(request, security)?.id !== device ||
          (command.kind !== 'probe' &&
            (command.kind === 'promote') === fromSource)
        )
          unavailable();
        applyWitnessCommand(journal, command, now());
        c.header('X-Station-Mirror', acknowledgement);
        return c.body(null, 204);
      } catch {
        return c.body(null, 409);
      }
    };
    const status: Handler = (c) => {
      c.header('Cache-Control', 'no-store');
      if (!operator(c.req.raw)) return c.body(null, 403);
      if (!enabled()) return c.body(null, 404);
      try {
        const state = journal.read();
        return c.json({
          role: 'witness',
          phase: state?.phase ?? 'waiting',
          version: state?.version ?? 0,
          updatedAt: state?.updated ?? null,
        });
      } catch {
        return c.body(null, 409);
      }
    };
    return {
      receive,
      status,
      follow: undefined,
      progress: undefined,
      async tick() {},
      async write<T>(_scope: Scope, _check: () => void, operation: () => T) {
        return operation();
      },
      close() {
        if (closed) return;
        closed = true;
        journal.close();
      },
    };
  }
  const { slug, deviceId } = config;
  const source = stationId === transfer.sourceStationId;
  if (!source && stationId !== transfer.targetStationId) unavailable();
  const localProjectId = source
    ? transfer.sourceLocalProjectId
    : transfer.targetLocalProjectId;
  const transport = createMirrorTransport(config, deps.peers, fetcher);
  const journal = createMirrorJournal(home, localProjectId, transport.binding);
  const witness = config.witness
    ? createWitnessTransport(
        transfer,
        config.witness,
        source,
        deps.peers,
        fetcher,
      ).send
    : undefined;
  const common = { rooms, journal, transfer, now, witness };
  const sender = source
    ? createRoomSource({ ...common, send: transport.send })
    : undefined;
  const standby = source ? undefined : createRoomStandby(common);
  let running = false;
  let lastAttemptFailed = false;
  function current() {
    if (!enabled()) unavailable();
    if (
      standby &&
      !security.devicePairing
        .listDevices()
        .some(
          (device) =>
            device.id === deviceId &&
            device.revokedAt === null &&
            !device.suspended &&
            pairingScopeIncludes(device.scope, PAIRING_SCOPE_HOME_TRANSFER),
        )
    )
      unavailable();
  }
  async function admitted(operation: (scope: Scope) => Promise<void>) {
    current();
    const revision = deps.storage.projectRevision(slug);
    if (!revision.withCurrentRead) unavailable();
    await revision.withCurrentRead(async (project) => {
      current();
      const identity = parseProjectPortableIdentity(
        deps.manifests.readRecord(slug),
      );
      if (
        project.id !== localProjectId ||
        identity.id !== transfer.portableProjectId
      )
        unavailable();
      await operation({
        stationId,
        localProjectId,
        localProjectSlug: slug,
        portableProjectId: identity.id,
      });
    });
  }
  const receive: Handler = async (c) => {
    const request = c.req.raw;
    c.header('Cache-Control', 'no-store');
    if (!standby || !enabled()) return c.body(null, 404);
    const check = () => {
      current();
      if (
        request.signal.aborted ||
        !personal(request) ||
        currentHomeTransferDevice(request, security)?.id !== deviceId
      )
        unavailable();
    };
    try {
      check();
      const { command, acknowledgement } = await transport.decode(request);
      await admitted(async (scope) => standby.receive(scope, command, check));
      check();
      c.header('X-Station-Mirror', acknowledgement);
      return c.body(null, 204);
    } catch {
      return c.body(null, 409);
    }
  };
  const status: Handler = (c) => {
    c.header('Cache-Control', 'no-store');
    const request = c.req.raw;
    if (!operator(request)) return c.body(null, 403);
    if (!enabled()) return c.body(null, 404);
    try {
      const state = journal.read();
      return c.json({
        slug,
        role: source ? 'source' : 'standby',
        ...(witness
          ? {
              witnessed: true,
              ...(source
                ? { standbyVersion: state?.standbyVersion ?? null }
                : {}),
            }
          : {}),
        phase: state?.phase ?? 'waiting',
        version: state?.version ?? 0,
        updatedAt: state?.updated ?? null,
        lastAttemptFailed,
      });
    } catch {
      return c.body(null, 409);
    }
  };
  async function tick() {
    if (running || !enabled()) return;
    running = true;
    try {
      await admitted(async (scope) => {
        if (sender && deps.beforePrepare && !journal.read()) {
          rooms.exportReplica(scope, transfer, current);
          await deps.beforePrepare(current);
          current();
          journal.requireState(undefined);
        }
        if (sender) await sender.tick(scope, current);
        else await standby?.tick(scope, current);
      });
      lastAttemptFailed = false;
    } catch {
      lastAttemptFailed = true;
      unavailable();
    } finally {
      running = false;
    }
  }
  const timer = setInterval(() => {
    void tick().catch(() => {});
  }, 10_000);
  timer.unref();
  async function write<T>(
    scope: Scope,
    check: () => void,
    operation: () => T,
  ): Promise<T> {
    if (!sender || scope.localProjectId !== localProjectId || !journal.read())
      return operation();
    const assertCurrent = () => {
      current();
      check();
      if (
        scope.stationId !== stationId ||
        scope.portableProjectId !== transfer.portableProjectId
      )
        unavailable();
    };
    try {
      assertCurrent();
      const result = await sender.write(scope, assertCurrent, operation);
      lastAttemptFailed = false;
      return result;
    } catch (error) {
      lastAttemptFailed = true;
      if (error instanceof ProjectRoomRefusal) throw error;
      unavailable();
    }
  }
  return {
    receive,
    status,
    progress() {
      const state = journal.read();
      return {
        phase: state?.phase,
        version: state?.version ?? 0,
        failed: lastAttemptFailed,
      };
    },
    follow(scope: Scope) {
      if (
        !enabled() ||
        scope.stationId !== stationId ||
        scope.localProjectId !== localProjectId ||
        scope.portableProjectId !== transfer.portableProjectId ||
        scope.localProjectSlug !== slug
      )
        return;
      try {
        current();
        const state = journal.read();
        if (
          !state ||
          (source
            ? state.phase === 'arming' ||
              rooms.readReplicaProtection(scope, current)?.operationId !==
                transfer.operationId
            : state.phase !== 'active' ||
              rooms.readReplicaActivation(scope, transfer, current) !==
                state.digest)
        )
          return;
        return {
          operationId: transfer.operationId,
          sourceStationId: transfer.sourceStationId,
          targetStationId: transfer.targetStationId,
          targetLocalProjectId: transfer.targetLocalProjectId,
          targetSlug: source ? (config.targetSlug ?? slug) : slug,
          version: state.version,
          role: source ? ('source' as const) : ('active' as const),
        };
      } catch {
        return;
      }
    },
    tick,
    write,
    close() {
      if (closed) return;
      closed = true;
      clearInterval(timer);
      journal.close();
    },
  };
}

export function createProjectRoomContinuityRoutes(
  mirror: Pick<
    ReturnType<typeof createProjectRoomContinuity>,
    'receive' | 'status'
  >,
) {
  const app = new Hono();
  app.post(MIRROR_ENDPOINT, mirror.receive);
  app.get('/api/home-authority/project-rooms/status', mirror.status);
  return app;
}
