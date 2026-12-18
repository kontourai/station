import {
  type FleetPlacementCandidate,
  type FleetPlacementRequest,
  type FleetPlacementResult,
  isWellFormedContributionProjection,
  PLACEMENT_FRESHNESS_MS,
} from '@kontourai/station-contracts/contribution';
import {
  CLIENT_PROTOCOL_HEADER,
  PAIRING_SCOPE_ORCHESTRATION_OPERATE,
  STATION_COMPAT_PROTOCOL_VERSION,
} from '@kontourai/station-contracts/environment-security';
import { z } from 'zod/v3';
import type { PeerCredentialStore } from '../peers/peer-credential-store.js';
import type { PeerReadinessService } from '../peers/peer-readiness-service.js';
import {
  fetchRemoteStationBytes,
  type RemoteStationForwarder,
} from '../remote-stations/remote-station-forwarder.js';

interface FleetPlacementDeps {
  peers: Pick<PeerCredentialStore, 'get'>;
  readiness: Pick<PeerReadinessService, 'probe'>;
  forwarder: RemoteStationForwarder;
  hasSsh(id: string): boolean;
  self(): string;
}

const catalog = z.object({
  environment: z.object({ id: z.string(), kind: z.literal('current') }),
  targets: z.array(
    z.object({
      id: z.string(),
      ready: z.boolean(),
      definitionFingerprint: z.string().optional(),
      executionReady: z.boolean().optional(),
      executionDefault: z.boolean().optional(),
      models: z.array(
        z.object({ id: z.string(), originalId: z.string().optional() }),
      ),
    }),
  ),
});

function unavailableTarget(
  data: unknown,
  input: FleetPlacementRequest,
  id: string,
) {
  const options = catalog.safeParse(data);
  if (!options.success || options.data.environment.id !== id)
    return 'unavailable';
  const find = (agentId: string) => {
    const matches = options.data.targets.filter(
      (option) => option.id === agentId,
    );
    return matches.length === 1 ? matches[0] : undefined;
  };
  const agent = find(input.agentId);
  const engine = input.executionAgentId ? find(input.executionAgentId) : agent;
  if (
    !agent?.ready ||
    !engine ||
    (input.expectedDefinitionFingerprint &&
      agent.definitionFingerprint !== input.expectedDefinitionFingerprint) ||
    (input.executionAgentId &&
      (!engine.executionDefault || !engine.executionReady))
  )
    return 'agent-unavailable';
  if (
    input.model &&
    !engine.models.some((model) =>
      [model.id, model.originalId].includes(input.model),
    )
  )
    return 'model-unavailable';
  return 'available';
}

// Compare observed portable turns. A host without a configured ceiling has
// unknown headroom, so it never wins a tie by claiming infinite free slots.
function recommend(candidates: FleetPlacementCandidate[]) {
  return (
    candidates
      .filter((row) => row.outcome === 'available' && row.capacity)
      .sort(
        (a, b) =>
          a.capacity!.active - b.capacity!.active ||
          (b.capacity!.available ?? 0) - (a.capacity!.available ?? 0),
      )[0]?.environmentId ?? null
  );
}

