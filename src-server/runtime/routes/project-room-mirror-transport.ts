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
  type MirrorCommand,
  mirrorCommand,
  roomTransfer,
} from '../../services/projects/project-room-continuity.js';
import { unavailable } from '../../services/projects/project-room-mirror-journal.js';
import { assertPrivateDirectory } from '../../utils/private-sqlite.js';

export const MIRROR_ENDPOINT = '/api/home-authority/project-rooms/mirror';
const declaration = z
  .object({
    transfer: roomTransfer,
    slug: z.string().min(1).max(256),
    deviceId: z.string().min(1).max(256),
    targetOrigin: z.string().url(),
    secret: z.string().regex(/^[a-f0-9]{64}$/),
  })
  .strict();
type Deployment = z.infer<typeof declaration>;
const envelope = z
  .object({
    nonce: z.string().uuid(),
    transfer: roomTransfer,
    command: mirrorCommand,
  })
  .strict();

export function readMirrorDeployment(home: string, path: string): Deployment {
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
    const config = declaration.parse(
      JSON.parse(readFileSync(filename, 'utf8')),
    );
    const url = new URL(config.targetOrigin);
    if (
      url.origin !== config.targetOrigin ||
      (url.protocol !== 'https:' &&
        !(
          url.protocol === 'http:' &&
          ['127.0.0.1', '[::1]'].includes(url.hostname)
        ))
    )
      unavailable();
    if (config.transfer.sourceStationId === config.transfer.targetStationId)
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
  const { transfer, deviceId, secret, targetOrigin } = config;
  const mac = (purpose: string, value: string) =>
    createHmac('sha256', Buffer.from(secret, 'hex'))
      .update(
        JSON.stringify([
          'station-room/v1',
          deviceId,
          targetOrigin,
          purpose,
          value,
        ]),
      )
      .digest('hex');
  const matches = (a: string, b: string | null) =>
    !!b &&
    /^[a-f0-9]{64}$/.test(b) &&
    timingSafeEqual(Buffer.from(a), Buffer.from(b));
  function peer() {
    const saved = peers.get(transfer.targetStationId);
    if (
      !saved ||
      saved.apiBase !== targetOrigin ||
      !pairingScopeIncludes(saved.scope, PAIRING_SCOPE_HOME_TRANSFER)
    )
      unavailable();
    return saved;
  }
  async function send(command: MirrorCommand, current: () => void) {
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
      identity?.environmentId !== transfer.targetStationId ||
      identity.compatibility.minClientProtocol >
        STATION_COMPAT_PROTOCOL_VERSION ||
      homeTransferPeerFingerprint(peer()) !== homeTransferPeerFingerprint(saved)
    )
      unavailable();
    current();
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
    const read = await readBoundedRequestBody(request, 2 * 1024 * 1024 + 16384);
    if (read.status !== 'ok') unavailable();
    const proof = mac('request', read.body);
    if (!matches(proof, request.headers.get('X-Station-Mirror'))) unavailable();
    const value = envelope.parse(JSON.parse(read.body));
    if (JSON.stringify(value.transfer) !== JSON.stringify(transfer))
      unavailable();
    return { command: value.command, acknowledgement: mac('ack', proof) };
  }
  return { send, decode, binding: mac('binding', JSON.stringify(transfer)) };
}
