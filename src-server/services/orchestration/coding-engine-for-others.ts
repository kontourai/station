/**
 * The one rule for running an engine for someone who is not the Station's
 * owner: a run whose asker or reader is not the owner starts no coding
 * engine here (Claude Code, Codex, ACP, any engine but Station's own).
 *
 * A coding engine works on the owner's computer, for its owner. Station's own
 * engine (`station-agent`) runs for others only when
 * the Agent has no tool that reaches files, commands, saved chats or other
 * servers; when that cannot be told safely, it is refused too.
 *
 * - The reader is the chat's owner. The asker is who sends this run; work
 *   Station starts by itself for a chat (a resume, a recovery) asks for the
 *   chat's owner.
 * - An owner that is not known is not the owner.
 * - A hosted Station keeps its tenant rules; this is a personal Station's.
 *
 * {@link engineRunRefusal} answers without throwing (for showing an Agent as
 * not available beforehand); {@link assertEngineRunAllowed} refuses. Both
 * are written so that a strict sandbox can later turn "refuse" into "run
 * strictly" here, in one place.
 */
import { SendTurnRefusedError } from '../../providers/adapter-shape.js';
import {
  isOperatorOwner,
  ownerIsAsked,
  sameStation,
} from '../identity/operator-owner.js';
import { isRemoteStationPrincipal } from '../identity/principal-kinds.js';
import { StationItself } from './station-itself.js';

/**
 * This rule is about people. Work of a connected Station is decided where
 * Stations are connected; anything not certainly a connected Station's is
 * held to this rule.
 *
 * Which requests count as a connected Station's is `headerMayNameStation`'s
 * answer alone; this flag relies on it staying as strict as it is.
 */
export const CONNECTED_STATIONS_HAVE_THEIR_OWN_RULE = true;

/** The stable refusal code; the reason says why, in words. */
export const ENGINE_OWNER_ONLY_CODE = 'engine_owner_only' as const;

export const ENGINE_OWNER_ONLY_REASON =
  "This agent works on the owner's computer and can't be used by others yet.";

/** The owner wrote in a chat that may be theirs (`ownerIsAsked`). */
const OWNER_ANSWERS_FIRST_REASON =
  "Station doesn't know yet whose chat this is. Answer under Needs you whether its sign-in is yours.";

/** Station's own engine; every other provider is a coding engine. */
export const STATION_OWN_ENGINE = 'station-agent';

export interface EngineRunQuestion {
  /** The engine the run would start or reach. */
  readonly provider: string;
  /** Who sends this run; absent: Station, for the chat's owner. */
  readonly askerId?: string | undefined;
  /** Who reads its answers: the chat's owner (absent: not known). */
  readonly readerId: string | undefined;
  /**
   * Station's own work for the owner that is nobody's chat. It stands for
   * whoever isn't named; it never outweighs somebody who is.
   */
  readonly stationItself?: StationItself | undefined;
  /**
   * For Station's own engine: whether the Agent has a tool that reaches
   * files, commands, saved chats or other servers. `'unknown'` counts as
   * yes. Ignored for a coding engine.
   */
  readonly reachesComputer?: boolean | 'unknown';
  /** A hosted Station keeps its tenant rules. */
  readonly hosted?: boolean;
  /**
   * Who counts as the Station's owner: `isOperatorOwner` (the operator and
   * their devices), widened by the caller for what it knows besides (another
   * Station the owner answered "mine" for).
   */
  readonly isOwner?: (principalId: string | undefined) => boolean;
  /**
   * Why, in the asker's terms, when another caller decides it (another
   * Station: "The owner hasn't said yet that this computer is theirs").
   */
  readonly reason?: string;
}

export interface EngineRunRefusal {
  readonly code: typeof ENGINE_OWNER_ONLY_CODE;
  readonly reason: string;
}

/** Whether a run may start; `undefined` when it may, else why not. */
export function engineRunRefusal(
  question: EngineRunQuestion,
): EngineRunRefusal | undefined {
  if (question.hosted) return undefined;
  const isOwner = question.isOwner ?? isOperatorOwner;
  const asker = question.askerId ?? question.readerId;
  if (
    asker === undefined &&
    question.readerId === undefined &&
    StationItself.is(question.stationItself)
  )
    return undefined;
  if (isOwner(asker) && isOwner(question.readerId)) return undefined;
  if (CONNECTED_STATIONS_HAVE_THEIR_OWN_RULE) {
    // Its own chat from before connections had an id of their own: only where
    // exactly that connection asks. Nobody else reads the older id as a Station.
    if (
      asker !== undefined &&
      question.readerId !== undefined &&
      sameStation(asker, question.readerId)
    )
      return undefined;
    const station = (id: string | undefined) =>
      id !== undefined && isRemoteStationPrincipal(id);
    const ownerOrStation = (id: string | undefined) =>
      isOwner(id) || station(id);
    if (
      ownerOrStation(asker) &&
      ownerOrStation(question.readerId) &&
      (station(asker) || station(question.readerId))
    )
      return undefined;
  }
  if (
    question.provider === STATION_OWN_ENGINE &&
    question.reachesComputer === false
  )
    return undefined;
  return {
    code: ENGINE_OWNER_ONLY_CODE,
    reason:
      question.reason ??
      (isOwner(asker) && ownerIsAsked(question.readerId)
        ? OWNER_ANSWERS_FIRST_REASON
        : ENGINE_OWNER_ONLY_REASON),
  };
}

export class EngineOwnerOnlyError extends SendTurnRefusedError {
  readonly code = ENGINE_OWNER_ONLY_CODE;

  constructor(reason: string = ENGINE_OWNER_ONLY_REASON) {
    super(reason, 'permission_denied');
    this.name = 'EngineOwnerOnlyError';
  }
}

/** Refuses a run {@link engineRunRefusal} refuses, before anything starts. */
export function assertEngineRunAllowed(question: EngineRunQuestion): void {
  const refusal = engineRunRefusal(question);
  if (refusal) throw new EngineOwnerOnlyError(refusal.reason);
}
