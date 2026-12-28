import { isStationAgentIdentity } from '@kontourai/station-contracts/agent-identity';
import { engineDisplayLabel } from '@kontourai/station-contracts/engine-display';
import {
  SESSION_CAPABILITY_DELIVERY_METADATA_KEY,
  type SessionCapabilityDeliveryMetadata,
} from '@kontourai/station-contracts/provider';
import type { TaskReviewLeadTurn } from '@kontourai/station-contracts/task-review';
import { stationControlAssuranceFor } from '../../runtime/agents/station-orchestration-instructions.js';
import type { StationControlCallerRecord } from '../../runtime/mcp/station-control-caller.js';
import {
  type StationControlDispatchTarget,
  type StationControlPolicyCaller,
  stationControlScopeRefusal,
} from '../../tools/station-control-policy.js';
import { stationControlCallerPrincipal } from '../../tools/station-control-shared.js';
import { readStoredScheduledTurnTerminal } from '../scheduling/scheduled-conversation-runs.js';
import type { EventStore } from './event-store.js';

/** Newest `session.configured` events searched for the tool delivery report. */
const CONFIGURED_WINDOW = 64;

export interface TaskReviewLeadPorts {
  readonly eventStore: Pick<
    EventStore,
    | 'readSessionByThread'
    | 'sessionAgentPresentation'
    | 'listRecentConfiguredEventsByThread'
    | 'listEventsByMethodsAfterSequence'
    | 'listTurnEventsByMethods'
    | 'conversationSessions'
    | 'turnStartedByClientTurn'
  >;
  /** The engine its start recorded, which outlives the Session's own row. */
  startedEngine(sessionId: string): string | undefined;
  startedMetadata(sessionId: string): Record<string, unknown> | undefined;
  callerRecord(sessionId: string): StationControlCallerRecord | undefined;
  target(sessionId: string): StationControlDispatchTarget | undefined;
  isOperatorPrincipal(principalId: string): boolean;
}

/** Codex records in its cursor that the thread got Station's tools in-process. */
function holdsBoundCatalog(cursor: unknown): boolean {
  return (
    typeof cursor === 'object' &&
    cursor !== null &&
    'boundCatalog' in cursor &&
    cursor.boundCatalog === true
  );
}

/**
 * What a person reviewing a Task needs to know about its lead. Every fact is
 * one Station recorded, so it reads the same after a restart, while the
 * engine is not running.
 */
export class TaskReviewLeadReader {
  constructor(private readonly ports: TaskReviewLeadPorts) {}

  agentName(sessionId: string): string {
    const provider = this.ports.startedEngine(sessionId);
    return (
      this.ports.eventStore.sessionAgentPresentation(sessionId)
        ?.agentDisplayName ??
      (provider ? engineDisplayLabel(provider) : undefined) ??
      'Agent'
    );
  }

  /**
   * Whether this Session's Agent can answer inside a comment: it was given
   * Station's whole tool set, and the scope rule its call would meet
   * (`stationControlScopeRefusal`, on its own Session) admits it.
   */
  canReply(sessionId: string): boolean {
    const session = this.ports.eventStore.readSessionByThread(sessionId);
    const record = this.ports.callerRecord(sessionId);
    // The default set never includes the review tools.
    if (!session || !record || record.stationDefaultSet) return false;
    const boundCatalog = holdsBoundCatalog(session.resumeCursor);
    let assurance: StationControlPolicyCaller['assurance'] | undefined;
    if (session.provider === 'station-agent') {
      // Station's own engine loads these tools itself, for the Station Agent.
      const slug = this.ports.startedMetadata(sessionId)?.agentSlug;
      if (typeof slug !== 'string' || !isStationAgentIdentity(slug))
        return false;
      assurance = 'bound';
    } else {
      if (!this.deliveredServers(sessionId).includes('station-control'))
        return false;
      assurance = stationControlAssuranceFor(session.provider, boundCatalog);
    }
    return (
      assurance !== undefined &&
      stationControlScopeRefusal(
        {
          ...record,
          assurance,
          sessionId,
          principal:
            record.principal &&
            stationControlCallerPrincipal(
              record.principal.id,
              record.principal.source,
              // RD-1: as every caller is derived (`station-control-caller`).
              record.principal.narrowed === true,
            ),
        },
        this.ports.target(sessionId),
        (id) => this.ports.isOperatorPrincipal(id),
      ) === undefined
    );
  }

  turn(sessionId: string, turnId: string): TaskReviewLeadTurn {
    const terminal = readStoredScheduledTurnTerminal(
      this.ports.eventStore,
      sessionId,
      turnId,
    );
    return {
      agentName: this.agentName(sessionId),
      sessionId,
      turnId,
      state: !terminal
        ? 'working'
        : terminal.kind === 'completed'
          ? 'finished'
          : 'stopped',
    };
  }

  startedTurn(
    conversationId: string,
    deliveryKey: string,
  ): { sessionId: string; turnId: string } | undefined {
    const { eventStore } = this.ports;
    for (const sessionId of new Set([
      conversationId,
      ...eventStore
        .conversationSessions(conversationId)
        .map((session) => session.sessionId),
    ])) {
      const turnId = eventStore.turnStartedByClientTurn(sessionId, deliveryKey);
      if (turnId) return { sessionId, turnId };
    }
    return undefined;
  }

  private deliveredServers(sessionId: string): readonly string[] {
    for (const event of this.ports.eventStore.listRecentConfiguredEventsByThread(
      sessionId,
      CONFIGURED_WINDOW,
    )) {
      const metadata = (event.payload as { metadata?: Record<string, unknown> })
        .metadata;
      const report = metadata?.[SESSION_CAPABILITY_DELIVERY_METADATA_KEY] as
        | SessionCapabilityDeliveryMetadata
        | undefined;
      if (report?.toolServers?.delivered) return report.toolServers.delivered;
    }
    return [];
  }
}
