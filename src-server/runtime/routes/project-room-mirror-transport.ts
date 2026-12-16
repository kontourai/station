import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, relative, sep } from 'node:path';
import {
  PAIRING_SCOPE_HOME_TRANSFER,
  PUBLIC_STATION_HANDSHAKE_PATH,
  pairingScopeIncludes,
  parsePublicStationHandshake,
  STATION_COMPAT_PROTOCOL_VERSION,
} from '@kontourai/station-contracts/environment-security';
import { z } from 'zod/v3';
import { readBoundedRequestBody } from '../../security/bounded-request-body.js';
import { homeTransferPeerFingerprint } from '../../services/orchestration/home-transfer-room-binding.js';
import type { PeerCredentialStore } from '../../services/peers/peer-credential-store.js';
import {
  mirrorCommand,
  roomTransfer,
} from '../../services/projects/project-room-continuity.js';
import { copyCommand } from '../../services/projects/project-room-copy.js';
import { unavailable } from '../../services/projects/project-room-mirror-journal.js';
import { witnessCommand } from '../../services/projects/project-room-mirror-witness.js';
import { assertPrivateDirectory } from '../../utils/private-sqlite.js';

export const MIRROR_ENDPOINT = '/api/home-authority/project-rooms/mirror';
const secret = z.string().regex(/^[a-f0-9]{64}$/);
const id = z.string().min(1).max(256);
export const mirrorOrigin = z
  .string()
  .url()
  .refine((value) => {
    const url = new URL(value);
    return (
      url.origin === value &&
      (url.protocol === 'https:' ||
        (url.protocol === 'http:' &&
          ['127.0.0.1', '[::1]'].includes(url.hostname)))
    );
  });
const witness = z
  .object({
    stationId: id,
    sourceDeviceId: id,
    targetDeviceId: id,
    origin: mirrorOrigin,
  })
  .strict();
const declaration = z
  .object({
    transfer: roomTransfer,
    slug: z.string().min(1).max(256),
    manualMove: z.literal(true).optional(),
    setupPeerFingerprint: secret.optional(),
    targetSlug: z.string().min(1).max(256).optional(),
    deviceId: z.string().min(1).max(256),
    targetOrigin: mirrorOrigin,
    secret,
    witness: witness.extend({ secret }).optional(),
  })
  .strict();
export type Deployment = z.infer<typeof declaration>;
const deployment = z.union([
  declaration,
  z.object({ transfer: roomTransfer, witness }).strict(),
]);
type Witness = Required<Deployment>['witness'];

export function readMirrorDeployment(home: string, path: string) {
  try {
    const filename = realpathSync(path);
    const location = relative(realpathSync(home), filename);
    if (
      process.platform === 'win32' ||
      !isAbsolute(path) ||
      !location.startsWith(`..${sep}`) ||
      lstatSync(path).isSymbolicLink()
    )
      unavailable();
    assertPrivateDirectory(dirname(filename), 'Room mirror');
    const stat = lstatSync(filename);
    if (
      !stat.isFile() ||
      stat.nlink !== 1 ||
      stat.uid !== process.getuid?.() ||
      stat.size > 8192 ||
      stat.mode & 0o077
    )
      unavailable();
    const config = deployment.parse(JSON.parse(readFileSync(filename, 'utf8')));
    const { sourceStationId, targetStationId } = config.transfer;
    const w = config.witness;
    if (
      sourceStationId === targetStationId ||
      (w &&
        (w.stationId === sourceStationId ||
          w.stationId === targetStationId ||
          w.sourceDeviceId === w.targetDeviceId ||
          ('targetOrigin' in config &&
            (config.targetOrigin === w.origin ||
              config.secret === config.witness?.secret))))
    )
      unavailable();
    return config;
  } catch {
    // Never surface a validation error containing configuration or key material.
    throw new Error('Invalid private Project room mirror configuration');
  }
}

// The operator secret stays outside both Station homes. A saved bearer or
// copied peer store alone cannot invent a grant or acknowledge a snapshot.
export function createMirrorTransport(
  config: Deployment,
  peers: Pick<PeerCredentialStore, 'get'>,
  fetcher: typeof fetch,
) {
  const { transfer, deviceId, secret, targetOrigin, witness } = config;
  return createChannel({
    transfer,
    deviceId,
    secret,
    targetOrigin,
    stationId: transfer.targetStationId,
    domain: witness
      ? JSON.stringify(['station-room/witnessed/v1', witness])
      : 'station-room/v1',
    command: mirrorCommand,
    limit: 2 * 1024 * 1024 + 16384,
    peers,
    fetcher,
  });
}

// A separate MAC domain prevents an automatic mirror from accepting
// background snapshots or a copy from interpreting a heartbeat as authority.
export function createCopyTransport(
  config: Deployment,
  peers: Pick<PeerCredentialStore, 'get'>,
  fetcher: typeof fetch,
) {
  const { transfer, deviceId, secret, targetOrigin } = config;
  if (!config.manualMove || config.witness) unavailable();
  return createChannel({
    transfer,
    deviceId,
    secret,
    targetOrigin,
    stationId: transfer.targetStationId,
    domain: 'station-room/manual-move/v1',
    command: copyCommand,
    limit: 2 * 1024 * 1024 + 16384,
    peers,
    fetcher,
  });
}

