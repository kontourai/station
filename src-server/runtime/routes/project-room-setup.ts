import { randomBytes, randomUUID } from 'node:crypto';
import { lstatSync } from 'node:fs';
import {
  PAIRING_SCOPE_ACCESS_MANAGE,
  PAIRING_SCOPE_HOME_TRANSFER,
  pairingScopeIncludes,
} from '@kontourai/station-contracts/environment-security';
import type { ProjectMembershipScope as Scope } from '@kontourai/station-contracts/project-membership';
import { type Handler, Hono } from 'hono';
import { z } from 'zod/v3';
import { parseProjectPortableIdentity } from '../../domain/project-identity-record.js';
import { assertSafeLayoutPathSegment } from '../../domain/storage-adapter.js';
import { readBoundedRequestBody } from '../../security/bounded-request-body.js';
import { currentHomeTransferDevice } from '../../security/home-transfer-request.js';
import {
  getRuntimeAuthenticatedRequestPrincipal,
  isBoundLocalGrantMintedOperator,
} from '../../security/runtime-request-security.js';
import type { PeerCredentialStore } from '../../services/peers/peer-credential-store.js';
import { unavailable } from '../../services/projects/project-room-mirror-journal.js';
import { ProjectRoomRefusal } from '../../services/projects/project-room-store.js';
import {
  createPersonalRuntimeRequestGuard,
  isHostedTenantExecutionRequired,
} from '../bootstrap/runtime-tenant-context.js';
import {
  type createProjectRoomContinuity,
  createProjectRoomContinuityRoutes,
} from './project-room-continuity.js';
import { createRoomCopyRuntime } from './project-room-copy-runtime.js';
import {
  type Deployment,
  mirrorOrigin,
  readMirrorDeployment,
} from './project-room-mirror-transport.js';
import {
  installMirrorSetup,
  mirrorSetupPath,
} from './project-room-setup-storage.js';
import {
  exchangeInput,
  roomSetupExchange,
  setupChannel,
} from './project-room-setup-transport.js';

type Mirror = ReturnType<typeof createRoomCopyRuntime>;
type Dependencies = Omit<
  Parameters<typeof createProjectRoomContinuity>[0],
  'path' | 'peers'
> & {
  peers: Pick<PeerCredentialStore, 'list' | 'get'>;
  generation: () => number;
};
const id = z.string().min(1).max(256);
const action = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('allow'), deviceId: id }).strict(),
  z.object({ kind: z.literal('cancel') }).strict(),
  z.object({ kind: z.literal('check'), peerId: id }).strict(),
  z.object({ kind: z.literal('start'), ticket: z.string().uuid() }).strict(),
  z.object({ kind: z.literal('move'), ticket: z.string().uuid() }).strict(),
]);
async function body(request: Request) {
  const read = await readBoundedRequestBody(request, 8192);
  if (read.status !== 'ok') unavailable();
  return JSON.parse(read.body) as unknown;
}
const allowed = (scope: string) =>
  pairingScopeIncludes(scope, PAIRING_SCOPE_HOME_TRANSFER);
const same = (a: Scope, b: Scope) =>
  a.localProjectId === b.localProjectId &&
  a.portableProjectId === b.portableProjectId &&
  a.localProjectSlug === b.localProjectSlug &&
  a.stationId === b.stationId;
const lifetime = 300_000;

