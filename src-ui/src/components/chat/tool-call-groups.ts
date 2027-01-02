/**
 * The CLASSIFICATION half of tool-call batching: turning a run of
 * consecutive tool-call parts (from `tool-call-runs.ts`) into a
 * `ToolCallGroup` — per-call kind/label plus a human batch summary. Kept
 * intentionally pure (no React, no DOM) so the classification and summary
 * math is unit-testable in isolation, mirroring the pattern in
 * `chat-dock/dockSnap.ts`.
 *
 * This module is only imported by the lazily-loaded `ToolCallBatch` chunk
 * (and by this file's own tests) — never eagerly by
 * `MessageContent.tsx`/`StreamingMessage.tsx`, which only need the cheap
 * structural split in `tool-call-runs.ts` to decide whether a run needs
 * batching at all. See that module's doc comment for why the split exists.
 *
 * Per-call labeling (the verb taxonomy, target extraction) lives in
 * `tool-call-labels.ts` — the eager collapsed activity row needs it too
 * (archive#2652 redesign) — and is composed here; only the multi-call
 * summary phrasing ("Read 2 files, ran 2 commands") is batch-specific.
 */
import {
  ENGINE_ACTIVITY_ORDER,
  ENGINE_ACTIVITY_SUMMARY,
} from '@kontourai/station-contracts/engine-tool-phrases';
import {
  callLabel,
  classifyToolCall,
  engineToolActivityOf,
  isToolCallActive,
  isToolCallAwaitingApproval,
  isToolCallBatchPending,
  RAN_EVEN_WHEN_FAILED,
  type StationCallNaming,
  type ToolCallKind,
  type ToolCallPhase,
  toolCallPhase,
  toolCallServerLabel,
} from './tool-call-labels';
import type { ToolCallLike, ToolCallRun } from './tool-call-runs';
import { toolDisplayView } from './tool-display-view';

export type { ToolCallKind, ToolCallLike };

const plural = (count: number, one: string, many: string) =>
  `${count} ${count === 1 ? one : many}`;

/**
 * One kind's segment of the inventory phrase, per tense. `done` is a verb
 * phrase; `pending` is a bare noun phrase, because a batch that is still
 * running, or holds a proposed, cancelled, denied or unresolved call, cannot
 * take a verb that claims the work happened — and the bare infinitive ("Run
 * 2 commands", "search 1 search") read as an instruction. Searches take
 * "ran", never "searched 2 searches".
 */
const KIND_PHRASES: Record<
  ToolCallKind,
  Record<'done' | 'pending', (count: number) => string>
> = {
  read: {
    done: (n) => `Read ${plural(n, 'file', 'files')}`,
    pending: (n) => plural(n, 'file read', 'file reads'),
  },
  write: {
    done: (n) => `Edited ${plural(n, 'file', 'files')}`,
    pending: (n) => plural(n, 'file edit', 'file edits'),
  },
  delete: {
    done: (n) => `Deleted ${plural(n, 'file', 'files')}`,
    pending: (n) => plural(n, 'file deletion', 'file deletions'),
  },
  exec: {
    done: (n) => `Ran ${plural(n, 'command', 'commands')}`,
    pending: (n) => plural(n, 'command', 'commands'),
  },
  search: {
    done: (n) => `Ran ${plural(n, 'search', 'searches')}`,
    pending: (n) => plural(n, 'search', 'searches'),
  },
  station: {
    done: (n) => `Used ${plural(n, 'Station tool', 'Station tools')}`,
    pending: (n) => plural(n, 'Station tool call', 'Station tool calls'),
  },
  other: {
    done: (n) => `Used ${plural(n, 'tool', 'tools')}`,
    pending: (n) => plural(n, 'tool call', 'tool calls'),
  },
};

/** Fixed rendering order for multi-kind summaries — stable output, not
 * insertion order (which would make the summary depend on call order). */
const KIND_ORDER: ToolCallKind[] = [
  'read',
  'write',
  'delete',
  'exec',
  'search',
  'station',
  'other',
];

function toolNameOf(part: ToolCallLike): string {
  return toolDisplayView(part).toolName;
}

