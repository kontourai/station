import {
  CONVERSATION_ENGINE_TOKEN_FIGURES,
  CONVERSATION_REPORTED_COST_UNITS_MAX,
  reportsEngineTokens,
} from '@kontourai/station-contracts/runtime';
import type { CanonicalRuntimeEvent } from '@kontourai/station-contracts/runtime-events';
import {
  CUMULATIVE_USAGE_PROVIDERS,
  type DroppedUsageFigure,
  type EngineReportedCostTotal,
  foldUsageEvents,
  type SessionUsageAggregate,
} from './usage-fold.js';

/**
 * What one engine counted across a conversation's lineage (#5389). Its token
 * figures are on that engine's own scale (its tokenizer, its cache
 * accounting), so they are never added to another engine's.
 */
export interface EngineUsageAggregate {
  /** `event.provider` of the engine's Sessions. */
  provider: string;
  inputTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  turns: number;
  toolCalls: number;
  /** The engine's own USD figure; `undefined` = it reported none. */
  reportedCostUsd?: number;
  /** The engine's costs in its own units, one total per unit. */
  reportedCosts?: EngineReportedCostTotal[];
  /** The latest model the engine's Sessions configured. */
  lastModelId?: string;
  lastContextPercentage?: number;
}

/** A conversation's usage: the Session fold's shape, plus each engine's. */
export interface LineageUsageAggregate extends SessionUsageAggregate {
  /** In the order the engines first ran; absent for a Session's own fold. */
  engines?: EngineUsageAggregate[];
  contextAwaiting?: { provider: string };
}

const TOKEN_FIGURES = CONVERSATION_ENGINE_TOKEN_FIGURES;

/**
 * Where a cumulative provider records the native thread its running total
 * counts from, on `session.started` and `session.configured` metadata. Codex
 * writes `codexThreadId` (`codex-adapter.ts`): the thread it started, resumed
 * or forked. A resumed thread keeps its counter; a new thread starts at zero.
 */
const NATIVE_THREAD_METADATA_KEY: ReadonlyMap<string, string> = new Map([
  ['codex', 'codexThreadId'],
]);

/**
 * #5389: one conversation's usage from its execution Sessions' events, in
 * lineage order, kept per engine.
 *
 * Folding the whole lineage as one stream let a running total (Codex) be
 * assigned over what had been counted before it, whether by another engine
 * or by an earlier native thread of the same engine. So Sessions are grouped
 * into runs, each run is folded as one stream with {@link foldUsageEvents}
 * (exactly the Session fold), and runs are combined afterwards:
 *
 * - A provider that reports a running total (`CUMULATIVE_USAGE_PROVIDERS`)
 *   continues a run only on the same native thread: the Session's first
 *   recorded thread id equals an earlier run's last one. Codex writes its
 *   `nativeResumeIdentity: 'matched'` marker only when the thread it opened is
 *   the cursor's (the same id it records as `codexThreadId`), so a real
 *   resume always shows as equal ids. A different thread (a fresh context,
 *   another connection, a refused or dead cursor) starts a new run whose
 *   totals add to the engine's earlier runs. A Session that records no thread
 *   id (a failed start, or history from before this repository's reset)
 *   also starts a new run. Like a Claude Code process start without `nativeSessionResumed`,
 *   absence is read as "not resumed": the error direction is a total that is
 *   visibly too high, never a running total silently replacing spend.
 * - Every other provider continues the run of the Session before it when that
 *   Session ran the same engine. Its tokens add per turn either way, and its
 *   cost already splits at `session.started` by `nativeSessionResumed`, which
 *   keeps a resumed Claude Code cost total from being counted twice.
 *
 * Each engine's runs sum into its {@link EngineUsageAggregate}. The
 * conversation's own token figures are an engine's when it is the only one
 * that reported tokens ({@link reportsEngineTokens}), and absent when several
 * did: engines count tokens on different scales, and a sum would be a figure
 * no engine reported. Turns and tool calls (Station counts them) and costs
 * (per unit, never converted) are summed. Provider and MCP servers come from
 * the run that holds the newest Session. The model and context occupancy come
 * from the newest run that has one among the runs since the last engine
 * change: another engine's model and context are not the ones the next turn
 * uses, so an engine that has not reported them yet has none rather than its
 * predecessor's. A Session with no events has no engine and changes nothing.
 *
 * A module of its own so the cached per-Session fold
 * (`USAGE_PROJECTION_VERSION`, pinned to `usage-fold.ts`) is not invalidated
 * by a change that does not touch it.
 */