export async function compareFleetPlacement(
  input: FleetPlacementRequest,
  deps: FleetPlacementDeps,
  current: () => boolean,
  signal: AbortSignal,
): Promise<{ result: FleetPlacementResult; current: () => boolean }> {
  const witnesses: (() => boolean)[] = [];
  async function check({
    environmentId,
    updatedAt,
  }: FleetPlacementRequest['destinations'][number]): Promise<FleetPlacementCandidate> {
    const row = (
      outcome: FleetPlacementCandidate['outcome'],
    ): FleetPlacementCandidate => ({ environmentId, outcome });
    try {
      const peer = deps.peers.get(environmentId);
      if (
        !peer ||
        peer.updatedAt !== updatedAt ||
        environmentId === deps.self() ||
        deps.hasSsh(environmentId)
      )
        return row('connection-changed');
      if (
        !peer.scope.split(/\s+/).includes(PAIRING_SCOPE_ORCHESTRATION_OPERATE)
      )
        return row('access-denied');
      const samePeer = () => {
        const saved = deps.peers.get(environmentId);
        return (
          saved?.updatedAt === updatedAt &&
          saved.apiBase === peer.apiBase &&
          saved.credential === peer.credential &&
          saved.scope === peer.scope &&
          !deps.hasSsh(environmentId)
        );
      };
      const allowed = () => !signal.aborted && current() && samePeer();
      if (!allowed()) return row('connection-changed');
      witnesses.push(samePeer);
      const readiness = await deps.readiness.probe(peer, {
        refresh: true,
      });
      if (readiness.status !== 'online') return row('offline');
      if (
        !readiness.software?.portableExecutionOffers ||
        !readiness.software.delegationAttemptClaims
      )
        return row('unavailable');
      if (!allowed()) return row('connection-changed');
      const target = await deps.forwarder.resolve(environmentId, undefined, {
        peerOnly: true,
      });
      if (
        !allowed() ||
        target.kind !== 'peer' ||
        target.environmentId !== environmentId ||
        target.apiBase !== peer.apiBase ||
        target.requestOptions.headers.Authorization !==
          `Bearer ${peer.credential}`
      )
        return row('connection-changed');
      const post = async (path: string, body: object) => {
        const response = await fetchRemoteStationBytes(
          target.apiBase + path,
          {
            method: 'POST',
            headers: {
              ...target.requestOptions.headers,
              'Content-Type': 'application/json',
              [CLIENT_PROTOCOL_HEADER]: String(STATION_COMPAT_PROTOCOL_VERSION),
            },
            body: JSON.stringify(body),
            signal,
          },
          Math.min(5000, target.requestOptions.timeoutMs),
          allowed,
          512 * 1024,
        );
        if (response.status === 403 || response.status === 401)
          return { denied: true } as const;
        if (!response.ok) return {};
        const envelope = z
          .object({ success: z.literal(true), data: z.unknown() })
          .safeParse(await response.json());
        return envelope.success ? { data: envelope.data.data } : {};
      };
      const answer = await post(
        '/api/project-contributions/query?includeRunnerCapacity=1',
        {
          portableProjectId: input.portableProjectId,
          resourceId: input.resourceId,
        },
      );
      if ('denied' in answer) return row('access-denied');
      const view = answer.data;
      if (
        !isWellFormedContributionProjection(view) ||
        view.scope.kind !== 'project' ||
        view.scope.projectId !== input.portableProjectId
      )
        return row('unavailable');
      if (
        view.participation === 'disabled' ||
        view.participation === 'nothing-contributed'
      )
        return row('not-offered');
      const [resource] = view.execution;
      if (
        view.participation !== 'contributing' ||
        view.execution.length !== 1 ||
        resource?.repoId !== input.resourceId ||
        !resource.bound
      )
        return row('folder-unavailable');
      const capacity = view.runnerCapacity;
      if (!capacity) return row('capacity-unknown');
      // verifiedAt dates the binding. The receiver resolves it again for every
      // projection, so the live checks have their own, much shorter clocks.
      const fresh = (time: number) =>
        Number.isFinite(time) &&
        Math.abs(Date.now() - time) <= PLACEMENT_FRESHNESS_MS;
      if (
        !fresh(Date.parse(view.projectedAt)) ||
        !fresh(capacity.observedAt) ||
        (resource.verifiedAt !== null &&
          (!Number.isSafeInteger(resource.verifiedAt) ||
            resource.verifiedAt < 0 ||
            resource.verifiedAt > Date.now() + PLACEMENT_FRESHNESS_MS))
      )
        return row('stale');
      if (capacity.draining) return { ...row('draining'), capacity };
      if (capacity.available === 0) return { ...row('full'), capacity };
      const options = await post('/api/orchestration/delegations/options', {});
      if ('denied' in options) return row('access-denied');
      return {
        ...row(unavailableTarget(options.data, input, environmentId)),
        capacity,
      };
    } catch {
      return row('unavailable');
    }
  }
  const candidates = await Promise.all(input.destinations.map(check));
  const checkedAt = Date.now();
  for (const candidate of candidates) {
    if (
      candidate.capacity &&
      Math.abs(checkedAt - candidate.capacity.observedAt) >
        PLACEMENT_FRESHNESS_MS
    ) {
      candidate.outcome = 'stale';
      delete candidate.capacity;
    }
  }
  return {
    result: { checkedAt, candidates, recommendedId: recommend(candidates) },
    current: () => current() && witnesses.every((witness) => witness()),
  };
}