interface ClassifiedToolCall<P extends ToolCallLike = ToolCallLike> {
  part: P;
  /** Index of this call within the original content-parts array. */
  index: number;
  kind: ToolCallKind;
  /** e.g. "Read app.tsx", "Ran <short command>". */
  label: string;
  /**
   * For an `other` call, what the batch summary calls it: an engine built-in
   * activity ("plan") or another server ("server:GitHub"). Calls without one
   * are counted as "tools".
   */
  activity?: string;
  phase: ToolCallPhase;
  inProgress: boolean;
  /** The call reached a failure terminal (error text or an error state). */
  failed: boolean;
  /** A failed call that a LATER call in the same list retried successfully
   * with the same tool and identical arguments ({@link recoveredFailures}). */
  recovered: boolean;
  /** The session ended with the call still open, so whether it ran is
   * unknown (station#1558's `unresolved` terminal). Neither in progress nor
   * done — the batch header's verb has to account for it separately from
   * both (station#1569 item 3). */
  unresolved: boolean;
  /** Live path only: the call is waiting on an explicit grant. */
  awaitingApproval: boolean;
  denied: boolean;
  cancelled: boolean;
}

export interface ToolCallGroup<P extends ToolCallLike = ToolCallLike> {
  type: 'tool-call-group';
  /** Stable React key: the first call's id when present, else a position key. */
  key: string;
  calls: ClassifiedToolCall<P>[];
  /**
   * Collapsed-button copy: the run's inventory, never the current call. A
   * run still executing reads "4 commands · 2 done · 1 running" (the noun
   * inventory — nothing is past tense until every call settled — plus how
   * many have and how many run now; the badges count the rest, each call
   * once);
   * a settled one "Ran 4 commands". What is running right now is shown by
   * {@link ToolCallGroup.activeCalls}' own rows, so this line never swaps
   * its words as calls start and finish.
   */
  summary: string;
  /**
   * Inventory phrase for the sheet title — "Read 2 files, ran 2 commands" /
   * "4 commands" / the solo label, without the progress count.
   */
  aggregateSummary: string;
  inProgress: boolean;
  /** The calls executing right now ({@link isToolCallActive}), in order. */
  activeCalls: ClassifiedToolCall<P>[];
  /** Calls with any outcome (neither active nor awaiting a grant). */
  settledCount: number;
  /** How many of this run's calls failed and were NOT recovered by a later
   * identical call — a collapsed batch must disclose failure without being
   * opened (archive#2652 redesign). */
  failedCount: number;
  /** Failed calls a later identical call recovered. Disclosed neutrally: the
   * failure still happened, but it is not the run's outcome. */
  recoveredCount: number;
  /** How many of this run's calls have no result: ended `unresolved`, or
   * started with no outcome in a turn that is over. Disclosed for the same
   * reason `failedCount` is: the summary's verb alone cannot say that some of
   * these calls may never have run, and a reader who does not open the batch
   * would otherwise be told nothing (station#1569 item 3). */
  unresolvedCount: number;
  unknownOutcomeCount: number;
  /** How many of this run's calls are waiting on an explicit grant. Same
   * collapsed-visible duty as `failedCount`: collapsing 2+ calls would
   * otherwise hide Allow once / Deny behind the sheet. */
  awaitingApprovalCount: number;
  deniedCount: number;
  cancelledCount: number;
  /** Reasoning and narration folded among the calls (`foldTurnWork`), in original order. */
  interludes: { part: P; index: number }[];
}

/** What {@link recoveredFailures} needs to know about one call. */
export interface RetryEvidence {
  toolName: string;
  args: unknown;
  failed: boolean;
  /** Observed successful completion (`toolCallPhase(...) === 'done'`). */
  succeeded: boolean;
}

/** Structural equality for JSON-shaped tool arguments. */
function sameArgs(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || !a || !b) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const aKeys = Object.keys(a);
  const bKeys = Object.keys(b);
  if (aKeys.length !== bKeys.length) return false;
  return aKeys.every(
    (key) =>
      Object.hasOwn(b, key) &&
      sameArgs(
        (a as Record<string, unknown>)[key],
        (b as Record<string, unknown>)[key],
      ),
  );
}

