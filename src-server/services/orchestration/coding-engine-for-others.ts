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
 * - Whoever has no access any more starts nothing new, on any engine: what runs
 *   may finish, and nothing goes on by itself afterwards.
 * - A hosted Station keeps its tenant rules; this is a personal Station's.
 *
 * {@link engineRunRefusal} answers without throwing (for showing an Agent as
 * not available beforehand); {@link assertEngineRunAllowed} refuses. Both
 * are written so that a strict sandbox can later turn "refuse" into "run
 * strictly" here, in one place.
 */

import {
  OWNER_ANSWERS_FIRST_CODE,
  OWNER_ANSWERS_FIRST_MESSAGE,
} from '@kontourai/station-contracts/orchestration';
import { SendTurnRefusedError } from '../../providers/adapter-shape.js';
import { recordedLogin } from '../access/station-people.js';
import {
  isOperatorOwner,
  ownerIsAsked,
  sameStation,
} from '../identity/operator-owner.js';
import { isRemoteStationPrincipal } from '../identity/principal-kinds.js';
import type { AccessState } from '../ssh/environment-security-service.js';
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

/** The refusal for whoever has no access any more. */
export const ACCESS_ENDED_CODE = 'access_ended' as const;
export const ACCESS_ENDED_REASON =
  "Won't continue: the access of the device, sign-in or Station this is for has ended.";
const ACCESS_WAITS_REASON =
  "Not started: Station can't tell yet whether the device, sign-in or Station this is for still has access.";

/** In a chat, where whoever reads it may well have access again. */
export const NOT_CONTINUED_REASON =
  'Not continued by itself. Send a message to go on.';

/** Station's own engine; every other provider is a coding engine. */
export const STATION_OWN_ENGINE = 'station-agent';

export interface EngineRunQuestion {
  /** The engine the run would start or reach. */
  readonly provider: string;
  /** Who sends this run; absent: Station, for the chat's owner. */
  readonly askerId?: string | undefined;
  /** Station sends it in the asker's name; nobody pressed anything now. */
  readonly sentByStation?: boolean;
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
   * Whether the access of whoever this is for still stands (`undefined`: it
   * can't end, or nothing is known against it). Left out for words into a turn
   * that already runs: that turn may finish.
   */
  readonly accessState?:
    | ((principalId: string) => AccessState | undefined)
    | undefined;
  /**
   * That access stood as this run was accepted, and it is asked again before
   * the engine gets it: an end since then counts for whoever wrote it, too.
   */
  readonly stoodBefore?: boolean;
  /**
   * Why, in the asker's terms, when another caller decides it (another
   * Station: "The owner hasn't said yet that this computer is theirs").
   */
  readonly reason?: string;
}

export interface EngineRunRefusal {
  readonly code:
    | typeof ENGINE_OWNER_ONLY_CODE
    | typeof OWNER_ANSWERS_FIRST_CODE
    | typeof ACCESS_ENDED_CODE;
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
  const byItself =
    question.askerId === undefined || question.sentByStation === true;
  if (isOwner(asker) && isOwner(question.readerId))
    // A phone the owner is asked about counts as theirs until this computer's
    // own login is known. It goes on meanwhile; Station does nothing for it.
    return byItself &&
      [asker, question.readerId].some(
        (id) => id !== undefined && question.accessState?.(id) === 'waits',
      )
      ? { code: ACCESS_ENDED_CODE, reason: ACCESS_WAITS_REASON }
      : undefined;
  // Somebody writing now under a login has access, or they couldn't. The phone
  // needn't be on record as theirs, so only what Station sends is asked about.
  const loginInPerson =
    !byItself && recordedLogin(question.askerId ?? '') !== undefined;
  // Not a removed device of the owner's: its chats are still theirs.
  const state =
    asker === undefined || isOwner(asker)
      ? undefined
      : question.accessState?.(asker);
  const access =
    loginInPerson && !(question.stoodBefore && state === 'ended')
      ? undefined
      : state;
  if (access === 'ended')
    return { code: ACCESS_ENDED_CODE, reason: ACCESS_ENDED_REASON };
  // Station starts nothing by itself meanwhile. A device that asks in person
  // keeps the rule for people below.
  if (access === 'waits' && (byItself || isRemoteStationPrincipal(asker!)))
    return { code: ACCESS_ENDED_CODE, reason: ACCESS_WAITS_REASON };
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
  // The owner wrote in a chat that may be theirs.
  if (
    question.reason === undefined &&
    isOwner(asker) &&
    ownerIsAsked(question.readerId)
  )
    return {
      code: OWNER_ANSWERS_FIRST_CODE,
      reason: OWNER_ANSWERS_FIRST_MESSAGE,
    };
  return {
    code: ENGINE_OWNER_ONLY_CODE,
    reason: question.reason ?? ENGINE_OWNER_ONLY_REASON,
  };
}

export class EngineOwnerOnlyError extends SendTurnRefusedError {
  constructor(
    reason: string = ENGINE_OWNER_ONLY_REASON,
    readonly code: EngineRunRefusal['code'] = ENGINE_OWNER_ONLY_CODE,
  ) {
    super(reason, 'permission_denied');
    this.name = 'EngineOwnerOnlyError';
  }
}

const RUN_REFUSAL_CODES: ReadonlySet<string> = new Set([
  ENGINE_OWNER_ONLY_CODE,
  OWNER_ANSWERS_FIRST_CODE,
  ACCESS_ENDED_CODE,
]);
/** They name nobody, so whoever reads the chat may read them. */
const RUN_REFUSAL_REASONS: ReadonlySet<string> = new Set([
  ENGINE_OWNER_ONLY_REASON,
  OWNER_ANSWERS_FIRST_MESSAGE,
  ACCESS_ENDED_REASON,
  ACCESS_WAITS_REASON,
]);

/**
 * What a refused message may say beside it, where others read it too: a fixed
 * sentence from here, never another caller's own words.
 */
export function whoMayGoOnRefusal(
  error: unknown,
): EngineRunRefusal | undefined {
  if (!(error instanceof Error) || !('code' in error)) return undefined;
  return RUN_REFUSAL_CODES.has(error.code as string) &&
    RUN_REFUSAL_REASONS.has(error.message)
    ? {
        code: error.code as EngineRunRefusal['code'],
        reason: error.message,
      }
    : undefined;
}

/** Refuses a run {@link engineRunRefusal} refuses, before anything starts. */
export function assertEngineRunAllowed(question: EngineRunQuestion): void {
  const refusal = engineRunRefusal(question);
  if (refusal) throw new EngineOwnerOnlyError(refusal.reason, refusal.code);
}
