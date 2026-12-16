import {
  PAIRING_SCOPE_ORCHESTRATION_OPERATE,
  pairingScopeIncludes,
} from '@kontourai/station-contracts/environment-security';
import type {
  StandingAgentPeerStatus,
  StandingAgentRecord,
} from '@kontourai/station-contracts/standing-agents';
import { readBoundedRequestBody } from '../../security/bounded-request-body.js';
import { isRecord } from '../../utils/is-record.js';
import type { PeerCredentialStore } from '../peers/peer-credential-store.js';
import type { PeerReadinessService } from '../peers/peer-readiness-service.js';

export async function inspectStandingAgentPeer(
  agent: StandingAgentRecord,
  localId: string,
  peers: Pick<PeerCredentialStore, 'get'>,
  readiness: Pick<PeerReadinessService, 'probe'>,
): Promise<StandingAgentPeerStatus> {
  if (agent.host.kind !== 'peer' || agent.host.stationId === localId)
    return 'peer_unpaired';
  const peer = peers.get(agent.host.stationId);
  if (!peer) return 'peer_unpaired';
  const observation = await readiness.probe(peer, { revalidateFailures: true });
  if (observation.reason === 'identity-mismatch') return 'peer_unauthorized';
  if (observation.status !== 'online') return 'peer_unreachable';
  if (!pairingScopeIncludes(peer.scope, PAIRING_SCOPE_ORCHESTRATION_OPERATE))
    return 'peer_unauthorized';
  const path = agent.home.started
    ? `/api/orchestration/conversations/${encodeURIComponent(agent.home.conversationId)}/inbox`
    : `/api/agents/${encodeURIComponent(agent.agentSlug)}`;
  // A public handshake establishes identity and reachability. The protected
  // read independently establishes this credential's access to this target.
  try {
    const response = await fetch(`${peer.apiBase}${path}`, {
      headers: {
        Authorization: `Bearer ${peer.credential}`,
        Accept: 'application/json',
      },
      redirect: 'error',
      signal: AbortSignal.timeout(2500),
    });
    const read = await readBoundedRequestBody(response, 256 * 1024);
    if (response.status >= 500 || read.status === 'invalid')
      return 'peer_unreachable';
    if (!response.ok || read.status !== 'ok') return 'peer_unauthorized';
    const body: unknown = JSON.parse(read.body);
    return isRecord(body) && body.success === true
      ? 'peer_authorized'
      : 'peer_unauthorized';
  } catch {
    return 'peer_unreachable';
  }
}
