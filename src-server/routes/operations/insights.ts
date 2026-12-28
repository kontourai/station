import { createReadStream } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import type {
  InsightsScanCoverage,
  InsightsScanIssue,
  UsageInsights,
} from '@kontourai/station-contracts/insights';
import type { SessionReadAuthority } from '@kontourai/station-contracts/tenancy';
import { MS_PER_DAY } from '@kontourai/station-contracts/time';
import { Hono } from 'hono';
import {
  K,
  monitoringAgentName,
  OP,
  PRODUCER_ID_PREFIX,
  SPAN,
} from '../../../src-shared/monitoring-keys.js';
import { monitoringSessionIdentity } from '../../monitoring/monitoring-session-identity.js';
import { isTelemetryProducerName } from '../../services/telemetry-producers/telemetry-producer-store.js';
import { insightOps } from '../../telemetry/metrics.js';
import {
  stationControlRefusal,
  stationControlRefusalBody,
} from '../../tools/station-control-policy.js';
import { createLogger } from '../../utils/logger.js';
import { readNdjsonLines } from '../../utils/ndjson-lines.js';
import {
  canReadMonitoringEvent,
  type MonitoringDeps,
  monitoringReadOwnerIds,
  namedRowOwner,
} from './monitoring.js';

const logger = createLogger({ name: 'insights-routes' });

/**
 * Display bucket for missing names. Preserve the distinct literal 'unknown'
 * written before archive#3073; this string is not a reserved tool identifier.
 */
const UNNAMED_TOOL = '(unnamed)';
// Share monitoringAgentName with the list/filter views to prevent drift (archive#3082).

type MonitoringEventRecord = Record<string, unknown>;

function timestampFor(event: MonitoringEventRecord): number | null {
  const timestampMs = event[K.TIMESTAMP_MS];
  if (typeof timestampMs === 'number' && Number.isFinite(timestampMs)) {
    return Number.isFinite(new Date(timestampMs).getTime())
      ? timestampMs
      : null;
  }
  const timestampValue = event[K.TIMESTAMP];
  if (typeof timestampValue === 'string') {
    const timestamp = Date.parse(timestampValue);
    return Number.isFinite(timestamp) ? timestamp : null;
  }
  return null;
}

const EVENT_FILE_DAY_PATTERN = /^events-(\d{4})-(\d{2})-(\d{2})\.ndjson$/;

/**
 * The exclusive upper bound of the UTC day a monitoring log file is named
 * for, or `null` when the name carries no parseable calendar date.
 *
 * `RuntimeEventLog` picks the filename at APPEND time from
 * `new Date().toISOString()`, so the day in the name is a UTC day taken from
 * THIS Station's clock. For a row this Station stamped itself, that day can
 * never be earlier than the row's own timestamp, so a file whose day has
 * already ended at the cutoff cannot hold a single row this scan would keep,
 * and opening and parsing it is pure cost — on a 14-day window with the
 * default 30-day retention, more than half the corpus.
 *
 * The skip is therefore exact for Station-stamped rows and NOT exact for
 * ingested ones. `monitoring/otlp-receiver.ts` writes the EXPORTER's own
 * `timestamp` into the row while still appending to the file named for the
 * receiver's current day, so an exporter whose clock runs ahead across UTC
 * midnight can land a next-day-stamped row in today's file. Such a row is
 * dropped by this skip once the cutoff passes that file's day end, where the
 * old full scan would have kept it. Accepted: it needs a clock-skewed
 * exporter and a midnight boundary, it loses at most the rows that exporter
 * stamped into its skew window at the one day boundary the cutoff just
 * crossed, and the alternative is reading every file on every request.
 *
 * Returns `null` rather than guessing for anything that is not a date
 * (`events-test.ndjson`, an operator's hand-placed export, a rolled-over
 * `events-2026-13-01`): an unparseable name says nothing about its contents,
 * so the caller must still read it and let the per-row `ts < cutoff` check
 * decide. The day named for the cutoff itself straddles the cutoff instant
 * and is likewise always read.
 */
