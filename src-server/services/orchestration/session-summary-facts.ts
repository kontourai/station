import type {
  OrchestrationDelegationContext,
  OwnedSessionActivity,
} from '@kontourai/station-contracts/orchestration';
import type { ProviderSession } from '@kontourai/station-contracts/provider';
import type { CanonicalRuntimeEvent } from '@kontourai/station-contracts/runtime-events';
import {
  activeTurnIdForEvents,
  type LifecycleProjection,
  projectSessionLifecycle,
} from './session-lifecycle-service.js';

const ATTACHED_SESSION_PROJECT_SLUG_MAX_LENGTH = 512;
/** archive#1462: bounds the candidate list replayed out of event metadata. */
const ATTACHED_SESSION_PROJECT_CANDIDATES_MAX = 16;

// The history worker and full Session summaries share the event fold. The
// caller supplies events after completed-turn recovery filtering.
export function foldSessionSummaryFacts(
  base: Pick<ProviderSession, 'status' | 'controlMode'>,
  events: CanonicalRuntimeEvent[],
) {
  const foldedLifecycle: LifecycleProjection = projectSessionLifecycle({
    session: base,
    events,
  });
  const delegation = extractDelegationContext(events);
  const controlMode = base.controlMode ?? 'station-owned';
  const attachedAttribution =
    controlMode === 'read-only-attached'
      ? extractAttachedSessionAttribution(events)
      : undefined;
  const projectSlug =
    delegation?.projectSlug ??
    (controlMode === 'read-only-attached'
      ? attachedAttribution?.state === 'attributed'
        ? attachedAttribution.slug
        : undefined
      : foldedLifecycle.projectSlug);
  return {
    foldedLifecycle,
    delegation,
    controlMode,
    attachedAttribution,
    projectSlug,
    effectiveSelection: extractEffectiveModelSelection(events),
    reportedModel: extractReportedModel(events),
    hasActiveTurn:
      !foldedLifecycle.turnObservationLost &&
      activeTurnIdForEvents(events) !== undefined,
  };
}

export function hasActiveOwnedWork(ownedWork: OwnedSessionActivity) {
  return ownedWork.runningChildCount > 0 || ownedWork.pendingStopCount > 0;
}

export function effectiveModelBoundary(event: CanonicalRuntimeEvent): {
  effectiveModel?: string;
  effectiveModelOptions?: Record<string, string | number | boolean>;
  boundary: boolean;
} {
  if (
    event.method !== 'turn.started' &&
    event.method !== 'session.configured'
  ) {
    return { boundary: false };
  }
  const metadata =
    event.metadata && typeof event.metadata === 'object'
      ? event.metadata
      : undefined;
  const effectiveModel = stringMeta(metadata, 'effectiveModel');
  const rawOptions = metadata?.effectiveModelOptions;
  const effectiveModelOptions =
    rawOptions && typeof rawOptions === 'object' && !Array.isArray(rawOptions)
      ? Object.fromEntries(
          Object.entries(rawOptions)
            .slice(0, 16)
            .filter(
              (entry): entry is [string, string | number | boolean] =>
                entry[0].length <= 128 &&
                (typeof entry[1] === 'string' ||
                  (typeof entry[1] === 'number' && Number.isFinite(entry[1])) ||
                  typeof entry[1] === 'boolean') &&
                (typeof entry[1] !== 'string' || entry[1].length <= 128),
            ),
        )
      : undefined;
  const boundary =
    Boolean(effectiveModel) ||
    Object.keys(effectiveModelOptions ?? {}).length > 0;
  return {
    boundary,
    ...(effectiveModel ? { effectiveModel } : {}),
    ...(effectiveModel
      ? { effectiveModelOptions: effectiveModelOptions ?? {} }
      : {}),
  };
}

function extractEffectiveModelSelection(events: CanonicalRuntimeEvent[]): {
  effectiveModel?: string;
  effectiveModelOptions?: Record<string, string | number | boolean>;
} {
  for (const event of [...events].reverse()) {
    const selection = effectiveModelBoundary(event);
    if (selection.boundary) {
      return {
        ...(selection.effectiveModel
          ? { effectiveModel: selection.effectiveModel }
          : {}),
        ...(selection.effectiveModel
          ? { effectiveModelOptions: selection.effectiveModelOptions ?? {} }
          : {}),
      };
    }
  }
  return {};
}

