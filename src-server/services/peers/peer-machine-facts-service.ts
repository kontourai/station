import type { PeerStationReadiness } from '@kontourai/station-contracts/environment-security';
import { PAIRING_SCOPE_ORCHESTRATION_READ } from '@kontourai/station-contracts/environment-security';
import {
  parseStationMachineFacts,
  type StationMachineFacts,
} from '@kontourai/station-contracts/system-status';
import { readBoundedRequestBody } from '../../security/bounded-request-body.js';
import type { PeerCredentialStore } from './peer-credential-store.js';
import type {
  PeerReadinessService,
  PeerReadinessTarget,
} from './peer-readiness-service.js';

const MAX_FACTS_BYTES = 4_096;
const FACTS_TIMEOUT_MS = 2_500;
/** The facts are stable; this only picks up a peer moved to another computer. */
const FACTS_TTL_MS = 10 * 60_000;
/** An older peer has no such route; ask again only after it may have updated. */
const FACTS_RETRY_MS = 60_000;

interface CachedFacts {
  readonly facts?: StationMachineFacts;
  readonly readAt: number;
}

type FactsTarget = PeerReadinessTarget & { readonly updatedAt: number };

/**
 * What paired peers report about their own computers
 * (`GET /api/system/machine`), read with the bearer each peer granted this
 * Station and only when that grant can read. The bearer goes only to a peer
 * whose handshake just answered as the expected Station.
 *
 * Like {@link PeerReadinessService}, `snapshot` never waits on the network:
 * it answers what is known and refreshes in the background for the next read.
 */
export class PeerMachineFactsService {
  readonly #cache = new Map<string, CachedFacts>();
  readonly #inFlight = new Map<string, Promise<void>>();

  constructor(
    private readonly deps: {
      peers: Pick<PeerCredentialStore, 'get'>;
      readiness: Pick<PeerReadinessService, 'probe'>;
      fetch?: typeof fetch;
      now?: () => number;
    },
  ) {}

  snapshot(
    peers: readonly FactsTarget[],
  ): Array<StationMachineFacts | undefined> {
    const keys = new Set(peers.map(keyOf));
    for (const key of this.#cache.keys())
      if (!keys.has(key)) this.#cache.delete(key);
    const now = this.#now();
    return peers.map((peer) => {
      const key = keyOf(peer);
      const cached = this.#cache.get(key);
      const ttl = cached?.facts ? FACTS_TTL_MS : FACTS_RETRY_MS;
      if (
        !this.#inFlight.has(key) &&
        (!cached || now < cached.readAt || now - cached.readAt >= ttl)
      )
        this.#inFlight.set(
          key,
          this.#refresh(key, peer).finally(() => this.#inFlight.delete(key)),
        );
      return cached?.facts;
    });
  }

  /** Settles when every refresh now running has. */
  async idle(): Promise<void> {
    await Promise.all(this.#inFlight.values());
  }

  #now(): number {
    return (this.deps.now ?? Date.now)();
  }

  async #refresh(key: string, peer: FactsTarget): Promise<void> {
    let readiness: PeerStationReadiness;
    try {
      readiness = await this.deps.readiness.probe(peer);
    } catch {
      return;
    }
    // Not reachable now: keep what is known and look again on the next read.
    if (readiness.status !== 'online') return;
    const known = this.#cache.get(key)?.facts;
    const facts = await this.#read(peer).catch(() => undefined);
    const kept = facts ?? known;
    this.#cache.set(key, {
      ...(kept ? { facts: kept } : {}),
      readAt: this.#now(),
    });
  }

  async #read(peer: FactsTarget): Promise<StationMachineFacts | undefined> {
    const saved = this.deps.peers.get(peer.environmentId);
    if (
      !saved ||
      saved.apiBase !== peer.apiBase ||
      saved.updatedAt !== peer.updatedAt ||
      !saved.scope.split(/\s+/).includes(PAIRING_SCOPE_ORCHESTRATION_READ)
    )
      return undefined;
    const response = await (this.deps.fetch ?? fetch)(
      `${peer.apiBase}/api/system/machine`,
      {
        redirect: 'error',
        signal: AbortSignal.timeout(FACTS_TIMEOUT_MS),
        headers: {
          Accept: 'application/json',
          Authorization: `Bearer ${saved.credential}`,
        },
      },
    );
    if (!response.ok || !response.body) {
      await response.body?.cancel().catch(() => {});
      return undefined;
    }
    const read = await readBoundedRequestBody(response, MAX_FACTS_BYTES);
    if (read.status !== 'ok') {
      await response.body.cancel().catch(() => {});
      return undefined;
    }
    const body = JSON.parse(read.body) as { data?: unknown } | null;
    return parseStationMachineFacts(body?.data);
  }
}

function keyOf(peer: FactsTarget): string {
  return `${peer.environmentId}\n${peer.apiBase}\n${peer.updatedAt}`;
}