export function foldLineageUsageEvents(
  sessions: readonly (readonly CanonicalRuntimeEvent[])[],
  onDroppedFigure?: (dropped: DroppedUsageFigure) => void,
): LineageUsageAggregate {
  const runs = groupRuns(sessions);
  if (runs.length === 0) return foldUsageEvents([]);
  const folds = runs.map(({ provider, events, newestSession }) => ({
    provider,
    newestSession,
    usage: foldUsageEvents(events, onDroppedFigure),
  }));
  const engines = new Map<string, EngineUsageAggregate>();
  for (const { provider, usage } of folds) {
    const engine = engines.get(provider) ?? {
      provider,
      turns: 0,
      toolCalls: 0,
    };
    engines.set(provider, addRunUsage(engine, usage));
  }
  const perEngine = [...engines.values()];
  // A Session can continue an earlier run that is not the last one (a Codex
  // resume of an older thread), so runs are ordered by their newest Session.
  folds.sort((a, b) => a.newestSession - b.newestSession);
  for (const { provider, usage } of folds) {
    const engine = engines.get(provider)!;
    if (usage.lastModelId) engine.lastModelId = usage.lastModelId;
    const percentage = contextPercentage(usage);
    if (percentage === undefined) delete engine.lastContextPercentage;
    else engine.lastContextPercentage = percentage;
  }
  const aggregate = latestFigures(folds);
  applyContextReset(aggregate, sessions);
  for (const engine of perEngine) addEngineToConversation(aggregate, engine);
  const counted = perEngine.filter(reportsEngineTokens);
  if (counted.length === 1)
    for (const field of TOKEN_FIGURES) {
      const value = counted[0]![field];
      if (value !== undefined) aggregate[field] = value;
    }
  aggregate.engines = perEngine;
  return aggregate;
}

function contextPercentage(usage: SessionUsageAggregate): number | undefined {
  if (
    usage.contextTokens !== undefined &&
    usage.contextWindowTokens !== undefined
  )
    return Math.min(
      100,
      Math.round((usage.contextTokens / usage.contextWindowTokens) * 10_000) /
        100,
    );
  return usage.contextPercent;
}

function startsWithFreshContext(
  events: readonly CanonicalRuntimeEvent[],
): boolean {
  return events.some((event) => {
    if (
      event.method !== 'session.started' &&
      event.method !== 'session.configured'
    )
      return false;
    const boundary = event.metadata?.contextBoundary;
    return (
      typeof boundary === 'object' &&
      boundary !== null &&
      'policy' in boundary &&
      (boundary.policy === 'empty-next-cold-start' ||
        boundary.policy === 'continue-from-history' ||
        boundary.policy === 'summary-next-cold-start' ||
        boundary.policy === 'task-state-next-cold-start')
    );
  });
}