/**
 * archive#1182: the latest independently-reported model identity, scanned
 * across every event method an adapter might carry `metadata.reportedModel`
 * on — `session.configured` (Codex's thread/start response, an ACP agent's
 * `model`-category config option), `turn.started` (unused today, reserved
 * for a future per-turn-confirmed-before-start signal), and `turn.completed`
 * (the Claude Agent SDK's per-turn assistant-message model, only known once
 * the turn's API response has arrived). Deliberately never falls back to
 * `effectiveModel` — an absent result here means "this engine did not
 * report," not "assume the requested value."
 *
 * archive#1182 fix round (review-found HIGH): a plain reverse scan can walk
 * straight past a model switch and surface a `reportedModel` that belongs to
 * a superseded model generation — e.g. Codex's archive#903 restatement republishes
 * `session.configured` with the new `model` but no `metadata` at all, and
 * Claude's `sendTurn` moves `record.session.model` with no republish, so the
 * new model only shows up via the next `turn.started`'s `effectiveModel`.
 * Either way, once we hit (scanning newest-first) a `session.configured` or
 * `turn.started` that establishes a fresh `effectiveModel` but does NOT carry
 * its own `reportedModel`, that event marks the boundary of the current
 * model generation: every `reportedModel` further back belongs to a prior
 * generation and must not be surfaced as if it confirms the current one. Stop
 * there and report absent rather than keep scanning into older history.
 */
export function extractReportedModel(
  events: CanonicalRuntimeEvent[],
): string | undefined {
  for (const event of [...events].reverse()) {
    if (
      event.method !== 'turn.started' &&
      event.method !== 'session.configured' &&
      event.method !== 'turn.completed'
    ) {
      continue;
    }
    const metadata =
      event.metadata && typeof event.metadata === 'object'
        ? event.metadata
        : undefined;
    const reportedModel = stringMeta(metadata, 'reportedModel');
    if (reportedModel) return reportedModel;
    if (effectiveModelBoundary(event).boundary) {
      // A fresh effectiveModel with no reportedModel of its own: everything
      // older belongs to a superseded model. Report absent, not stale.
      return undefined;
    }
  }
  return undefined;
}

type AttachedSessionAttribution =
  | { state: 'attributed'; slug: string }
  | { state: 'ambiguous'; candidates: string[]; omittedCandidates?: number };

/**
 * archive#1462: the attached-session envelope's attribution, as of the LATEST
 * `session.configured` that expresses one.
 *
 * The two states are read by ONE backwards scan on purpose. Reading them
 * separately — "newest event with a slug" and, only if that found nothing,
 * "newest event marked ambiguous" — makes an older slug outrank a newer
 * ambiguity marker, which is precisely the direction that lets a stale
 * arbitrary winner survive a correction (fix round; the follow service's
 * `attributionFingerprint` is the write-side half). An event that expresses
 * neither (a legacy envelope, or one whose slug/candidates fail the bounds
 * below) is not an attribution and is skipped, so the scan keeps looking
 * further back rather than reporting "unattributed" on a malformed record.
 */
export function extractAttachedSessionAttribution(
  events: CanonicalRuntimeEvent[],
): AttachedSessionAttribution | undefined {
  for (const event of [...events].reverse()) {
    if (event.method !== 'session.configured') continue;
    const metadata =
      event.metadata && typeof event.metadata === 'object'
        ? event.metadata
        : undefined;
    const projectSlug = stringMeta(metadata, 'projectSlug');
    if (
      projectSlug &&
      projectSlug.length <= ATTACHED_SESSION_PROJECT_SLUG_MAX_LENGTH
    ) {
      return { state: 'attributed', slug: projectSlug };
    }
    const marker = stringMeta(metadata, 'projectAttribution');
    // #3386: the follow service found no project for this session and said
    // so. It is the newest statement, so nothing older is read past it — the
    // same precedence the writer's stored fingerprint uses.
    if (marker === 'unattributed') return undefined;
    if (marker !== 'ambiguous') continue;
    const raw = metadata?.projectCandidates;
    if (!Array.isArray(raw)) continue;
    const named = raw.filter(
      (value): value is string =>
        typeof value === 'string' &&
        value.length > 0 &&
        value.length <= ATTACHED_SESSION_PROJECT_SLUG_MAX_LENGTH,
    );
    const candidates = named.slice(0, ATTACHED_SESSION_PROJECT_CANDIDATES_MAX);
    if (candidates.length === 0) continue;
    // archive#1462 fix round: rendering 16 of 20 names as if that were the
    // whole list is an honesty gap inside the honesty feature. Carry the
    // count that did not fit so the surface can say so.
    const omitted = named.length - candidates.length;
    return {
      state: 'ambiguous',
      candidates,
      ...(omitted > 0 ? { omittedCandidates: omitted } : {}),
    };
  }
  return undefined;
}