function eventFileDayEndMs(name: string): number | null {
  const match = EVENT_FILE_DAY_PATTERN.exec(name);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const dayStart = Date.UTC(year, month - 1, day);
  // `Date.UTC` rolls invalid components over silently (month 13 becomes
  // January of the next year), which would move a garbage name to a
  // DIFFERENT real day and could skip a file that should be read. Round-trip
  // the components and treat any name that does not survive as unparseable.
  const roundTrip = new Date(dayStart);
  if (
    roundTrip.getUTCFullYear() !== year ||
    roundTrip.getUTCMonth() !== month - 1 ||
    roundTrip.getUTCDate() !== day
  ) {
    return null;
  }
  return dayStart + MS_PER_DAY;
}

function isHealthProbe(event: MonitoringEventRecord): boolean {
  const traceId = event[K.TRACE_ID];
  return (
    (typeof traceId === 'string' && traceId.startsWith('health:')) ||
    K.HEALTHY in event ||
    K.HEALTH_CHECKS in event ||
    K.HEALTH_INTEGRATIONS in event
  );
}

/**
 * Keep the highest-ranked `limit` entries of a bucket map. Absent `limit`
 * returns the map untouched, so the default response shape is unchanged.
 */
function applyLimit<T>(
  buckets: Record<string, T>,
  limit: number | undefined,
  rank: (value: T) => number,
): Record<string, T> {
  if (limit === undefined) return buckets;
  return Object.fromEntries(
    Object.entries(buckets)
      .sort(([, a], [, b]) => rank(b) - rank(a))
      .slice(0, limit),
  );
}

/**
 * archive#3130: this route reads the SAME monitoring directory as
 * `GET /monitoring/events`, which scopes rows two ways — a per-user predicate
 * and a tenant predicate. This one applied neither, so on a multi-user or
 * hosted install it aggregated every user's events into one rollup.
 *
 * Both layers are now required inputs rather than optional conveniences: the
 * predicate is imported from the monitoring route (not re-derived), and the
 * per-user check mirrors `queryEventsFromDisk`'s exactly.
 */