function applyContextReset(
  aggregate: LineageUsageAggregate,
  sessions: readonly (readonly CanonicalRuntimeEvent[])[],
): void {
  const newest = sessions.at(-1);
  const provider = newest && sessionProvider(newest);
  if (!newest || !provider) return;
  const fresh = startsWithFreshContext(newest);
  const reported = newest.some(
    (event) => event.method === 'token-usage.updated',
  );
  let boundary = fresh ? sessions.length - 1 : undefined;
  let precedingProvider: string | undefined;
  for (let i = sessions.length - 2; i >= 0; i--) {
    const events = sessions[i]!;
    const previous = sessionProvider(events);
    if (!previous) continue;
    precedingProvider ??= previous;
    if (previous !== provider || boundary !== undefined) break;
    if (startsWithFreshContext(events)) boundary = i;
  }
  if (boundary !== undefined) {
    // Keep the usage totals from the full lineage. Occupancy starts anew at
    // a context boundary even when the provider and its counters continue.
    const context = foldUsageEvents(sessions.slice(boundary).flat());
    aggregate.contextTokens = context.contextTokens;
    aggregate.contextWindowTokens = context.contextWindowTokens;
    aggregate.contextPercent = context.contextPercent;
  }
  if (
    !reported &&
    (fresh || (precedingProvider && precedingProvider !== provider))
  ) {
    aggregate.contextAwaiting = { provider };
    delete aggregate.contextTokens;
    delete aggregate.contextWindowTokens;
    delete aggregate.contextPercent;
  }
}

interface UsageRun {
  provider: string;
  events: CanonicalRuntimeEvent[];
  /** Position in the lineage of the newest Session the run holds. */
  newestSession: number;
}

// Only a run's last thread can be resumed. Missing identity starts a fresh run.
function runForNativeThreads(
  threads: readonly string[],
  index: Map<string, UsageRun>,
  createRun: () => UsageRun,
): UsageRun {
  const first = threads[0];
  if (!first) return createRun();
  const run = index.get(first) ?? createRun();
  const last = threads[threads.length - 1]!;
  if (first !== last) index.delete(first);
  index.set(last, run);
  return run;
}

function sessionProvider(events: readonly CanonicalRuntimeEvent[]) {
  // Use the newest provider, as in the per-Session fold.
  for (let i = events.length - 1; i >= 0; i--) {
    const provider = events[i]!.provider;
    if (provider) return provider;
  }
  return undefined;
}

/** Sessions grouped into runs, by the rules on {@link foldLineageUsageEvents}. */
function groupRuns(
  sessions: readonly (readonly CanonicalRuntimeEvent[])[],
): UsageRun[] {
  const runs: UsageRun[] = [];
  const byProvider = new Map<string, Map<string, UsageRun>>();
  let previous: UsageRun | undefined;
  for (const [position, events] of sessions.entries()) {
    const provider = sessionProvider(events);
    if (!provider) continue;
    const createRun = (): UsageRun => {
      const run = { provider, events: [], newestSession: position };
      runs.push(run);
      return run;
    };
    let run: UsageRun;
    if (CUMULATIVE_USAGE_PROVIDERS.has(provider)) {
      const index = byProvider.get(provider) ?? new Map<string, UsageRun>();
      byProvider.set(provider, index);
      run = runForNativeThreads(
        nativeThreads(events, provider),
        index,
        createRun,
      );
    } else {
      run = previous?.provider === provider ? previous : createRun();
    }
    for (const event of events) run.events.push(event);
    run.newestSession = position;
    previous = run;
  }
  return runs;
}

/**
 * The latest figures, by the rules on {@link foldLineageUsageEvents}; `runs`
 * are in the order of their newest Session.
 */
function latestFigures(
  runs: readonly { provider: string; usage: SessionUsageAggregate }[],
): LineageUsageAggregate {
  const { provider: engine, usage: latest } = runs[runs.length - 1]!;
  const newest = (
    key: keyof SessionUsageAggregate,
    sinceEngineChange = false,
  ) => {
    for (let index = runs.length - 1; index >= 0; index -= 1) {
      const run = runs[index]!;
      if (sinceEngineChange && run.provider !== engine) return undefined;
      if (run.usage[key] !== undefined) return run.usage;
    }
    return undefined;
  };
  const aggregate: LineageUsageAggregate = {
    turns: 0,
    toolCalls: 0,
    ...(latest.provider ? { provider: latest.provider } : {}),
    ...(latest.engineMcp ? { engineMcp: latest.engineMcp } : {}),
  };
  const model = newest('lastModelId', true)?.lastModelId;
  if (model) aggregate.lastModelId = model;
  const context = newest('contextTokens', true);
  if (context) {
    aggregate.contextTokens = context.contextTokens;
    aggregate.contextWindowTokens = context.contextWindowTokens;
  }
  const percent = newest('contextPercent', true)?.contextPercent;
  if (percent !== undefined) aggregate.contextPercent = percent;
  return aggregate;
}

