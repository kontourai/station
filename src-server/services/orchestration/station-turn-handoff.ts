/**
 * The one hand-off of a Station-framed turn onto a conversation's inbox.
 *
 * A check-back (`AgentWakeUpDelivery`) and an automation run that targets a
 * conversation (`ScheduledConversationRuns`) both send a turn Station wrote,
 * as an actor a durable record kept, under an idempotency key derived from
 * their own id. They share this function so the origin, the actor replay and
 * the key handling cannot drift between them.
 */
import {
  CLIENT_ORIGIN_VERSION,
  type ClientOrigin,
  type ClientOriginSender,
  UNKNOWN_CLIENT_REPORTED_ORIGIN,
} from '@kontourai/station-contracts/client-origin';
import type { PrincipalRef } from '@kontourai/station-contracts/principal';
import type { TurnDispatchOrigin } from '@kontourai/station-contracts/runtime-events';
import {
  type StartOwnerAttribution,
  UNATTRIBUTED_AGENT_OWNER_ATTRIBUTION,
} from './session-owner-attribution.js';
import type {
  ThreadInboxPayload,
  ThreadInboxSubmission,
} from './thread-inbox.js';

/**
 * The origin a Station-framed turn records: Station's own server code, never
 * a person, as a delegated result's is.
 */
export const STATION_FRAMED_TURN_CLIENT_ORIGIN: ClientOrigin = Object.freeze({
  version: CLIENT_ORIGIN_VERSION,
  actor: Object.freeze({ kind: 'internal' as const }),
  reported: UNKNOWN_CLIENT_REPORTED_ORIGIN,
});

/**
 * The origin of a message that quotes somebody Station does not know: it is as
 * good as sent by them, and an unknown sender never gets the chat's full access.
 * Its entry is queued with `UNATTRIBUTED_AGENT_OWNER_ATTRIBUTION` as well: a
 * session it has to start then acts for nobody, as with Station's own origin.
 */
export const OUTSIDE_TEXT_CLIENT_ORIGIN: ClientOrigin = Object.freeze({
  version: CLIENT_ORIGIN_VERSION,
  actor: Object.freeze({ kind: 'unknown' as const }),
  reported: UNKNOWN_CLIENT_REPORTED_ORIGIN,
});

/** The recorded sender a framed turn replays: never a stronger one. */
export interface StationFramedTurnActor {
  readonly userId: string;
  readonly attribution?: StartOwnerAttribution;
  readonly principal?: PrincipalRef;
  /** RD-1: see `ThreadInboxActor.standing`. */
  readonly standing?: 'narrowed';
}

export type StationFramedTurnSubmit = (input: {
  conversationId: string;
  clientTurnId: string;
  payload: ThreadInboxPayload;
}) => ThreadInboxSubmission;

/**
 * Queue one framed turn. The inbox applies the live continuation's own
 * permission rule at acceptance and again at placement, stores no
 * full-access grant, and accepts a key once, so a caller that hands the
 * same key over again after a restart gets the same entry back.
 */
export function submitStationFramedTurn(
  submit: StationFramedTurnSubmit,
  input: {
    readonly conversationId: string;
    readonly clientTurnId: string;
    readonly message: string;
    readonly actor: StationFramedTurnActor;
    /** #4512: who caused the turn, when the sender knows (an Automation run). */
    readonly dispatchOrigin?: TurnDispatchOrigin;
    /**
     * What Station subsystem the message is from, for the reader's header
     * (pull request feedback). Provenance only: the actor stays internal.
     */
    readonly sender?: ClientOriginSender;
    /** See {@link OUTSIDE_TEXT_CLIENT_ORIGIN}. */
    readonly outsideText?: true;
  },
): ThreadInboxSubmission {
  return submit({
    conversationId: input.conversationId,
    clientTurnId: input.clientTurnId,
    payload: {
      message: input.message,
      actor: {
        userId: input.actor.userId,
        ...(input.outsideText
          ? { ownerAttribution: UNATTRIBUTED_AGENT_OWNER_ATTRIBUTION }
          : input.actor.attribution
            ? { ownerAttribution: input.actor.attribution }
            : {}),
        ...(input.actor.principal ? { principal: input.actor.principal } : {}),
        ...(input.actor.standing === 'narrowed'
          ? { standing: 'narrowed' as const }
          : {}),
      },
      clientOrigin: {
        ...(input.outsideText
          ? OUTSIDE_TEXT_CLIENT_ORIGIN
          : STATION_FRAMED_TURN_CLIENT_ORIGIN),
        ...(input.sender ? { sender: input.sender } : {}),
      },
      ...(input.dispatchOrigin ? { dispatchOrigin: input.dispatchOrigin } : {}),
    },
  });
}
