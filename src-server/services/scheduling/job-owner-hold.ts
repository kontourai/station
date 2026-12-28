/**
 * Whose automations run. An Agent answers only this Station's owner, so an
 * automation runs only when the owner set it up or took it over. One nobody is
 * recorded for (made before Station kept that) is the owner's while they are
 * alone here; with other people on the Station it could be anybody's.
 *
 * A held automation is never turned off or removed for it: it stays as it was,
 * says why it won't run, and the owner can take it over.
 */
import type {
  SchedulerAutomationCreator,
  SchedulerJobWontRun,
} from '@kontourai/station-contracts/scheduler';
import { SCHEDULER_STARTER_CHECK_JOB_NAME } from './scheduler-ledger.js';

export interface JobOwnership {
  /** Who an automation taken over, or left without a creator, belongs to. */
  readonly owner: SchedulerAutomationCreator;
  /** Whether a recorded creator is this Station's owner. */
  isOwner(creatorId: string): boolean;
  /**
   * Whether the owner is still asked whose this creator is. Until this
   * computer's own login is known, such a phone counts as theirs and may set
   * automations up; none of them runs on that alone.
   */
  isAsked?(creatorId: string): boolean;
  /**
   * Whether a creator that isn't known for the owner may be them: a phone that
   * was deleted long ago, their own login. It is theirs only if nobody else
   * was ever here either.
   */
  mayBeOwners?(creatorId: string): boolean;
  /** Whether anything says that somebody else ever was here. A throw: yes. */
  othersEver?(): boolean;
  /** Whether somebody else is on this Station now. A throw counts as yes. */
  othersHere(): boolean;
}

export const JOB_IS_THE_OWNERS_TO_SET =
  "Only this Station's owner can do this: an automation runs an Agent, and an Agent answers only its owner.";

export const JOB_WONT_RUN_REASON: Record<SchedulerJobWontRun, string> = {
  'another-person':
    "Won't run: somebody other than this Station's owner set this up, and an Agent answers only its owner.",
  'no-creator':
    "Won't run: Station doesn't know who set this up, so it can't tell whether it is its owner's.",
};

/**
 * One reading of the rule. The people are looked up at most once, and only for
 * an automation without a creator.
 */
export function jobOwnerHolds(
  ownership: JobOwnership | undefined,
): (job: {
  readonly name: string;
  readonly createdBy?: { readonly userId: string };
}) => SchedulerJobWontRun | undefined {
  let others: boolean | undefined;
  let ever: boolean | undefined;
  return (job) => {
    if (!ownership) return undefined;
    if (job.createdBy && !unsure(ownership, job.createdBy.userId))
      return ownersOwn(ownership, job.createdBy.userId)
        ? undefined
        : 'another-person';
    // Station's own check, which nobody sets up and only a person starts.
    if (!job.createdBy && job.name === SCHEDULER_STARTER_CHECK_JOB_NAME)
      return undefined;
    const held = job.createdBy
      ? (ever ??= othersEver(ownership))
      : (others ??= othersHere(ownership));
    return held ? 'no-creator' : undefined;
  };
}

function ownersOwn(ownership: JobOwnership, creatorId: string): boolean {
  try {
    return ownership.isOwner(creatorId);
  } catch {
    // Unknown is not the owner's.
    return false;
  }
}

/** Whether only being alone here makes this creator the owner. */
function unsure(ownership: JobOwnership, creatorId: string): boolean {
  if (ownersOwn(ownership, creatorId)) return isAsked(ownership, creatorId);
  try {
    return ownership.mayBeOwners?.(creatorId) === true;
  } catch {
    return false;
  }
}

/** A throw counts as yes: such a job is held and not run. */
function isAsked(ownership: JobOwnership, creatorId: string): boolean {
  try {
    return ownership.isAsked?.(creatorId) === true;
  } catch {
    return true;
  }
}

/**
 * Whether being alone makes this job the owner's, and is to be recorded so:
 * nobody is recorded for it, or somebody who can't be told from the owner.
 */
export function becomesOwners(
  ownership: JobOwnership,
): (job: {
  readonly name: string;
  readonly createdBy?: { readonly userId: string };
}) => boolean {
  const wontRun = jobOwnerHolds(ownership);
  return (job) =>
    (job.createdBy
      ? unsure(ownership, job.createdBy.userId)
      : job.name !== SCHEDULER_STARTER_CHECK_JOB_NAME) &&
    wontRun(job) === undefined;
}

function othersHere(ownership: JobOwnership): boolean {
  try {
    return ownership.othersHere();
  } catch {
    return true;
  }
}

/** Whether somebody else is, or ever was, here. */
function othersEver(ownership: JobOwnership): boolean {
  if (othersHere(ownership)) return true;
  try {
    return ownership.othersEver?.() ?? true;
  } catch {
    return true;
  }
}
