import { randomUUID } from 'node:crypto';
import { z } from 'zod/v3';
import { readBoundedRequestBody } from '../../security/bounded-request-body.js';
import { homeTransferPeerFingerprint } from '../../services/orchestration/home-transfer-room-binding.js';
import type { PeerCredentialStore } from '../../services/peers/peer-credential-store.js';
import { roomTransfer } from '../../services/projects/project-room-continuity.js';
import { unavailable } from '../../services/projects/project-room-mirror-journal.js';
import {
  type Deployment,
  mirrorOrigin,
  mirrorPeer,
} from './project-room-mirror-transport.js';

export const roomSetupExchange = '/api/home-authority/project-rooms/standby';
const id = z.string().min(1).max(256);
const uuid = z.string().uuid();
export const exchangeInput = z.discriminatedUnion('kind', [
  z
    .object({
      kind: z.literal('check'),
      nonce: uuid,
      targetStationId: id,
      portableProjectId: id,
      operationId: uuid,
    })
    .strict(),
  z
    .object({
      kind: z.literal('install'),
      nonce: uuid,
      permit: uuid,
      transfer: roomTransfer,
      secret: z.string().regex(/^[0-9a-f]{64}$/),
      targetOrigin: mirrorOrigin,
    })
    .strict(),
]);
const identity = {
  nonce: uuid,
  deviceId: id,
  slug: id,
  projectId: id,
  operationId: uuid,
};
const answer = z.union([
  z.object({ ...identity, phase: z.literal('installed') }).strict(),
  z
    .object({
      ...identity,
      phase: z.literal('allowed'),
      permit: uuid,
      remainingMs: z.number().int().positive().max(300_000),
    })
    .strict(),
]);

export function setupChannel(
  peers: Pick<PeerCredentialStore, 'get'>,
  fetcher: typeof fetch,
  targetStationId: string,
  targetOrigin: string,
) {
  const { verify, peer } = mirrorPeer(
    targetStationId,
    targetOrigin,
    peers,
    fetcher,
  );
  const fingerprint = homeTransferPeerFingerprint(peer());
  const endpoint = targetOrigin + roomSetupExchange;
  function requirePeer() {
    if (homeTransferPeerFingerprint(peer()) !== fingerprint) unavailable();
  }
  async function send(
    body: z.infer<typeof exchangeInput>,
    current: () => void,
  ) {
    requirePeer();
    const { saved, signal } = await verify(current);
    requirePeer();
    const response = await fetcher(endpoint, {
      method: 'POST',
      signal,
      redirect: 'error',
      credentials: 'omit',
      headers: {
        Authorization: `Bearer ${saved.credential}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    });
    if (
      !response.ok ||
      response.redirected ||
      (response.url && response.url !== endpoint)
    ) {
      void response.body?.cancel().catch(() => {});
      unavailable();
    }
    const bytes = await readBoundedRequestBody(response, 8192);
    if (bytes.status !== 'ok') unavailable();
    const result = answer.parse(JSON.parse(bytes.body));
    current();
    requirePeer();
    if (
      result.nonce !== body.nonce ||
      result.operationId !==
        (body.kind === 'check' ? body.operationId : body.transfer.operationId)
    )
      unavailable();
    return result;
  }
  function check(
    portableProjectId: string,
    operationId: string,
    current: () => void,
  ) {
    return send(
      {
        kind: 'check',
        nonce: randomUUID(),
        portableProjectId,
        operationId,
        targetStationId,
      },
      current,
    );
  }
  // Before the first snapshot only. A lost acknowledgement is resolved by
  // operation id, without transmitting the private key to an enrolled peer.
  async function enroll(config: Deployment, current: () => void) {
    const { transfer } = config;
    if (config.setupPeerFingerprint !== fingerprint) unavailable();
    const matches = (reply: z.infer<typeof answer>) =>
      reply.projectId === transfer.targetLocalProjectId &&
      reply.slug === config.targetSlug &&
      reply.deviceId === config.deviceId;
    const state = await check(
      transfer.portableProjectId,
      transfer.operationId,
      current,
    );
    if (!matches(state)) unavailable();
    if (state.phase === 'installed') return;
    const installed = await send(
      {
        kind: 'install',
        nonce: randomUUID(),
        permit: state.permit,
        transfer,
        targetOrigin,
        secret: config.secret,
      },
      current,
    );
    if (!matches(installed) || installed.phase !== 'installed') unavailable();
  }
  return { check, enroll, requirePeer, fingerprint };
}