export function createRoomStandbySetup(deps: Dependencies) {
  const {
    security,
    peers,
    home,
    rooms,
    fetcher = fetch,
    now = Date.now,
  } = deps;
  const stationId = security.devicePairing.environmentId();
  const personal = createPersonalRuntimeRequestGuard();
  let closed = false;
  let mirror: Mirror | undefined;
  let config: Deployment | undefined;
  let moveReview:
    | { ticket: string; generation: number; expiresAt: number }
    | undefined;
  let permit:
    | {
        scope: Scope;
        deviceId: string;
        token: string;
        expiresAt: number;
        generation: number;
      }
    | undefined;
  let review:
    | {
        scope: Scope;
        config: Deployment;
        ticket: string;
        expiresAt: number;
        generation: number;
        permit: string;
        channel: ReturnType<typeof setupChannel>;
      }
    | undefined;
  function enabled() {
    return (
      !closed &&
      !isHostedTenantExecutionRequired() &&
      security.devicePairing.environmentId() === stationId &&
      deps.preview.select({ enabled: () => true, disabled: () => false })
    );
  }
  function operator(request: Request) {
    const principal = getRuntimeAuthenticatedRequestPrincipal(request);
    if (
      !enabled() ||
      request.signal.aborted ||
      !personal(request) ||
      !principal
    )
      return false;
    if (principal.authority === 'operator-credential')
      return security.verifyOperatorCredential(principal.credential);
    return (
      principal.authority === 'device-credential' &&
      isBoundLocalGrantMintedOperator(request) &&
      security.devicePairing.isLocalGrantMintedCredential(
        principal.credential,
      ) &&
      pairingScopeIncludes(
        security.resolveGrantedScope(principal.credential) ?? '',
        PAIRING_SCOPE_ACCESS_MANAGE,
      )
    );
  }
  function devices() {
    return security.devicePairing
      .listDevices()
      .filter((d) => d.revokedAt === null && !d.suspended && allowed(d.scope))
      .map((d) => ({ id: d.id, name: d.name }));
  }
  function open(path: string) {
    const stored = readMirrorDeployment(home, path);
    if (!('slug' in stored) || stored.witness || !stored.manualMove)
      unavailable();
    const instance = createRoomCopyRuntime(deps, stored, {
      enabled,
      operator,
      personal,
      generation: deps.generation,
      currentDevice: () => devices().some((d) => d.id === stored.deviceId),
    });
    config = stored;
    mirror = instance;
    permit = undefined;
    review = undefined;
  }
  // An unreadable or unsafe sibling must not prevent the whole Station
  // from starting. Keep enrollment closed. Durable room fences still apply.
  let unavailableSetup = false;
  try {
    const path = mirrorSetupPath(home);
    if (lstatSync(path, { throwIfNoEntry: false })) open(path);
  } catch {
    unavailableSetup = true;
  }
  function install(next: Deployment, check: () => void) {
    check();
    open(
      installMirrorSetup(home, next, () => {
        check();
        return !mirror;
      }),
    );
  }
  async function within<T>(
    slug: string,
    projectId: string,
    run: (scope: Scope) => Promise<T>,
  ) {
    assertSafeLayoutPathSegment('project slug', slug);
    const revision = deps.storage.projectRevision(slug);
    if (!revision.withCurrentRead) unavailable();
    const result = await revision.withCurrentRead(async (project) => {
      if (project.id !== projectId) unavailable();
      const portableProjectId = parseProjectPortableIdentity(
        deps.manifests.readRecord(slug),
      ).id;
      try {
        const value = await run({
          localProjectId: project.id,
          localProjectSlug: slug,
          stationId,
          portableProjectId,
        });
        return { ok: true as const, value };
      } catch (error) {
        // Preserve actionable room refusals across the storage boundary.
        if (error instanceof ProjectRoomRefusal)
          return { ok: false as const, error };
        throw error;
      }
    });
    if (!result.ok) throw result.error;
    return result.value;
  }
  function currentPermit() {
    if (
      permit &&
      (permit.expiresAt <= now() ||
        permit.generation !== deps.generation() ||
        !devices().some((d) => d.id === permit?.deviceId))
    )
      permit = undefined;
    return permit;
  }
  function view(scope: Scope) {
    if (config && mirror) {
      const source = config.transfer.sourceStationId === stationId;
      if (
        config.slug !== scope.localProjectSlug ||
        scope.portableProjectId !== config.transfer.portableProjectId ||
        scope.localProjectId !==
          (source
            ? config.transfer.sourceLocalProjectId
            : config.transfer.targetLocalProjectId)
      )
        return null;
      const status = mirror.progress();
      const peer = source ? peers.get(config.transfer.targetStationId) : null;
      const name = source
        ? peer?.label || config.targetOrigin
        : (devices().find((d) => d.id === config?.deviceId)?.name ??
          'Source Station');
      const phase = status.failed
        ? 'interrupted'
        : status.phase === 'copying' || !status.phase
          ? 'waiting'
          : status.phase;
      const canMove = source && (phase === 'ready' || phase === 'behind');
      if (
        canMove &&
        (!moveReview ||
          moveReview.generation !== deps.generation() ||
          moveReview.expiresAt <= now())
      ) {
        moveReview = {
          ticket: randomUUID(),
          generation: deps.generation(),
          expiresAt: now() + lifetime,
        };
      }
      return {
        phase,
        role: source ? 'source' : 'standby',
        name,
        version: status.version,
        updatedAt: status.updatedAt,
        ...(canMove ? { moveTicket: moveReview?.ticket } : {}),
      };
    }
    const approval = currentPermit();
    if (approval) {
      if (!same(approval.scope, scope)) return null;
      return {
        phase: 'allowing',
        name: devices().find((d) => d.id === approval.deviceId)?.name,
        expiresAt: approval.expiresAt,
      };
    }
    return {
      phase: 'choose',
      peers: peers
        .list()
        .filter(
          (p) =>
            p.environmentId !== stationId &&
            allowed(p.scope) &&
            mirrorOrigin.safeParse(p.apiBase).success,
        )
        .map((p) => ({ id: p.environmentId, name: p.label || p.apiBase })),
      devices: devices(),
    };
  }
  const local: Handler = async (c) => {
    const req = c.req.raw;
    c.header('Cache-Control', 'private, no-store');
    if (!operator(req)) return c.body(null, 404);
    if (unavailableSetup) return c.body(null, 503);
    const generation = deps.generation();
    function current() {
      if (!operator(req) || generation !== deps.generation()) unavailable();
    }
    try {
      const input =
        req.method === 'GET' ? undefined : action.parse(await body(req));
      const slug = c.req.param('slug')!,
        projectId = c.req.param('projectId')!;
      // Release the Project lock before checking a remote copy. Any new
      // message invalidates the digest checked inside the seal transaction.
      if (input?.kind === 'move') {
        const scope = await within(slug, projectId, async (value) => value);
        const approved = moveReview;
        const active = mirror;
        const check = () => {
          current();
          if (
            !approved ||
            !active ||
            active !== mirror ||
            moveReview !== approved ||
            input.ticket !== approved.ticket ||
            approved.generation !== generation ||
            approved.expiresAt <= now() ||
            !config ||
            config.transfer.sourceStationId !== scope.stationId ||
            config.slug !== scope.localProjectSlug ||
            config.transfer.sourceLocalProjectId !== scope.localProjectId ||
            config.transfer.portableProjectId !== scope.portableProjectId
          )
            unavailable();
        };
        check();
        if (!active) unavailable();
        try {
          await active.move(check);
        } finally {
          if (approved === moveReview) moveReview = undefined;
        }
        current();
        return c.json({ success: true, data: view(scope) });
      }
      if (input?.kind === 'check' || input?.kind === 'start') {
        const scope = await within(slug, projectId, async (value) => value);
        current();
        if (mirror || currentPermit()) unavailable();
        if (input.kind === 'check') {
          const peer = peers.get(input.peerId);
          if (!peer || input.peerId === stationId) unavailable();
          const channel = setupChannel(
            peers,
            fetcher,
            input.peerId,
            peer.apiBase,
          );
          const operationId = randomUUID();
          const requestedAt = now();
          const target = await channel.check(
            scope.portableProjectId,
            operationId,
            current,
          );
          if (target.phase !== 'allowed' || mirror || currentPermit())
            unavailable();
          const transfer = {
            operationId,
            sourceStationId: stationId,
            targetStationId: peer.environmentId,
            sourceLocalProjectId: scope.localProjectId,
            targetLocalProjectId: target.projectId,
            portableProjectId: scope.portableProjectId,
          };
          const data = await within(slug, projectId, async (live) => {
            current();
            channel.requirePeer();
            if (
              !same(live, scope) ||
              mirror ||
              currentPermit() ||
              requestedAt + target.remainingMs <= now()
            )
              unavailable();
            rooms.exportReplica(scope, transfer, current);
            review = {
              scope,
              config: {
                slug: scope.localProjectSlug,
                targetSlug: target.slug,
                manualMove: true,
                setupPeerFingerprint: channel.fingerprint,
                transfer,
                targetOrigin: peer.apiBase,
                deviceId: target.deviceId,
                secret: randomBytes(32).toString('hex'),
              },
              permit: target.permit,
              ticket: randomUUID(),
              channel,
              // Bound review by the actual receiving window without relying
              // on wall clocks on different hosts agreeing with each other.
              expiresAt: requestedAt + target.remainingMs,
              generation,
            };
            return {
              phase: 'review',
              name: peer.label || peer.apiBase,
              ticket: review.ticket,
              expiresAt: review.expiresAt,
            };
          });
          current();
          return c.json({ success: true, data });
        }
        const selected = review;
        if (
          !selected ||
          input.ticket !== selected.ticket ||
          !same(scope, selected.scope)
        )
          unavailable();
        const check = () => {
          current();
          if (
            review !== selected ||
            mirror ||
            permit ||
            generation !== selected.generation ||
            selected.expiresAt <= now()
          )
            unavailable();
          selected.channel.requirePeer();
        };
        check();
        const next = selected.config;
        const target = await selected.channel.check(
          scope.portableProjectId,
          next.transfer.operationId,
          check,
        );
        if (
          target.phase !== 'allowed' ||
          target.permit !== selected.permit ||
          target.deviceId !== next.deviceId ||
          target.projectId !== next.transfer.targetLocalProjectId ||
          target.slug !== next.targetSlug
        )
          unavailable();
        const data = await within(slug, projectId, async (live) => {
          check();
          if (!same(live, scope)) unavailable();
          rooms.exportReplica(scope, next.transfer, check);
          install(next, check);
          return view(scope);
        });
        current();
        return c.json({ success: true, data });
      }
      const response = await within(slug, projectId, async (scope) => {
        current();
        if (!input || mirror) return { data: view(scope) };
        const pending = currentPermit();
        if (input.kind === 'cancel') {
          if (pending && same(pending.scope, scope)) permit = undefined;
          return { data: view(scope) };
        }
        if (pending || input.kind !== 'allow') unavailable();

        if (
          rooms.lookupRoom(scope) ||
          !devices().some((d) => d.id === input.deviceId)
        )
          unavailable();
        review = undefined;
        permit = {
          scope,
          deviceId: input.deviceId,
          token: randomUUID(),
          expiresAt: now() + lifetime,
          generation,
        };
        return { data: view(scope) };
      });
      current();
      if (!response.data) return c.body(null, 404);
      return c.json({ success: true, data: response.data });
    } catch (error) {
      if (error instanceof ProjectRoomRefusal && operator(req)) {
        const code =
          error.code === 'files_unavailable'
            ? 'room_standby_files'
            : error.code === 'capacity'
              ? 'room_standby_capacity'
              : error.code === 'conflict'
                ? 'room_standby_conflict'
                : undefined;
        if (code)
          return c.json(
            {
              success: false,
              code,
              error: 'This room is not ready to mirror.',
            },
            409,
          );
      }
      return c.body(null, 409);
    }
  };
  const exchange: Handler = async (c) => {
    const request = c.req.raw;
    c.header('Cache-Control', 'no-store');
    const device = currentHomeTransferDevice(request, security);
    const generation = deps.generation();
    const current = () => {
      if (
        !enabled() ||
        !device ||
        generation !== deps.generation() ||
        request.signal.aborted ||
        !personal(request) ||
        currentHomeTransferDevice(request, security)?.id !== device.id
      )
        unavailable();
    };
    if (!device || !enabled() || !personal(request)) return c.body(null, 403);
    if (unavailableSetup) return c.body(null, 503);
    try {
      const input = exchangeInput.parse(await body(request));
      current();
      const identity = { nonce: input.nonce, deviceId: device.id };
      if (config) {
        const { transfer } = config;
        if (
          input.kind !== 'check' ||
          config.deviceId !== device.id ||
          input.targetStationId !== stationId ||
          transfer.targetStationId !== stationId ||
          input.portableProjectId !== transfer.portableProjectId ||
          input.operationId !== transfer.operationId
        )
          unavailable();
        return c.json({
          ...identity,
          phase: 'installed',
          slug: config.slug,
          projectId: transfer.targetLocalProjectId,
          operationId: transfer.operationId,
        });
      }
      const grant = currentPermit();
      if (!grant || grant.deviceId !== device.id) unavailable();
      const answer = await within(
        grant.scope.localProjectSlug,
        grant.scope.localProjectId,
        async (scope) => {
          const check = () => {
            current();
            if (
              currentPermit() !== grant ||
              mirror ||
              !same(grant.scope, scope) ||
              rooms.lookupRoom(scope)
            )
              unavailable();
          };
          check();
          const identifiers = {
            ...identity,
            slug: scope.localProjectSlug,
            projectId: scope.localProjectId,
          };
          if (input.kind === 'check') {
            if (
              input.targetStationId !== stationId ||
              input.portableProjectId !== scope.portableProjectId
            )
              unavailable();
            return {
              ...identifiers,
              phase: 'allowed',
              permit: grant.token,
              remainingMs: grant.expiresAt - now(),
              operationId: input.operationId,
            };
          }
          const { transfer } = input;
          if (
            input.permit !== grant.token ||
            transfer.targetStationId !== stationId ||
            transfer.sourceStationId === stationId ||
            transfer.targetLocalProjectId !== scope.localProjectId ||
            transfer.portableProjectId !== scope.portableProjectId
          )
            unavailable();
          install(
            {
              slug: scope.localProjectSlug,
              transfer,
              manualMove: true,
              secret: input.secret,
              targetOrigin: input.targetOrigin,
              deviceId: device.id,
            },
            check,
          );
          return {
            ...identifiers,
            phase: 'installed',
            operationId: transfer.operationId,
          };
        },
      );
      current();
      return c.json(answer);
    } catch {
      return c.body(null, 409);
    }
  };
  async function write<T>(
    scope: Scope,
    current: () => void,
    operation: () => T,
  ): Promise<T> {
    // Reserve the unopened room for this enrollment even in another operator tab.
    const pending = permit && enabled() ? currentPermit() : undefined;
    if (
      (pending && same(pending.scope, scope)) ||
      (config?.transfer.targetStationId === stationId &&
        config.transfer.targetLocalProjectId === scope.localProjectId &&
        mirror?.progress().phase !== 'active')
    )
      throw new ProjectRoomRefusal('writer_unavailable');
    // Never contact a peer on a write. The store's durable seal rejects
    // stale writers even if this optional setup layer is absent on restart.
    current();
    return operation();
  }
  return {
    local,
    exchange,
    getMirror: () => mirror,
    write,
    follow: (scope: Scope) => mirror?.follow(scope),
    close() {
      closed = true;
      mirror?.close();
    },
    tick: async () => mirror?.tick(),
  };
}

export function createRoomStandbyRoutes(
  setup: ReturnType<typeof createRoomStandbySetup>,
) {
  const { local, exchange, getMirror } = setup;
  const app = new Hono();
  app.get('/api/home-authority/project-rooms/setup/:slug/:projectId', local);
  app.post('/api/home-authority/project-rooms/setup/:slug/:projectId', local);
  app.post(roomSetupExchange, exchange);
  app.route(
    '/',
    createProjectRoomContinuityRoutes({
      receive: (c, next) => {
        const mirror = getMirror();
        return mirror ? mirror.receive(c, next) : c.body(null, 404);
      },
      status: (c, next) => {
        const mirror = getMirror();
        return mirror ? mirror.status(c, next) : c.body(null, 404);
      },
    }),
  );
  return app;
}
