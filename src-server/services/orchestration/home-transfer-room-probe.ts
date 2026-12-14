import { readBoundedRequestBody as readBoundedHttpBody } from '../../security/bounded-request-body.js';
import type { PeerCredential } from '../peers/peer-credential-store.js';
import {
  REPLICA_HTTP_BYTES,
  type ReplicaAction,
  type ReplicaIntent,
  replicaDigest,
} from './project-task-room-replica.js';

type Peer = Readonly<PeerCredential & { credential: string }>;

/** Transport only. The binding owner validates every returned identity field. */
export function probeHomeTransferRoom(
  peer: Peer,
  input: Readonly<{ taskId: string; channelId: string; nonce: string }>,
  fetcher: typeof fetch = fetch,
): Promise<unknown> {
  return requestRoomObservation(
    peer,
    input.taskId,
    'identity',
    { channelId: input.channelId, nonce: input.nonce },
    4096,
    fetcher,
  );
}

/** Reads an existing seal. This request cannot close or activate a remote room. */
export function readHomeTransferRoomSeal(
  peer: Peer,
  input: Readonly<{
    taskId: string;
    channelId: string;
    nonce: string;
    operationId: string;
    sourceHomeRef: string;
    targetHomeRef: string;
  }>,
  fetcher: typeof fetch = fetch,
): Promise<unknown> {
  return requestRoomObservation(
    peer,
    input.taskId,
    'seal-observation',
    {
      channelId: input.channelId,
      nonce: input.nonce,
      operationId: input.operationId,
      sourceHomeRef: input.sourceHomeRef,
      targetHomeRef: input.targetHomeRef,
    },
    8192,
    fetcher,
  );
}

export function replicaOriginAllowed(apiBase: string) {
  const origin = new URL(apiBase);
  return (
    origin.protocol === 'https:' ||
    (origin.protocol === 'http:' &&
      ['127.0.0.1', '[::1]', 'localhost'].includes(origin.hostname))
  );
}

export function transferHomeRoomReplica(
  peer: Peer,
  input: Readonly<
    ReplicaIntent & {
      taskId: string;
      channelId: string;
      nonce: string;
      replica: ReplicaAction;
    }
  >,
  fetcher: typeof fetch = fetch,
): Promise<unknown> {
  const { taskId, replica, ...fields } = input;
  return requestRoomObservation(
    peer,
    taskId,
    `replica-${replica.action}`,
    replica.action === 'import'
      ? {
          ...fields,
          packet: replica.packet,
          digest: replicaDigest(replica.packet),
        }
      : replica.action === 'export'
        ? { ...fields, scopeDigest: replica.scopeDigest }
        : replica.action === 'activate'
          ? { ...fields, packetDigest: replica.packetDigest }
          : fields,
    replica.action === 'export' ? REPLICA_HTTP_BYTES : 8192,
    fetcher,
  );
}
type ReplicaLeaf = `replica-${ReplicaAction['action']}`;
async function requestRoomObservation(
  peer: Peer,
  taskId: string,
  leaf: 'identity' | 'seal-observation' | ReplicaLeaf,
  input: Record<string, string>,
  maximumBytes: number,
  fetcher: typeof fetch,
): Promise<unknown> {
  const origin = new URL(peer.apiBase);
  if (
    !['http:', 'https:'].includes(origin.protocol) ||
    (leaf.startsWith('replica-') && !replicaOriginAllowed(peer.apiBase)) ||
    origin.username ||
    origin.password ||
    origin.pathname !== '/' ||
    origin.search ||
    origin.hash
  )
    throw new Error('Invalid remote Station origin');
  const url = `${origin.origin}/api/home-authority/rooms/${encodeURIComponent(taskId)}/${leaf}`;
  const credential = peer.credential;
  const body = JSON.stringify(input);
  const controller = new AbortController();
  const started = performance.now();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const operation = async () => {
    const response = await fetcher(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${credential}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body,
      redirect: 'error',
      signal: controller.signal,
    });
    if (
      !response.ok ||
      response.redirected ||
      (response.url && response.url !== url)
    ) {
      void response.body?.cancel().catch(() => {});
      throw new Error('Remote room identity unavailable');
    }
    const read = await readBoundedHttpBody(response, maximumBytes);
    controller.signal.throwIfAborted();
    if (performance.now() - started >= 15000 || read.status !== 'ok')
      throw new Error('Remote room identity unavailable');
    return JSON.parse(read.body) as unknown;
  };
  try {
    return await Promise.race([
      operation(),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          controller.abort();
          reject(new Error('Remote room identity timed out'));
        }, 15000);
      }),
    ]);
  } catch {
    throw new Error('Remote room identity unavailable');
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    controller.abort();
  }
}