export function extractDelegationContext(
  events: CanonicalRuntimeEvent[],
): OrchestrationDelegationContext | undefined {
  for (const event of [...events].reverse()) {
    if (
      event.method !== 'session.configured' &&
      event.method !== 'session.started'
    ) {
      continue;
    }
    const metadata =
      event.metadata && typeof event.metadata === 'object'
        ? event.metadata
        : undefined;
    const taskId = stringMeta(metadata, 'taskId');
    if (!taskId) continue;
    return {
      taskId,
      ...(delegationEnvironmentKind(metadata)
        ? { environmentKind: delegationEnvironmentKind(metadata) }
        : {}),
      ...(stringMeta(metadata, 'environmentId')
        ? { environmentId: stringMeta(metadata, 'environmentId') }
        : {}),
      ...(stringMeta(metadata, 'environmentName')
        ? { environmentName: stringMeta(metadata, 'environmentName') }
        : {}),
      ...(stringMeta(metadata, 'connectionId')
        ? { connectionId: stringMeta(metadata, 'connectionId') }
        : {}),
      ...(delegationTargetKind(metadata)
        ? { targetKind: delegationTargetKind(metadata) }
        : {}),
      ...(stringMeta(metadata, 'targetId')
        ? { targetId: stringMeta(metadata, 'targetId') }
        : {}),
      ...(stringMeta(metadata, 'projectSlug')
        ? { projectSlug: stringMeta(metadata, 'projectSlug') }
        : {}),
      ...(delegationProjectSlugJoin(metadata)
        ? { projectSlugJoin: delegationProjectSlugJoin(metadata) }
        : {}),
      ...(stringMeta(metadata, 'parentTaskId')
        ? { parentTaskId: stringMeta(metadata, 'parentTaskId') }
        : {}),
      ...(stringMeta(metadata, 'delegationTitle')
        ? { title: stringMeta(metadata, 'delegationTitle') }
        : {}),
      ...(delegationMode(metadata) ? { mode: delegationMode(metadata) } : {}),
    };
  }
  return undefined;
}

/**
 * archive#3408: `'agent'` is the ONLY value either launch writer puts in the
 * binding event — `station-control-delegation.ts`'s delegated-task start and
 * `execution-target-execution.ts`'s foreground dispatch both write it. This
 * allowlist accepted only `'station-agent'|'agent-app'`, so the projected
 * delegation record for a locally-launched task carried no target binding at
 * all, and `station delegate events` (which reads this projection) refused the
 * caller's own task while `station delegate status` (which reads the raw
 * binding event) accepted it.
 */
function delegationTargetKind(
  metadata: Record<string, unknown> | undefined,
): 'station-agent' | 'agent-app' | 'agent' | undefined {
  const value = metadata?.targetKind;
  return value === 'station-agent' || value === 'agent-app' || value === 'agent'
    ? value
    : undefined;
}

/**
 * archive#1463: an unrecognised value is dropped rather than passed through —
 * a durable record written by a newer Station must not surface a join state
 * this Station cannot describe, and absence already has a defined meaning
 * ("recorded before this field existed").
 */
function delegationProjectSlugJoin(
  metadata: Record<string, unknown> | undefined,
): OrchestrationDelegationContext['projectSlugJoin'] {
  const value = metadata?.projectSlugJoin;
  return value === 'local' ||
    value === 'directory-corroborated' ||
    value === 'unverified-cross-machine'
    ? value
    : undefined;
}

function delegationEnvironmentKind(
  metadata: Record<string, unknown> | undefined,
): OrchestrationDelegationContext['environmentKind'] {
  const value = metadata?.environmentKind;
  return value === 'current' || value === 'ssh' || value === 'peer'
    ? value
    : undefined;
}

export function stringMeta(
  metadata: Record<string, unknown> | undefined,
  key: string,
): string | undefined {
  const value = metadata?.[key];
  return typeof value === 'string' && value.trim() ? value : undefined;
}

function delegationMode(
  metadata: Record<string, unknown> | undefined,
): string | undefined {
  const delegation = metadata?.delegation;
  if (!delegation || typeof delegation !== 'object') return undefined;
  const mode = (delegation as { mode?: unknown }).mode;
  return typeof mode === 'string' && mode.trim() ? mode : undefined;
}