export function createWitnessTransport(
  transfer: Deployment['transfer'],
  witness: Witness,
  source: boolean,
  peers: Pick<PeerCredentialStore, 'get'>,
  fetcher: typeof fetch,
) {
  return createChannel({
    transfer,
    deviceId: source ? witness.sourceDeviceId : witness.targetDeviceId,
    secret: witness.secret,
    targetOrigin: witness.origin,
    stationId: witness.stationId,
    domain: JSON.stringify([
      'station-room/witness/v1',
      witness.stationId,
      witness.sourceDeviceId,
      witness.targetDeviceId,
    ]),
    command: witnessCommand,
    limit: 16 * 1024,
    peers,
    fetcher,
  });
}

function createChannel<T>({
  transfer,
  deviceId,
  secret,
  targetOrigin,
  stationId,
  domain,
  command,
  limit,
  peers,
  fetcher,
}: {
  transfer: Deployment['transfer'];
  deviceId: string;
  secret: string;
  targetOrigin: string;
  stationId: string;
  domain: string;
  command: z.ZodType<T>;
  limit: number;
  peers: Pick<PeerCredentialStore, 'get'>;
  fetcher: typeof fetch;
}) {
  const envelope = z
    .object({
      nonce: z.string().uuid(),
      transfer: roomTransfer,
      command: z.unknown(),
    })
    .strict();
  const mac = (purpose: string, value: string) =>
    createHmac('sha256', Buffer.from(secret, 'hex'))
      .update(JSON.stringify([domain, deviceId, targetOrigin, purpose, value]))
      .digest('hex');
  const matches = (a: string, b: string | null) =>
    !!b &&
    /^[a-f0-9]{64}$/.test(b) &&
    timingSafeEqual(Buffer.from(a), Buffer.from(b));
  const { peer, verify } = mirrorPeer(stationId, targetOrigin, peers, fetcher);
  async function send(command: T, current: () => void) {
    const { saved, signal } = await verify(current);
    const body = JSON.stringify({ nonce: randomUUID(), transfer, command });
    const proof = mac('request', body);
    const route = targetOrigin + MIRROR_ENDPOINT;
    const response = await fetcher(route, {
      method: 'POST',
      body,
      redirect: 'error',
      signal,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${saved.credential}`,
        'X-Station-Mirror': proof,
      },
    });
    if (
      response.status !== 204 ||
      response.redirected ||
      (response.url && response.url !== route) ||
      !matches(mac('ack', proof), response.headers.get('X-Station-Mirror')) ||
      homeTransferPeerFingerprint(peer()) !== homeTransferPeerFingerprint(saved)
    ) {
      void response.body?.cancel().catch(() => {});
      unavailable();
    }
  }
  async function decode(request: Request) {
    const read = await readBoundedRequestBody(request, limit);
    if (read.status !== 'ok') unavailable();
    const proof = mac('request', read.body);
    if (!matches(proof, request.headers.get('X-Station-Mirror'))) unavailable();
    const value = envelope.parse(JSON.parse(read.body));
    if (JSON.stringify(value.transfer) !== JSON.stringify(transfer))
      unavailable();
    return {
      command: command.parse(value.command),
      acknowledgement: mac('ack', proof),
    };
  }
  return { send, decode, binding: mac('binding', JSON.stringify(transfer)) };
}

export function mirrorPeer(
  stationId: string,
  targetOrigin: string,
  peers: Pick<PeerCredentialStore, 'get'>,
  fetcher: typeof fetch,
) {
  mirrorOrigin.parse(targetOrigin);
  function peer() {
    const saved = peers.get(stationId);
    if (
      !saved ||
      saved.apiBase !== targetOrigin ||
      !pairingScopeIncludes(saved.scope, PAIRING_SCOPE_HOME_TRANSFER)
    )
      unavailable();
    return saved;
  }
  async function verify(current: () => void) {
    current();
    const saved = peer();
    const signal = AbortSignal.timeout(8000);
    const path = targetOrigin + PUBLIC_STATION_HANDSHAKE_PATH;
    const responseIdentity = await fetcher(path, {
      method: 'GET',
      redirect: 'error',
      signal,
      credentials: 'omit',
    });
    if (
      !responseIdentity.ok ||
      responseIdentity.redirected ||
      (responseIdentity.url && responseIdentity.url !== path)
    ) {
      void responseIdentity.body?.cancel().catch(() => {});
      unavailable();
    }
    const identityBody = await readBoundedRequestBody(
      responseIdentity,
      64 * 1024,
    );
    if (identityBody.status !== 'ok') unavailable();
    const identity = parsePublicStationHandshake(JSON.parse(identityBody.body));
    if (
      identity?.environmentId !== stationId ||
      identity.compatibility.minClientProtocol >
        STATION_COMPAT_PROTOCOL_VERSION ||
      homeTransferPeerFingerprint(peer()) !== homeTransferPeerFingerprint(saved)
    )
      unavailable();
    current();
    return { saved, signal };
  }
  return { peer, verify };
}
