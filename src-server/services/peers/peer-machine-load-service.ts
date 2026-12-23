import {
  CLIENT_PROTOCOL_HEADER,
  STATION_COMPAT_PROTOCOL_VERSION,
} from '@kontourai/station-contracts/environment-security';
import {
  type PeerMachineLoad,
  parseMachineLoad,
} from '@kontourai/station-contracts/system-status';
import { readBoundedRequestBody } from '../../security/bounded-request-body.js';
import type { PeerReadinessService } from './peer-readiness-service.js';

const PATH = '/api/system/machine-load';
const TIMEOUT_MS = 2_500;
const MAX_BYTES = 4_096;
/** Viewers of one destination share a reading this recent. */
const CACHE_MS = 5_000;

interface Peer {
  environmentId: string;
  apiBase: string;
  credential: string;
  updatedAt: number;
}

/**
 * Reads how busy a paired Station's machine is, with the credential that
 * Station granted. The receiving Station decides whether to answer. The
 * credential is presented only after the public handshake at the saved
 * address names the same Station.
 */
export class PeerMachineLoadService {
  readonly #readiness: Pick<PeerReadinessService, 'probe'>;
  readonly #fetch: typeof fetch;
  readonly #now: () => number;
  readonly #cache = new Map<
    string,
    { peer: Peer; answer: PeerMachineLoad; at: number }
  >();
  readonly #pending = new Map<
    string,
    { peer: Peer; answer: Promise<PeerMachineLoad> }
  >();

  constructor(options: {
    readiness: Pick<PeerReadinessService, 'probe'>;
    fetch?: typeof fetch;
    now?: () => number;
  }) {
    this.#readiness = options.readiness;
    this.#fetch = options.fetch ?? fetch;
    this.#now = options.now ?? Date.now;
  }

  async read(peer: Peer): Promise<PeerMachineLoad> {
    const id = peer.environmentId;
    const cached = this.#cache.get(id);
    const age = cached ? this.#now() - cached.at : -1;
    if (cached && sameGrant(cached.peer, peer) && age >= 0 && age < CACHE_MS)
      return cached.answer;
    const pending = this.#pending.get(id);
    if (pending && sameGrant(pending.peer, peer)) return pending.answer;
    const answer = this.#request(peer).catch(
      (): PeerMachineLoad => ({ state: 'unavailable' }),
    );
    const entry = { peer, answer };
    this.#pending.set(id, entry);
    try {
      const settled = await answer;
      if (this.#pending.get(id) === entry) {
        // A refusal is asked again, so sharing shows up when it is turned on.
        if (settled.state === 'shared')
          this.#cache.set(id, { peer, answer: settled, at: this.#now() });
        else this.#cache.delete(id);
      }
      return settled;
    } finally {
      if (this.#pending.get(id) === entry) this.#pending.delete(id);
    }
  }

  async #request(peer: Peer): Promise<PeerMachineLoad> {
    const readiness = await this.#readiness.probe(peer);
    if (readiness.status !== 'online') return { state: 'unavailable' };
    if (!readiness.software?.machineLoad) return { state: 'unsupported' };
    const response = await this.#fetch(`${peer.apiBase}${PATH}`, {
      redirect: 'error',
      signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: {
        Accept: 'application/json',
        Authorization: `Bearer ${peer.credential}`,
        [CLIENT_PROTOCOL_HEADER]: String(STATION_COMPAT_PROTOCOL_VERSION),
      },
    });
    if (response.status === 403) {
      await response.body?.cancel().catch(() => {});
      return { state: 'not-shared' };
    }
    const body = response.body
      ? await readBoundedRequestBody(response, MAX_BYTES)
      : undefined;
    if (!response.ok || body?.status !== 'ok') return { state: 'unavailable' };
    const envelope: unknown = JSON.parse(body.body);
    const load =
      typeof envelope === 'object' && envelope !== null && 'data' in envelope
        ? parseMachineLoad(envelope.data)
        : undefined;
    return load ? { state: 'shared', load } : { state: 'unavailable' };
  }
}

function sameGrant(left: Peer, right: Peer): boolean {
  return (
    left.apiBase === right.apiBase &&
    left.credential === right.credential &&
    left.updatedAt === right.updatedAt
  );
}