export function createInsightsRoutes(
  monitoringDir: string,
  authz?: {
    readAuthorityForRequest?: (
      request: Request,
    ) => SessionReadAuthority | undefined;
    canReadMonitoringEvent?: (
      event: unknown,
      authority: SessionReadAuthority,
    ) => boolean;
    readableEventOwnerIds?: MonitoringDeps['readableEventOwnerIds'];
    /** An agent reads its Session owner's rows; see `MonitoringDeps`. */
    eventOwnerForRequest?: MonitoringDeps['eventOwnerForRequest'];
    /** Who may name whose rows count; see `MonitoringDeps`. */
    mayNameRowOwner?: MonitoringDeps['mayNameRowOwner'];
  },
) {
  const app = new Hono();

  app.get('/', async (c) => {
    const days = Number(c.req.query('days') ?? '14');
    if (!Number.isInteger(days) || days < 1 || days > 365)
      return c.json(
        { success: false, error: 'days must be between 1 and 365' },
        400,
      );
    insightOps.add(1, { op: 'get_insights' });
    const cutoff = Date.now() - days * MS_PER_DAY;
    // Filters (archive#3075). Every dimension here is already on the event;
    // only the endpoint refused to use it, so "tool usage for THIS agent" —
    // the first question anyone asks of the dashboard — meant writing a new
    // consumer. `engine` reads gen_ai.provider.name, present on tool events
    // since archive#3074; events written before that carry no engine, so an
    // engine filter necessarily excludes them rather than guessing.
    // Scope note, because these interact (archive#3075 review):
    // - `tool` filters the whole scan, so chats/agents/models go to zero for
    //   a tool-filtered request. Tool numbers are the answer; the others are
    //   not "no chats", they are "not asked".
    // - `engine` reads gen_ai.provider.name, which agent-complete does not
    //   carry, so modelUsage is structurally empty under an engine filter.
    // Both are documented in api.md rather than silently shaped.
    const filters = {
      agent: c.req.query('agent'),
      tool: c.req.query('tool'),
      engine: c.req.query('engine'),
      producer: c.req.query('producer'),
    };
    if (
      filters.producer !== undefined &&
      !isTelemetryProducerName(filters.producer)
    )
      return c.json(
        {
          success: false,
          error: 'producer must be a telemetry producer name.',
        },
        400,
      );
    const limitParam = Number.parseInt(c.req.query('limit') ?? '', 10);
    const limit =
      Number.isFinite(limitParam) && limitParam > 0
        ? Math.min(limitParam, 500)
        : undefined;
    const matchesFilters = (event: MonitoringEventRecord): boolean => {
      if (
        filters.agent !== undefined &&
        // Compare through the SHARED naming rule, the same one that produced
        // the bucket keys a caller reads off this rollup. Comparing the raw
        // field means the one agent name the codebase explicitly expects a
        // human to click — '(unnamed)', which exists precisely so slug-less
        // rows are selectable (archive#3086) — matches nothing, and the row
        // reading "(unnamed): 47 chats" filters to an all-zero rollup.
        monitoringAgentName(event) !== filters.agent
      ) {
        return false;
      }
      if (filters.tool !== undefined && event[K.TOOL_NAME] !== filters.tool) {
        return false;
      }
      if (
        filters.engine !== undefined &&
        event[K.PROVIDER] !== filters.engine
      ) {
        return false;
      }
      return true;
    };

    const toolUsage: Record<
      string,
      {
        calls: number;
        errors: number;
        outcomeUnknown: number;
        /**
         * station#1558: results the producer explicitly reported as
         * `unresolved` — the session ended with the call still open. Kept
         * apart from `errors` (nothing observed a failure) and from
         * `outcomeUnknown` (nothing was reported at all).
         */
        unresolved: number;
      }
    > = {};
    const hourlyActivity: number[] = new Array(24).fill(0);
    const producerActivity: NonNullable<UsageInsights['producerActivity']> = {};
    const producerChatTraces = new Map<string, Set<string>>();
    const agentUsage: UsageInsights['agentUsage'] = {};
    const modelUsage: Record<string, number> = {};
    const chatTraceIds = new Set<string>();
    const agentChatTraceIds = new Map<string, Set<string>>();
    let noSessionChats = 0;
    let totalToolCalls = 0;
    let totalErrors = 0;
    let totalOutcomeUnknown = 0;
    let totalUnresolved = 0;
    const scanIssues = new Set<InsightsScanIssue>();
    let readableRows = 0;
    const coverage = (
      state: InsightsScanCoverage['state'],
    ): InsightsScanCoverage => ({
      state,
      scope: 'retained-monitoring',
      evaluatedAt: new Date().toISOString(),
      issues: [...scanIssues],
    });
    let files: string[];
    try {
      files = await readdir(monitoringDir);
    } catch (error: unknown) {
      if (
        !(
          error &&
          typeof error === 'object' &&
          'code' in error &&
          error.code === 'ENOENT'
        )
      ) {
        return c.json(
          { success: false, error: 'Insights history could not be read' },
          503,
        );
      }
      scanIssues.add('history-missing');

      return c.json({
        success: true,
        data: {
          toolUsage: {},
          hourlyActivity,
          agentUsage: {},
          modelUsage: {},
          totalChats: 0,
          totalToolCalls: 0,
          totalErrors: 0,
          // Same shape as the populated path: a client has LEAST data to
          // sanity-check here, so dropping the honest denominator and the
          // applied-filter echo is exactly the wrong place to do it.
          totalOutcomeUnknown: 0,
          totalUnresolved: 0,
          days,
          ...(filters.producer === undefined ? { producerActivity: {} } : {}),
          coverage: coverage('unknown'),
          ...(filters.agent !== undefined ||
          filters.tool !== undefined ||
          filters.engine !== undefined ||
          filters.producer !== undefined ||
          limit !== undefined
            ? {
                applied: {
                  ...(filters.agent !== undefined
                    ? { agent: filters.agent }
                    : {}),
                  ...(filters.tool !== undefined ? { tool: filters.tool } : {}),
                  ...(filters.engine !== undefined
                    ? { engine: filters.engine }
                    : {}),
                  ...(filters.producer !== undefined
                    ? { producer: filters.producer }
                    : {}),
                  ...(limit !== undefined ? { limit } : {}),
                },
              }
            : {}),
        },
      });
    }

    const authority = authz?.readAuthorityForRequest?.(c.req.raw);
    // The same owner resolution as /monitoring/events. The product's only
    // caller (`fetchInsights`) sends `?days=N` and nothing else, so the
    // request's principal decides whose rows count.
    // An agent is pinned to its Session's owner, as on /monitoring/events;
    // a named owner counts only for the operator in person.
    const named = namedRowOwner(
      c.req.raw,
      (name) => c.req.query(name),
      authz ?? {},
    );
    const fixedOwner = authz?.eventOwnerForRequest?.(c.req.raw);
    if (
      fixedOwner === null ||
      (fixedOwner !== undefined && named !== undefined && named !== fixedOwner)
    )
      return c.json(
        stationControlRefusalBody(
          stationControlRefusal('station_control_role_required'),
        ),
        403,
      );
    const callerOwnerIds = new Set(
      monitoringReadOwnerIds(fixedOwner ?? named, authority, authz ?? {}),
    );
    // The session predicate reaches sessionOwnerUserId, which deliberately
    // never caches a NEGATIVE, so an ownerless thread re-runs a synchronous
    // SQLite ownership scan (~4.4ms, its own docblock) for EVERY row. On a
    // corpus with ~14.6k unattributed rows that is tens of seconds of
    // event-loop blocking per request. One decision per thread per request.
    const perThreadDecision = new Map<string, boolean>();
    const readableByCaller = (event: MonitoringEventRecord): boolean => {
      // Mirrors runtime-event-log.ts's queryEventsFromDisk predicate. An
      // unattributed row is NOT admitted: "unowned means everyone's" is the
      // wrong default on a hosted install (archive#3130).
      const record = event as unknown as Record<string, unknown>;
      // Never skipped, matching queryEventsFromDisk, whose owner parameter is
      // required.
      if (
        !callerOwnerIds.has(record.userId as string) &&
        !callerOwnerIds.has(record['station.user.id'] as string)
      )
        return false;
      // Route EVERY case through the shared predicate, including an absent
      // authority. Short-circuiting `!authority -> true` made this admit rows
      // that /monitoring/events denies whenever a composition supplies the
      // predicate but not the authority resolver — re-deriving the answer,
      // which is the hazard the export exists to prevent.
      // The same identity the predicate itself keys on, so the memo can never
      // conflate two sessions.
      // A producer row is decided by its owner, not its session: memoising it
      // under the session id would let a producer-reported id share a
      // decision with a Station session of the same id, in either direction.
      const threadKey =
        K.TELEMETRY_PRODUCER in record
          ? undefined
          : monitoringSessionIdentity(event);
      const cached =
        threadKey === undefined ? undefined : perThreadDecision.get(threadKey);
      if (cached !== undefined) return cached;
      const decision = canReadMonitoringEvent(event, authority, {
        ...(authz?.canReadMonitoringEvent
          ? { canReadMonitoringEvent: authz.canReadMonitoringEvent }
          : {}),
      });
      if (threadKey !== undefined) perThreadDecision.set(threadKey, decision);
      return decision;
    };

    for (const file of files.filter(
      (f) => f.startsWith('events-') && f.endsWith('.ndjson'),
    )) {
      // Decide from the FILENAME, before any I/O: every row in a day that
      // ended at or before the cutoff fails `ts < cutoff` below, so the open,
      // the stream and the per-line `JSON.parse` all buy nothing.
      const dayEndMs = eventFileDayEndMs(file);
      if (dayEndMs !== null && dayEndMs <= cutoff) continue;
      try {
        const stream = createReadStream(join(monitoringDir, file));
        for await (const line of readNdjsonLines(stream)) {
          if (!line.trim()) continue;
          try {
            const event = JSON.parse(line) as MonitoringEventRecord;
            if (!event || typeof event !== 'object' || Array.isArray(event)) {
              scanIssues.add('malformed-row');
              continue;
            }
            if (!readableByCaller(event)) continue;
            const ts = timestampFor(event);
            if (ts === null) {
              scanIssues.add('invalid-timestamp');
              continue;
            }
            if (ts < cutoff || isHealthProbe(event)) continue;
            readableRows++;

            const operation = event[K.OP_NAME];
            const spanKind = event[K.SPAN_KIND];
            // Usage-record envelopes have no GenAI operation and are excluded.
            if (typeof operation !== 'string') continue;
            // An external producer's rows are not Station's activity: whatever
            // agent, model or tool they name, they never count toward Station's
            // figures. Unless the request names that producer, they are
            // tallied apart; when it does, every figure is that producer's.
            const producer = event[K.TELEMETRY_PRODUCER];
            if (filters.producer === undefined) {
              if (typeof producer === 'string') {
                // Station's agent, tool and engine filters never match a
                // producer row (the same rule as /monitoring/events), so a
                // filtered rollup reports no producer activity.
                if (
                  filters.agent !== undefined ||
                  filters.tool !== undefined ||
                  filters.engine !== undefined
                )
                  continue;
                const tally = producerActivity[producer] ?? {
                  events: 0,
                  chats: 0,
                  toolCalls: 0,
                };
                producerActivity[producer] = tally;
                tally.events++;
                // Chats counted as Station's are: once per distinct trace,
                // except that each END on the shared `no-session` sentinel
                // (namespaced to this producer at ingest) is one chat, and a
                // row with no trace counts none.
                const traceId = event[K.TRACE_ID];
                if (
                  operation === OP.INVOKE_AGENT &&
                  traceId === `${PRODUCER_ID_PREFIX}${producer}:no-session`
                ) {
                  if (spanKind === SPAN.END) tally.chats++;
                } else if (
                  operation === OP.INVOKE_AGENT &&
                  (spanKind === SPAN.START || spanKind === SPAN.END) &&
                  typeof traceId === 'string' &&
                  traceId
                ) {
                  const traces = producerChatTraces.get(producer) ?? new Set();
                  if (!traces.has(traceId)) {
                    traces.add(traceId);
                    tally.chats++;
                  }
                  producerChatTraces.set(producer, traces);
                }
                if (operation === OP.EXECUTE_TOOL && spanKind === SPAN.START)
                  tally.toolCalls++;
                continue;
              }
            } else if (producer !== filters.producer) continue;
            if (!matchesFilters(event)) continue;

            const hour = new Date(ts).getHours();
            hourlyActivity[hour]++;

            if (
              operation === OP.INVOKE_AGENT &&
              (spanKind === SPAN.START || spanKind === SPAN.END)
            ) {
              const traceId = event[K.TRACE_ID];
              if (
                typeof traceId === 'string' &&
                traceId &&
                traceId !== 'no-session'
              ) {
                chatTraceIds.add(traceId);
              }

              // The shared rule, not a byte-equivalent copy of it. The copy
              // was correct; the next edit to either is what breaks, and
              // "treat the legacy 'unknown' population as absence too" is a
              // plausible next edit that would have silently split the two
              // surfaces again.
              const agent = monitoringAgentName(event);
              if (!agentUsage[agent]) {
                agentUsage[agent] = { chats: 0 };
              }
              // Real traces count once per agent even when their start and end
              // spans are both present. `no-session` is a shared sentinel, so
              // each END is counted as one chat instead. Live telemetry has
              // reliable terminal spans but may miss a start-only invocation.
              if (traceId === 'no-session' && spanKind === SPAN.END) {
                noSessionChats++;
                agentUsage[agent].chats++;
              } else if (
                typeof traceId === 'string' &&
                traceId &&
                traceId !== 'no-session'
              ) {
                const agentTraces = agentChatTraceIds.get(agent) ?? new Set();
                if (!agentTraces.has(traceId)) {
                  agentTraces.add(traceId);
                  agentUsage[agent].chats++;
                }
                agentChatTraceIds.set(agent, agentTraces);
              }
              if (spanKind === SPAN.END) {
                const model = event[K.MODEL];
                if (typeof model === 'string' && model) {
                  modelUsage[model] = (modelUsage[model] || 0) + 1;
                }
              }
            }
            if (operation === OP.EXECUTE_TOOL && spanKind === SPAN.START) {
              totalToolCalls++;
              // '(unnamed)', not 'unknown': the bucket must be
              // distinguishable from a tool actually NAMED unknown, and from
              // the literal string older events baked in at write time
              // (archive#3073). Parenthesized because no real tool name is.
              const toolValue = event[K.TOOL_NAME];
              const tool =
                typeof toolValue === 'string' && toolValue
                  ? toolValue
                  : UNNAMED_TOOL;
              if (!toolUsage[tool]) {
                toolUsage[tool] = {
                  calls: 0,
                  errors: 0,
                  outcomeUnknown: 0,
                  unresolved: 0,
                };
              }
              toolUsage[tool].calls++;
            }
            // Count only the explicit producer-reported outcome. Tool output is
            // opaque, and events without this field are legacy/unknown rather
            // than retroactively assumed to have succeeded or failed.
            if (operation === OP.EXECUTE_TOOL && spanKind === SPAN.END) {
              const outcome = event[K.TOOL_CALL_OUTCOME];
              const toolValue = event[K.TOOL_NAME];
              const tool =
                typeof toolValue === 'string' && toolValue
                  ? toolValue
                  : UNNAMED_TOOL;
              if (!toolUsage[tool]) {
                toolUsage[tool] = {
                  calls: 0,
                  errors: 0,
                  outcomeUnknown: 0,
                  unresolved: 0,
                };
              }
              if (outcome === 'error') {
                totalErrors++;
                toolUsage[tool].errors++;
              } else if (outcome === 'unresolved') {
                // station#1558: an explicitly reported non-outcome. It is
                // NOT an error — nothing observed the tool fail — and it is
                // not `outcomeUnknown` either, which means the producer said
                // nothing at all. Counting it as either would move the error
                // rate for a population whose outcome Station knows it does
                // not know.
                totalUnresolved++;
                toolUsage[tool].unresolved++;
              } else if (outcome !== 'success') {
                // The emitter OMITS the outcome when the producer reported
                // no terminal status, so these results are neither successes
                // nor failures. Counting them only in `calls` made the error
                // RATE read better than reality with no signal that the
                // denominator was partly unobserved (archive#3075).
                totalOutcomeUnknown++;
                toolUsage[tool].outcomeUnknown++;
              }
            }
          } catch (e) {
            scanIssues.add('malformed-row');
            logger.debug('Failed to parse insights event line', { error: e });
          }
        }
      } catch (e) {
        scanIssues.add('unreadable-file');
        logger.debug('Failed to read insights event file', { error: e });
      }
    }

    return c.json({
      success: true,
      data: {
        // Top-N server-side when asked (archive#3075): the client used to
        // sort and slice, so a caller that is not the dashboard had to pull
        // every bucket to see the top ten.
        toolUsage: applyLimit(toolUsage, limit, (bucket) => bucket.calls),
        hourlyActivity,
        agentUsage: applyLimit(agentUsage, limit, (bucket) => bucket.chats),
        modelUsage: applyLimit(modelUsage, limit, (count) => count),
        totalChats: chatTraceIds.size + noSessionChats,
        totalToolCalls,
        totalErrors,
        /**
         * Tool results whose producer reported no terminal status. They are
         * in `totalToolCalls` but are neither successes nor failures, so an
         * error rate computed without them silently flatters itself.
         */
        totalOutcomeUnknown,
        /**
         * station#1558: tool results whose producer reported that no outcome
         * will ever arrive (the session ended with the call open). In
         * `totalToolCalls`, and neither successes, failures, nor silent
         * non-reports.
         */
        totalUnresolved,
        days,
        ...(filters.producer === undefined ? { producerActivity } : {}),
        coverage: coverage(
          scanIssues.size ? (readableRows ? 'partial' : 'unknown') : 'complete',
        ),
        ...(filters.agent !== undefined ||
        filters.tool !== undefined ||
        filters.engine !== undefined ||
        filters.producer !== undefined ||
        limit !== undefined
          ? {
              // Echo what was applied: a filtered rollup that looks like a
              // whole-corpus one is how a reader draws the wrong conclusion.
              applied: {
                ...(filters.agent !== undefined
                  ? { agent: filters.agent }
                  : {}),
                ...(filters.tool !== undefined ? { tool: filters.tool } : {}),
                ...(filters.producer !== undefined
                  ? { producer: filters.producer }
                  : {}),
                ...(filters.engine !== undefined
                  ? { engine: filters.engine }
                  : {}),
                ...(limit !== undefined ? { limit } : {}),
              },
            }
          : {}),
      },
    });
  });

  return app;
}