/**
 * Which failed calls were recovered: a failure counts as recovered only when
 * a LATER call in the same list ran the same tool with deep-equal arguments
 * and completed successfully. Calls with no arguments on record never match:
 * nothing shows they were the same call. A retry with different arguments, a later
 * identical call that also failed (or never finished), or an earlier success
 * does not recover it. Returns one flag per input call, in order.
 */
export function recoveredFailures(calls: readonly RetryEvidence[]): boolean[] {
  return calls.map(
    (call, position) =>
      call.failed &&
      calls
        .slice(position + 1)
        .some(
          (later) =>
            later.succeeded &&
            call.args != null &&
            later.args != null &&
            later.toolName === call.toolName &&
            sameArgs(later.args, call.args),
        ),
  );
}

function classifyCall<P extends ToolCallLike>(
  part: P,
  index: number,
  naming: Pick<StationCallNaming, 'sessionTitle'> = {},
): Omit<ClassifiedToolCall<P>, 'recovered'> {
  const toolName = toolNameOf(part);
  const { args, error, result } = toolDisplayView(part);
  const kind = classifyToolCall({
    toolName,
    toolKind: part.toolKind,
    args,
    server: part.server,
  });
  const phase = toolCallPhase(part);
  const inProgress = isToolCallActive(part);
  const unresolved = part.state === 'unresolved';
  const awaitingApproval = isToolCallAwaitingApproval(part);
  const denied =
    part.approvalStatus === 'user-denied' ||
    part.approvalStatus === 'policy-denied';
  const cancelled =
    (part.cancelled === true || part.state === 'cancelled') && !denied;
  const failed =
    (Boolean(toolDisplayView(part).error) || part.state === 'error') && !denied;
  const label = callLabel(kind, toolName, args, phase, {
    server: part.server,
    title: part.toolTitle,
    error,
    result,
    refusal: part.stationControlRefusal,
    ...naming,
  });
  const activity =
    kind === 'other'
      ? otherActivity(toolName, part.server, part.toolServerTitle, args)
      : '';
  return {
    part,
    index,
    kind,
    label,
    ...(activity ? { activity } : {}),
    phase,
    inProgress,
    failed,
    unresolved,
    awaitingApproval,
    denied,
    cancelled,
  };
}

const SERVER_ACTIVITY = 'server:';

function otherActivity(
  toolName: string,
  server: unknown,
  serverTitle: unknown,
  args: unknown,
): string {
  const builtin = engineToolActivityOf(toolName, server, args);
  if (builtin) return builtin;
  const label = toolCallServerLabel(toolName, server, serverTitle);
  return label ? `${SERVER_ACTIVITY}${label}` : '';
}

/** One `other` activity's segment: an engine activity or another server. */
function activityPhrase(
  activity: string,
  tense: 'done' | 'pending',
  count: number,
): string {
  if (activity.startsWith(SERVER_ACTIVITY)) {
    const server = activity.slice(SERVER_ACTIVITY.length);
    if (tense === 'pending')
      return plural(count, `${server} call`, `${server} calls`);
    return count === 1 ? `Used ${server}` : `Used ${server} ${count} times`;
  }
  const summary =
    ENGINE_ACTIVITY_SUMMARY[activity as keyof typeof ENGINE_ACTIVITY_SUMMARY];
  return summary ? summary[tense](count) : KIND_PHRASES.other[tense](count);
}

/** Engine activities in their fixed order, then servers by name: stable
 * output, never call order. */
function activityRank(activity: string): [number, string] {
  const order = (ENGINE_ACTIVITY_ORDER as readonly string[]).indexOf(activity);
  return order >= 0
    ? [order, '']
    : [ENGINE_ACTIVITY_ORDER.length, activity.toLowerCase()];
}

/** The `other` kind's segments: each named activity, then the rest as
 * "tools". */