/** Counts and costs that are one scale across engines. */
function addEngineToConversation(
  aggregate: LineageUsageAggregate,
  engine: EngineUsageAggregate,
): void {
  aggregate.turns += engine.turns;
  aggregate.toolCalls += engine.toolCalls;
  if (engine.reportedCostUsd !== undefined)
    aggregate.reportedCostUsd = addOptional(
      aggregate.reportedCostUsd,
      engine.reportedCostUsd,
    );
  if (engine.reportedCosts)
    aggregate.reportedCosts = addReportedCosts(
      aggregate.reportedCosts,
      engine.reportedCosts,
    );
}

/**
 * The native thread ids a Session recorded, in order, without repeats. One
 * Session recording two ids is unreachable while native-session ownership
 * refuses a resume that opened a different thread (`codex-adapter.ts`); were
 * it to happen, the Session's own fold would still assign the second thread's
 * total over the first's, so that usage would be dropped there.
 */
function nativeThreads(
  events: readonly CanonicalRuntimeEvent[],
  provider: string,
): string[] {
  const key = NATIVE_THREAD_METADATA_KEY.get(provider);
  if (!key) return [];
  const threads: string[] = [];
  for (const event of events) {
    if (
      event.provider !== provider ||
      (event.method !== 'session.started' &&
        event.method !== 'session.configured')
    )
      continue;
    const thread = event.metadata?.[key];
    if (
      typeof thread === 'string' &&
      thread.length > 0 &&
      threads[threads.length - 1] !== thread
    )
      threads.push(thread);
  }
  return threads;
}

function addOptional(current: number | undefined, value: number): number {
  return (current ?? 0) + value;
}

/** One run's fold added to its engine's running figures. */
function addRunUsage(
  engine: EngineUsageAggregate,
  usage: SessionUsageAggregate,
): EngineUsageAggregate {
  const next: EngineUsageAggregate = {
    ...engine,
    turns: engine.turns + usage.turns,
    toolCalls: engine.toolCalls + usage.toolCalls,
  };
  for (const field of TOKEN_FIGURES) {
    const value = usage[field];
    if (value !== undefined) next[field] = addOptional(engine[field], value);
  }
  if (usage.reportedCostUsd !== undefined)
    next.reportedCostUsd = addOptional(
      engine.reportedCostUsd,
      usage.reportedCostUsd,
    );
  if (usage.reportedCosts)
    next.reportedCosts = addReportedCosts(
      engine.reportedCosts,
      usage.reportedCosts,
    );
  return next;
}

/**
 * Per-unit sums, never converted, in first-seen order; a unit past
 * CONVERSATION_REPORTED_COST_UNITS_MAX is refused, as the fold refuses it.
 */
function addReportedCosts(
  current: readonly EngineReportedCostTotal[] | undefined,
  added: readonly EngineReportedCostTotal[],
): EngineReportedCostTotal[] {
  const byUnit = new Map(
    (current ?? []).map(({ unit, amount }) => [unit, amount]),
  );
  for (const { unit, amount } of added) {
    if (
      !byUnit.has(unit) &&
      byUnit.size >= CONVERSATION_REPORTED_COST_UNITS_MAX
    )
      continue;
    byUnit.set(unit, (byUnit.get(unit) ?? 0) + amount);
  }
  return [...byUnit].map(([unit, amount]) => ({ unit, amount }));
}
