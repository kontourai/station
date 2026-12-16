import type { ProjectMembershipScope as Scope } from '@kontourai/station-contracts/project-membership';
import type { Handler } from 'hono';
import { parseProjectPortableIdentity } from '../../domain/project-identity-record.js';
import { currentHomeTransferDevice } from '../../security/home-transfer-request.js';
import { createRoomCopy } from '../../services/projects/project-room-copy.js';
import {
  createMirrorJournal,
  unavailable,
} from '../../services/projects/project-room-mirror-journal.js';
import type { createProjectRoomContinuity } from './project-room-continuity.js';
import {
  createCopyTransport,
  type Deployment,
} from './project-room-mirror-transport.js';
import { setupChannel } from './project-room-setup-transport.js';

interface Access {
  enabled(): boolean;
  operator(request: Request): boolean;
  personal(request: Request): boolean;
  currentDevice(): boolean;
  generation(): number;
}

// A paired copy has no vote in local writes. In particular, a slow or sleeping
// destination must never hold the source Project lock while we wait for HTTP.
export function createRoomCopyRuntime(
  deps: Omit<Parameters<typeof createProjectRoomContinuity>[0], 'path'>,
  config: Deployment,
  access: Access,
) {
  const {
    home,
    rooms,
    storage,
    manifests,
    security,
    peers,
    fetcher = fetch,
    now = Date.now,
  } = deps;
  const { transfer, slug, deviceId } = config;
  const stationId = security.devicePairing.environmentId();
  const source = stationId === transfer.sourceStationId;
  if (!source && stationId !== transfer.targetStationId) unavailable();
  const localProjectId = source
    ? transfer.sourceLocalProjectId
    : transfer.targetLocalProjectId;
  const scope = {
    stationId,
    localProjectId,
    localProjectSlug: slug,
    portableProjectId: transfer.portableProjectId,
  };
  const transport = createCopyTransport(config, peers, fetcher);
  const journal = createMirrorJournal(home, localProjectId, transport.binding);
  const copy = createRoomCopy({
    rooms,
    journal,
    transfer,
    now,
    send: source ? transport.send : undefined,
  });
  let running = false,
    closed = false,
    failed = false;
  function guard() {
    const generation = access.generation();
    return () => {
      if (
        closed ||
        !access.enabled() ||
        access.generation() !== generation ||
        (!source && !access.currentDevice()) ||
        storage.getProject(slug).id !== localProjectId ||
        parseProjectPortableIdentity(manifests.readRecord(slug)).id !==
          scope.portableProjectId
      )
        unavailable();
    };
  }
  function progress() {
    const state = journal.read();
    const final =
      state?.phase === 'moved' ||
      state?.phase === 'active' ||
      state?.phase === 'moving';
    const behind =
      source &&
      state?.phase === 'ready' &&
      !failed &&
      copy.behind(scope, guard());
    return {
      phase: behind ? 'behind' : state?.phase,
      version:
        state?.phase === 'copying'
          ? (state.standbyVersion ?? 0)
          : (state?.version ?? 0),
      updatedAt: state?.updated || null,
      failed: !final && failed,
    };
  }
  const status: Handler = (c) => {
    c.header('Cache-Control', 'no-store');
    if (!access.operator(c.req.raw)) return c.body(null, 403);
    try {
      const state = progress();
      return c.json({
        slug,
        manualMove: true,
        role: source ? 'source' : 'standby',
        phase: state.phase ?? 'waiting',
        version: state.version,
        updatedAt: state.updatedAt,
        lastAttemptFailed: state.failed,
      });
    } catch {
      return c.body(null, 409);
    }
  };
  const receive: Handler = async (c) => {
    c.header('Cache-Control', 'no-store');
    if (source || !access.enabled()) return c.body(null, 404);
    const request = c.req.raw;
    const current = guard();
    const check = () => {
      current();
      if (
        request.signal.aborted ||
        !access.personal(request) ||
        currentHomeTransferDevice(request, security)?.id !== deviceId
      )
        unavailable();
    };
    try {
      check();
      const { command, acknowledgement } = await transport.decode(request);
      check();
      const revision = storage.projectRevision(slug);
      if (!revision.withCurrentRead) unavailable();
      await revision.withCurrentRead(async (project) => {
        if (project.id !== localProjectId) unavailable();
        check();
        await copy.receive(scope, command, check);
      });
      check();
      c.header('X-Station-Mirror', acknowledgement);
      return c.body(null, 204);
    } catch {
      return c.body(null, 409);
    }
  };
  async function run(move?: () => void) {
    if (running || closed || !access.enabled()) {
      if (move) unavailable();
      return;
    }
    running = true;
    const check = guard();
    const current = () => {
      check();
      move?.();
    };
    try {
      current();
      if (source && !journal.read()) {
        if (move) unavailable();
        rooms.exportReplica(scope, transfer, current);
        await setupChannel(
          peers,
          fetcher,
          transfer.targetStationId,
          config.targetOrigin,
        ).enroll(config, current);
        current();
        journal.requireState(undefined);
      }
      if (move) {
        if (!source) unavailable();
        await copy.move(scope, current);
      } else await copy.tick(scope, current);
      failed = false;
    } catch (error) {
      failed = true;
      throw error;
    } finally {
      running = false;
    }
  }
  const timer = setInterval(() => {
    void run().catch(() => {});
  }, 10_000);
  timer.unref();
  function follow(candidate: Scope) {
    if (
      candidate.stationId !== stationId ||
      candidate.localProjectId !== localProjectId ||
      candidate.localProjectSlug !== slug ||
      candidate.portableProjectId !== scope.portableProjectId
    )
      return;
    try {
      const current = guard();
      current();
      const state = journal.read();
      if (
        !state ||
        (!source &&
          (state.phase !== 'active' ||
            rooms.readReplicaActivation(scope, transfer, current) !==
              state.digest))
      )
        return;
      return {
        operationId: transfer.operationId,
        sourceStationId: transfer.sourceStationId,
        targetStationId: transfer.targetStationId,
        targetLocalProjectId: transfer.targetLocalProjectId,
        targetSlug: source ? (config.targetSlug ?? slug) : slug,
        version:
          state.phase === 'copying'
            ? (state.standbyVersion ?? 0)
            : state.version,
        manualMove: true as const,
        role: source ? ('source' as const) : ('active' as const),
      };
    } catch {
      return;
    }
  }
  return {
    receive,
    status,
    progress,
    follow,
    tick: () => run(),
    move: (current: () => void) => run(current),
    close() {
      if (closed) return;
      closed = true;
      clearInterval(timer);
      journal.close();
    },
  };
}