function otherSegments(
  calls: ClassifiedToolCall[],
  tense: 'done' | 'pending',
): { phrase: string; tense: 'done' | 'pending' }[] {
  const byActivity = new Map<string, ClassifiedToolCall[]>();
  for (const call of calls) {
    const key = call.activity ?? '';
    byActivity.set(key, [...(byActivity.get(key) ?? []), call]);
  }
  const named = [...byActivity.keys()].filter(Boolean).sort((a, b) => {
    const [ra, na] = activityRank(a);
    const [rb, nb] = activityRank(b);
    return ra - rb || na.localeCompare(nb);
  });
  const segmentTense = (group: ClassifiedToolCall[]) =>
    // A failed call of an unknown tool claims no change (see below).
    tense === 'done' && group.every((call) => call.failed) ? 'pending' : tense;
  const segments = named.map((activity) => {
    const group = byActivity.get(activity)!;
    const groupTense = segmentTense(group);
    return {
      phrase: activityPhrase(activity, groupTense, group.length),
      tense: groupTense,
    };
  });
  const rest = byActivity.get('');
  if (rest) {
    const restTense = segmentTense(rest);
    segments.push({
      phrase: KIND_PHRASES.other[restTense](rest.length),
      tense: restTense,
    });
  }
  return segments;
}

type CallBucket =
  | 'awaiting'
  | 'denied'
  | 'cancelled'
  | 'running'
  | 'retried'
  | 'failed'
  | 'done'
  | 'no-result'
  | 'outcome-unknown';

/** The one count a call adds to its batch header, by precedence. */
function callBucket(call: ClassifiedToolCall): CallBucket {
  if (call.awaitingApproval) return 'awaiting';
  if (call.denied) return 'denied';
  if (call.cancelled) return 'cancelled';
  if (call.inProgress) return 'running';
  if (call.recovered) return 'retried';
  if (call.failed) return 'failed';
  if (call.phase === 'done') return 'done';
  // Ended unresolved, or started with no outcome in a turn that is over:
  // its row reads "No result recorded".
  return call.part.state === 'outcome-unknown'
    ? 'outcome-unknown'
    : 'no-result';
}

/** Joins per-kind segments the way the owner-supplied examples read: plain
 * comma separation, no trailing "and" ("Read 2 files, ran 2 commands"). */
function summarizeCalls(
  calls: ClassifiedToolCall[],
  inProgress: boolean,
  pending: boolean,
): string {
  if (calls.length === 1) {
    const suffix = inProgress && !pending ? '…' : '';
    return `${calls[0].label}${suffix}`;
  }

  const counts = new Map<ToolCallKind, number>();
  const failures = new Map<ToolCallKind, number>();
  for (const call of calls) {
    counts.set(call.kind, (counts.get(call.kind) ?? 0) + 1);
    if (call.failed)
      failures.set(call.kind, (failures.get(call.kind) ?? 0) + 1);
  }

  // Past tense only once every call settled: a run still executing takes
  // the noun inventory, and the progress count says how far along it is.
  const tense = pending || inProgress ? 'pending' : 'done';
  const segments: string[] = [];
  const push = (phrase: string, phraseTense: 'done' | 'pending') =>
    segments.push(
      segments.length === 0 || phraseTense === 'pending'
        ? phrase
        : `${phrase[0]!.toLowerCase()}${phrase.slice(1)}`,
    );
  for (const kind of KIND_ORDER) {
    const count = counts.get(kind) ?? 0;
    if (count === 0) continue;
    if (kind === 'other') {
      for (const segment of otherSegments(
        calls.filter((call) => call.kind === 'other'),
        tense,
      ))
        push(segment.phrase, segment.tense);
      continue;
    }
    // station#1569 (item 3): a batch that includes an unresolved OR proposed
    // call cannot take past or progressive tense — both claim work the
    // expanded rows refuse. It takes the noun inventory; the count badges
    // name which calls did not run.
    //
    // A write, delete or unknown kind whose every call failed claims no
    // change: "Edited 2 files" would say an edit landed when none did, so it
    // takes the same noun inventory, as its rows take the bare verb. One
    // success keeps the completed phrase; the failed badge counts the rest.
    // Commands, reads and searches keep the completed phrase: it only says
    // they ran (`RAN_EVEN_WHEN_FAILED`).
    const kindTense =
      tense === 'done' &&
      !RAN_EVEN_WHEN_FAILED.has(kind) &&
      failures.get(kind) === count
        ? 'pending'
        : tense;
    push(KIND_PHRASES[kind][kindTense](count), kindTense);
  }

  return segments.join(', ');
}

/** Classifies a single run (from `splitToolCallRuns`) into a `ToolCallGroup`
 * — the per-call kind/label plus the batch's human summary. This is what
 * the lazily-loaded `ToolCallBatch` calls once it actually needs to render
 * a multi-call batch. */
export function classifyToolCallRun<P extends ToolCallLike>(
  run: ToolCallRun<P>,
  naming: Pick<StationCallNaming, 'sessionTitle'> = {},
): ToolCallGroup<P> {
  const classified = run.calls.map(({ part, index }) =>
    classifyCall(part, index, naming),
  );
  const recovered = recoveredFailures(
    classified.map((call) => {
      const view = toolDisplayView(call.part);
      return {
        toolName: view.toolName,
        args: view.args,
        failed: call.failed,
        succeeded: call.phase === 'done',
      };
    }),
  );
  const calls: ClassifiedToolCall<P>[] = classified.map((call, position) => ({
    ...call,
    recovered: recovered[position]!,
  }));
  const inProgress = calls.some((c) => c.inProgress);
  // #4266: every call is counted exactly once, so the header's counts add up
  // to the run: "9 commands · 6 done · 1 running" plus "2 failed".
  const buckets = new Map<CallBucket, number>();
  for (const call of calls) {
    const bucket = callBucket(call);
    buckets.set(bucket, (buckets.get(bucket) ?? 0) + 1);
  }
  const count = (bucket: CallBucket) => buckets.get(bucket) ?? 0;
  const unresolvedCount = count('no-result');
  const unknownOutcomeCount = count('outcome-unknown');
  const awaitingApprovalCount = count('awaiting');
  // A call with no observed outcome at all (started, no terminal — the
  // durable projection's `state: 'call'`, e.g. the open turn's running call
  // when the transcript window renders it) cannot take the past tense
  // either: "Ran 2 commands" claimed a command that was still running. A
  // plain failure does not make the batch pending: its badge is the
  // disclosure, and `summarizeCalls` decides its own kind's tense.
  const pending = calls.some(
    (c) =>
      isToolCallBatchPending(c.part) || (c.phase === 'unresolved' && !c.failed),
  );
  const reasoningCount =
    run.interludes?.filter(({ part }) => part.type === 'reasoning').length ?? 0;
  const aggregateSummary = [
    summarizeCalls(calls, inProgress, pending),
    ...(reasoningCount > 0
      ? [
          `${reasoningCount} reasoning ${reasoningCount === 1 ? 'step' : 'steps'}`,
        ]
      : []),
  ].join(' · ');
  const activeCalls = calls.filter((c) => c.inProgress);
  const settledCount = calls.filter(
    (c) => !c.inProgress && !c.awaitingApproval,
  ).length;
  // "Done" is a call that finished successfully: a failed, cancelled or
  // denied one is not done, and wears its own badge instead.
  const doneCount = count('done');
  const runningCount = count('running');
  // The progress counts belong to a multi-call run in flight (a solo call's
  // label already says it is running): how many finished ("0 done" says
  // nothing) and how many run now. A run waiting on a grant leads with that
  // badge.
  const summary =
    inProgress && calls.length > 1 && awaitingApprovalCount === 0
      ? [
          aggregateSummary,
          ...(doneCount > 0 ? [`${doneCount} done`] : []),
          `${runningCount} running`,
        ].join(' · ')
      : aggregateSummary;
  const failedCount = count('failed');
  const recoveredCount = count('retried');
  const deniedCount = count('denied');
  const cancelledCount = count('cancelled');
  return {
    type: 'tool-call-group',
    key: run.key,
    calls,
    summary,
    aggregateSummary,
    inProgress,
    activeCalls,
    settledCount,
    failedCount,
    recoveredCount,
    unresolvedCount,
    unknownOutcomeCount,
    awaitingApprovalCount,
    deniedCount,
    cancelledCount,
    interludes: run.interludes ?? [],
  };
}
