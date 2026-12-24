import {
  PAIRING_SCOPE_ORCHESTRATION_READ,
  PUBLIC_STATION_HANDSHAKE_PATH,
  pairingScopeIncludes,
  parsePublicStationHandshake,
} from '@kontourai/station-contracts/environment-security';
import {
  isSessionReadAuthority,
  type SessionReadAuthority,
} from '@kontourai/station-contracts/tenancy';
import type {
  UsageCoverage,
  UsageReceipt,
  UsageRollup,
  UsageRollupGroupBy,
  UsageTaskOutcome,
} from '@kontourai/station-contracts/usage-rollup';
import { sanitizeFreeText } from '@kontourai/station-shared/redaction';
import {
  foldUsageReceipts,
  USAGE_ROLLUP_MAX_PAGE_SIZE,
  usageReceiptsInWindow,
} from '@kontourai/station-shared/usage-rollup';
import { z } from 'zod/v3';
import { usageCredentialAccountKey } from '../providers/app-home/app-home-profiles.js';

const USAGE_ROLLUP_MAX_SOURCES = 3;
// Three 1,024-character source cursors, including JSON escaping and base64 expansion.
const MAX_ROLLUP_CURSOR_CHARS = 32 * 1024;
const MAX_SOURCE_CURSOR_CHARS = 1024;
const USAGE_ROLLUP_SOURCE_DEADLINE_MS = 3_000;

export interface UsageRollupRequest {
  provider?: string;
  credentialProfileRef?: string | null;
  /** Only receipts whose session recorded this engine connection. */
  connectionId?: string;
  /** Only receipts whose accepted launch plan named this model connection. */
  modelConnectionId?: string;
  /** Only receipts whose Session ran in this Project of this Station (#5068). */
  projectSlug?: string;
  from: string;
  to: string;
  groupBy?: UsageRollupGroupBy;
  cursor?: string;
  pageSize?: number;
  /** Aggregate-only reads retain totals while an exhausted drilldown is skipped. */
  drilldown?: boolean;
  /** Internal paired-Station transfer; never enabled by a normal route read. */
  includeAggregate?: boolean;
}

/** An already authenticated, scope-bound read capability; never a tenant id. */
export type UsageRollupReadAuthority = SessionReadAuthority;

export interface UsageReceiptSource {
  readonly stationId: string;
  read(
    request: UsageRollupRequest,
    authority: UsageRollupReadAuthority,
    signal: AbortSignal,
  ): Promise<{
    receipts: readonly UsageReceipt[];
    /** Full bounded-window material; may be larger than the receipt page. */
    aggregateReceipts?: readonly UsageReceipt[];
    coverage: UsageCoverage;
    nextCursor?: string;
  }>;
}

/** Resolve only exact Task identities through the same authenticated read authority. */
export interface UsageTaskOutcomeSource {
  isCurrent?(): Promise<boolean>;
  read(
    tasks: readonly { stationId: string; taskId: string }[],
    authority: UsageRollupReadAuthority,
    signal: AbortSignal,
  ): Promise<
    ReadonlyMap<
      string,
      | {
          state: 'available';
          taskCreatedAt: string;
          status: Extract<UsageTaskOutcome, { state: 'available' }>['status'];
        }
      | { state: 'restricted' | 'unavailable' }
    >
  >;
}

export function usageTaskOutcomeKey(stationId: string, taskId: string): string {
  return JSON.stringify([stationId, taskId]);
}

/** The other Station answered: this connection may not read its usage. */
class UsageNotSharedError extends Error {
  constructor() {
    super('This connection does not include usage from that Station.');
  }
}

function sourceFailure(
  source: UsageReceiptSource,
  request: UsageRollupRequest,
  reason: string,
  state: 'stale' | 'offline' | 'unknown' = reason === 'deadline'
    ? 'stale'
    : 'offline',
): UsageCoverage {
  return {
    stationId: source.stationId,
    state,
    reason,
    window: { from: request.from, to: request.to },
  };
}

/**
 * Deep read module for the usage page. Source adapters receive a capability,
 * bounded deadline, and no aggregation state; peer failure becomes visible
 * coverage rather than failing the local answer or inventing a zero.
 */
export class UsageRollupService {
  constructor(
    private readonly sources: readonly UsageReceiptSource[],
    private readonly unqueriedCoverage: readonly UsageCoverage[] = [],
    private readonly taskOutcomes?: UsageTaskOutcomeSource,
  ) {
    if (sources.length === 0 || sources.length > USAGE_ROLLUP_MAX_SOURCES) {
      throw new Error(
        `Usage rollup requires 1-${USAGE_ROLLUP_MAX_SOURCES} sources`,
      );
    }
    if (
      new Set(sources.map((source) => source.stationId)).size !== sources.length
    ) {
      throw new Error('Usage rollup source identities must be unique');
    }
  }

  async read(
    request: UsageRollupRequest,
    authority: UsageRollupReadAuthority,
  ): Promise<UsageRollup> {
    if (!isSessionReadAuthority(authority)) {
      throw new Error('Usage rollup read denied');
    }
    if (request.credentialProfileRef !== undefined && !request.provider)
      throw new Error('Account usage requires an engine filter.');
    const accountKey =
      request.credentialProfileRef === undefined
        ? undefined
        : usageCredentialAccountKey(
            request.provider!,
            request.credentialProfileRef,
          );
    const matches = (receipt: UsageReceipt) =>
      (!request.provider || receipt.provider === request.provider) &&
      (accountKey === undefined || receipt.accountKey === accountKey) &&
      (request.connectionId === undefined ||
        receipt.connectionId === request.connectionId) &&
      (request.modelConnectionId === undefined ||
        receipt.modelConnectionId === request.modelConnectionId) &&
      (request.projectSlug === undefined ||
        receipt.projectSlug === request.projectSlug);
    const connectionFiltered =
      request.connectionId !== undefined ||
      request.modelConnectionId !== undefined ||
      request.projectSlug !== undefined;
    const narrowed = Boolean(request.provider) || connectionFiltered;
    const pageSize = Math.min(
      Math.max(request.pageSize ?? 50, 1),
      USAGE_ROLLUP_MAX_PAGE_SIZE,
    );
    const sourceCursors = decodeRollupCursor(request.cursor);
    const results = await Promise.all(
      this.sources.map(async (source) => {
        const prior = sourceCursors[source.stationId];
        const drilldown = request.drilldown !== false && !prior?.exhausted;
        const controller = new AbortController();
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          // AbortSignal is cooperative. Race it with the deadline as well so
          // a buggy peer adapter that ignores abort cannot hold this bounded
          // read open or fan out into an unbounded wait.
          const result = await Promise.race([
            source.read(
              {
                ...request,
                cursor: prior?.cursor,
                pageSize: prior?.pageSize ?? pageSize,
                drilldown,
              },
              authority,
              controller.signal,
            ),
            new Promise<never>((_, reject) => {
              timer = setTimeout(() => {
                controller.abort();
                reject(new Error('deadline'));
              }, USAGE_ROLLUP_SOURCE_DEADLINE_MS);
            }),
          ]);
          if (
            result.nextCursor &&
            result.nextCursor.length > MAX_SOURCE_CURSOR_CHARS
          )
            throw new Error('Usage source cursor exceeds the transfer limit');
          const page = drilldown
            ? usageReceiptsInWindow(
                result.receipts.filter(matches),
                request,
              ).slice(prior?.consumed ?? 0)
            : [];
          return {
            ...result,
            page,
            nextCursor: drilldown ? result.nextCursor : undefined,
          };
        } catch (error) {
          return {
            page: [],
            nextCursor: undefined,
            receipts: [],
            coverage: sourceFailure(
              source,
              request,
              controller.signal.aborted
                ? 'deadline'
                : error instanceof Error
                  ? sanitizeFreeText(error.message, 120)
                  : 'unavailable',
              ...(error instanceof UsageNotSharedError
                ? (['unknown'] as const)
                : []),
            ),
          };
        } finally {
          if (timer) clearTimeout(timer);
        }
      }),
    );
    const { aggregateReceipts: canonicalAggregateReceipts, ...result } =
      foldUsageReceipts({
        ...request,
        pageSize,
        // A filtered-out page can hide earlier matches on its next page.
        // Only advance the empty sources until all active heads are known.
        receipts: results.some(
          (result) => result.page.length === 0 && result.nextCursor,
        )
          ? []
          : results.flatMap((result) => result.page),
        aggregateReceipts: results
          .flatMap((result) => result.aggregateReceipts ?? result.receipts)
          .filter(matches),
        coverage: [
          ...results.map((result) =>
            request.credentialProfileRef === undefined
              ? narrowed
                ? narrowedCoverage(
                    result.coverage,
                    (result.aggregateReceipts ?? result.receipts).some(matches),
                    connectionFiltered,
                  )
                : result.coverage
              : {
                  ...result.coverage,
                  state:
                    result.coverage.state === 'complete'
                      ? ('partial' as const)
                      : result.coverage.state,
                  reason: [
                    result.coverage.reason,
                    'Account totals exclude usage without recorded credential-profile attribution. Capture counts describe the engine.',
                  ]
                    .filter(Boolean)
                    .join(' '),
                },
          ),
          ...this.unqueriedCoverage,
        ],
      });
    const tasks = new Map<
      string,
      {
        identity: { stationId: string; taskId: string };
        receiptCount: number;
        money: Map<string, number>;
      }
    >();
    for (const {
      taskId,
      stationId,
      reportedCost,
    } of canonicalAggregateReceipts ?? []) {
      if (!taskId) continue;
      const key = usageTaskOutcomeKey(stationId, taskId);
      const task = tasks.get(key) ?? {
        identity: { stationId, taskId },
        receiptCount: 0,
        money: new Map<string, number>(),
      };
      task.receiptCount++;
      if (reportedCost) {
        const { currency, amount } = reportedCost;
        task.money.set(currency, (task.money.get(currency) ?? 0) + amount);
      }
      tasks.set(key, task);
    }
    let outcomes: Awaited<ReturnType<UsageTaskOutcomeSource['read']>> =
      new Map();
    if (this.taskOutcomes && tasks.size > 0) {
      const controller = new AbortController();
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        outcomes = await Promise.race([
          this.taskOutcomes.read(
            [...tasks.values()].map((task) => task.identity),
            authority,
            controller.signal,
          ),
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => {
              controller.abort();
              reject(new Error('deadline'));
            }, USAGE_ROLLUP_SOURCE_DEADLINE_MS);
          }),
        ]);
      } catch {
        // Outcome unavailability must not erase independently observed usage.
      } finally {
        if (timer) clearTimeout(timer);
      }
    }
    const taskOutcomes: UsageTaskOutcome[] = [...tasks].map(([key, task]) => ({
      ...task.identity,
      receiptCount: task.receiptCount,
      reportedCostBuckets: [...task.money].map(([currency, amount]) => ({
        currency,
        amount,
      })),
      ...(outcomes.get(key) ?? { state: 'unavailable' as const }),
    }));
    // An opaque source cursor advances a whole page. When only a prefix
    // fitted, replay that bounded page and skip just the rows already served.
    // Stop at the last known item of a source with another page. Its unseen
    // successor may sort before the other sources' remaining candidates.
    const servedByStation = new Map<string, number>();
    const limits = new Map(
      results.map(({ page, nextCursor }, index) => [
        this.sources[index]!.stationId,
        nextCursor ? page.length : undefined,
      ]),
    );
    for (const [index, receipt] of result.receipts.entries()) {
      const served = (servedByStation.get(receipt.stationId) ?? 0) + 1;
      servedByStation.set(receipt.stationId, served);
      if (served === limits.get(receipt.stationId)) {
        result.receipts = result.receipts.slice(0, index + 1);
        break;
      }
    }
    const next = Object.fromEntries(
      results.map(({ page, nextCursor }, index) => {
        const stationId = this.sources[index]!.stationId;
        const prior = sourceCursors[stationId];
        const served = servedByStation.get(stationId) ?? 0;
        const position: SourceCursor =
          served < page.length
            ? {
                cursor: prior?.cursor,
                consumed: (prior?.consumed ?? 0) + served,
                pageSize: prior?.pageSize ?? pageSize,
                exhausted: false,
              }
            : nextCursor
              ? { cursor: nextCursor, exhausted: false }
              : { exhausted: true };
        return [stationId, position] as const;
      }),
    );
    const hasRemaining = Object.values(next).some((value) => !value.exhausted);
    return {
      ...result,
      taskOutcomes,
      ...(request.includeAggregate
        ? {
            aggregateReceipts: canonicalAggregateReceipts,
          }
        : {}),
      // The public route must not expose source-transfer material. The remote
      // adapter asks the route for it explicitly, but callers never do.
      ...(hasRemaining ? { nextCursor: encodeRollupCursor(next) } : {}),
    };
  }
}

/**
 * Source coverage describes the whole Station, so a filtered read restates
 * it for the filter. With nothing matching, Station observed nothing it can
 * attribute here: that is unknown, not a complete zero. Capture counts are
 * per engine, never per connection, so a connection read is at most partial.
 * Offline, stale and unknown sources keep their own state.
 */
function narrowedCoverage(
  coverage: UsageCoverage,
  anyMatch: boolean,
  connectionFiltered: boolean,
): UsageCoverage {
  if (coverage.state !== 'complete' && coverage.state !== 'partial')
    return coverage;
  if (!anyMatch)
    return {
      ...coverage,
      state: 'unknown',
      reason: 'no usage observations match this filter in this window',
    };
  if (!connectionFiltered) return coverage;
  return {
    ...coverage,
    state: 'partial',
    reason: [
      coverage.reason,
      'Connection totals exclude usage without recorded connection attribution. Capture counts describe the engine.',
    ]
      .filter(Boolean)
      .join(' '),
  };
}

/**
 * Bounded remote Station adapter. The capability handshake is mandatory: a
 * random HTTP endpoint never becomes a usage source just because it replied.
 */
export class RemoteStationUsageReceiptSource implements UsageReceiptSource {
  constructor(
    readonly stationId: string,
    private readonly apiBase: string,
    private readonly credential: string,
    private readonly grantedScope: string,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  async read(
    request: UsageRollupRequest,
    _authority: UsageRollupReadAuthority,
    signal: AbortSignal,
  ) {
    if (
      !pairingScopeIncludes(this.grantedScope, PAIRING_SCOPE_ORCHESTRATION_READ)
    ) {
      throw new Error('peer credential lacks orchestration:read');
    }
    const headers = { Authorization: `Bearer ${this.credential}` };
    const handshake = await this.fetchImpl(
      `${this.apiBase}${PUBLIC_STATION_HANDSHAKE_PATH}`,
      {
        signal,
      },
    );
    if (!handshake.ok) throw new Error('handshake rejected');
    const identity = parsePublicStationHandshake(
      await parseBoundedJson(handshake, 64 * 1024),
    );
    if (!identity || identity.environmentId !== this.stationId) {
      throw new Error('handshake environment mismatch');
    }
    const params = new URLSearchParams({
      from: request.from,
      to: request.to,
      // A peer rollup is a leaf read. Without this guard A -> B -> C could
      // turn one user request into recursive peer fanout.
      localOnly: '1',
      pageSize: String(
        Math.min(request.pageSize ?? 50, USAGE_ROLLUP_MAX_PAGE_SIZE),
      ),
    });
    if (request.groupBy) params.set('groupBy', request.groupBy);
    if (request.cursor) params.set('cursor', request.cursor);
    if (request.drilldown === false) params.set('drilldown', '0');
    params.set('includeAggregate', '1');
    const response = await this.fetchImpl(
      `${this.apiBase}/api/analytics/usage-rollup?${params}`,
      { signal, headers },
    );
    if (response.status === 401 || response.status === 403)
      throw new UsageNotSharedError();
    if (!response.ok) throw new Error(`usage read failed (${response.status})`);
    const body = parseUsageRollupBody(
      await parseBoundedJson(response, 512 * 1024),
      this.stationId,
      request,
    );
    const peerCoverage = body.coverage.find(
      (item) => item.stationId === this.stationId,
    ) ?? {
      stationId: this.stationId,
      state: 'partial' as const,
      reason: 'peer did not identify its coverage',
      window: { from: request.from, to: request.to },
    };
    // A peer that understands the drilldown route but not the separate
    // aggregate transfer cannot substantiate a full-window total. Its page is
    // still useful evidence, but the coverage must say it is incomplete.
    const coverage: UsageCoverage =
      body.aggregateReceipts === undefined
        ? {
            ...peerCoverage,
            state: 'partial',
            reason: 'peer did not provide bounded aggregate material',
          }
        : peerCoverage;
    return {
      receipts: body.receipts,
      coverage,
      ...(body.aggregateReceipts
        ? { aggregateReceipts: body.aggregateReceipts }
        : {}),
      ...(request.drilldown !== false && body.nextCursor
        ? { nextCursor: body.nextCursor }
        : {}),
    };
  }
}

type SourceCursor = {
  cursor?: string;
  exhausted: boolean;
  consumed?: number;
  pageSize?: number;
};

function encodeRollupCursor(source: Record<string, SourceCursor>): string {
  const cursor = Buffer.from(JSON.stringify({ version: 2, source })).toString(
    'base64url',
  );
  if (cursor.length > MAX_ROLLUP_CURSOR_CHARS)
    throw new Error('Usage cursor exceeds the transfer limit');
  return cursor;
}

function decodeRollupCursor(
  cursor: string | undefined,
): Record<string, SourceCursor> {
  if (!cursor || cursor.length > MAX_ROLLUP_CURSOR_CHARS) return {};
  try {
    const value = JSON.parse(
      Buffer.from(cursor, 'base64url').toString('utf8'),
    ) as Record<string, unknown>;
    if (
      (value.version !== 1 && value.version !== 2) ||
      !value.source ||
      typeof value.source !== 'object' ||
      Array.isArray(value.source)
    )
      return {};
    return Object.fromEntries(
      Object.entries(value.source).flatMap(([stationId, raw]) => {
        if (typeof stationId !== 'string') return [];
        if (typeof raw === 'string' && raw.length <= MAX_SOURCE_CURSOR_CHARS)
          return [[stationId, { cursor: raw, exhausted: false }]];
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return [];
        const item = raw as Record<string, unknown>;
        if (typeof item.exhausted !== 'boolean') return [];
        if (
          item.cursor !== undefined &&
          (typeof item.cursor !== 'string' ||
            item.cursor.length > MAX_SOURCE_CURSOR_CHARS)
        )
          return [];
        const { consumed, pageSize } = item;
        if (
          (consumed !== undefined || pageSize !== undefined) &&
          (typeof consumed !== 'number' ||
            !Number.isSafeInteger(consumed) ||
            consumed < 0 ||
            consumed > 500 ||
            typeof pageSize !== 'number' ||
            !Number.isSafeInteger(pageSize) ||
            pageSize < 1 ||
            pageSize > USAGE_ROLLUP_MAX_PAGE_SIZE)
        )
          return [];
        return [
          [
            stationId,
            {
              ...(typeof item.cursor === 'string'
                ? { cursor: item.cursor }
                : {}),
              ...(typeof consumed === 'number' && typeof pageSize === 'number'
                ? { consumed, pageSize }
                : {}),
              exhausted: item.exhausted,
            },
          ],
        ];
      }),
    );
  } catch {
    return {};
  }
}

async function parseBoundedJson(
  response: Response,
  maxBytes: number,
): Promise<unknown> {
  const reader = response.body?.getReader();
  if (!reader) throw new Error('peer response has no body');
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) {
        await reader.cancel();
        throw new Error('peer response exceeds byte limit');
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const text = new TextDecoder().decode(Buffer.concat(chunks));
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new Error('peer response is not JSON');
  }
}

function parseUsageRollupBody(
  value: unknown,
  stationId: string,
  request: Pick<UsageRollupRequest, 'from' | 'to'>,
): {
  receipts: UsageReceipt[];
  coverage: UsageCoverage[];
  aggregateReceipts?: UsageReceipt[];
  nextCursor?: string;
} {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('malformed usage rollup response');
  const data = (value as Record<string, unknown>).data;
  if (!data || typeof data !== 'object' || Array.isArray(data))
    throw new Error('malformed usage rollup response');
  const record = data as Record<string, unknown>;
  if (!Array.isArray(record.receipts) || !Array.isArray(record.coverage))
    throw new Error('malformed usage rollup response');
  if (
    record.receipts.length > USAGE_ROLLUP_MAX_PAGE_SIZE ||
    record.coverage.length > 4
  )
    throw new Error('peer response exceeds item limit');
  const receipts = record.receipts.map((receipt) =>
    parseReceipt(receipt, stationId),
  );
  const coverage = record.coverage.map((item) =>
    parseCoverage(item, stationId, request),
  );
  const aggregateReceipts =
    record.aggregateReceipts === undefined
      ? undefined
      : Array.isArray(record.aggregateReceipts) &&
          record.aggregateReceipts.length <= 500
        ? record.aggregateReceipts.map((receipt) =>
            parseReceipt(receipt, stationId),
          )
        : (() => {
            throw new Error('malformed aggregate receipts');
          })();
  const nextCursor = record.nextCursor;
  if (
    nextCursor !== undefined &&
    (typeof nextCursor !== 'string' ||
      nextCursor.length > MAX_SOURCE_CURSOR_CHARS)
  )
    throw new Error('malformed peer cursor');
  return {
    receipts,
    coverage,
    ...(aggregateReceipts ? { aggregateReceipts } : {}),
    ...(typeof nextCursor === 'string' ? { nextCursor } : {}),
  };
}

// A peer supplies evidence, never local connection identities or reviewed
// tariffs. Project only the wire fields we understand, including nested data.
const nonBlank = z.string().refine((value) => value.trim().length > 0);
const observedDate = z
  .string()
  .refine((value) => Number.isFinite(Date.parse(value)));
const amount = z.number().finite().nonnegative();
const cost = z.object({ amount, currency: nonBlank });
const peerReceipt = z.object({
  id: nonBlank,
  stationId: nonBlank,
  provider: nonBlank,
  sourceEventId: z.string().optional(),
  sourceSequence: z.number().int().safe().positive().optional(),
  model: z.string().optional(),
  accountKey: z.string().optional(),
  threadId: z.string().optional(),
  turnId: z.string().optional(),
  conversationId: z.string().optional(),
  taskId: z.string().optional(),
  agentId: z.string().optional(),
  agentName: z.string().optional(),
  projectSlug: z.string().optional(),
  occurredAt: observedDate.optional(),
  observedAt: observedDate.optional(),
  inputTokens: amount.optional(),
  outputTokens: amount.optional(),
  cacheReadTokens: amount.optional(),
  cacheWriteTokens: amount.optional(),
  reasoningTokens: amount.optional(),
  servedModelObservation: z
    .object({
      source: z.literal('opencode-step-started'),
      assistantMessageId: nonBlank,
      providerId: nonBlank,
      modelId: nonBlank,
    })
    .optional(),
  route: z
    .object({
      id: nonBlank,
      modelRevision: nonBlank,
      tariffId: nonBlank,
      provenance: z.object({
        authority: z.enum(['provider-reported', 'host-observed']),
        sourceRef: nonBlank,
      }),
    })
    .optional(),
  reportedCost: cost.optional(),
  estimatedCost: cost
    .extend({
      pricingSnapshotId: nonBlank,
      pricingSnapshotObservedAt: observedDate.optional(),
      pricingSnapshotSource: nonBlank.optional(),
    })
    .optional(),
  pricing: z
    .object({
      status: z.enum(['priced', 'partial', 'unpriced']),
      pricingSnapshotId: nonBlank.optional(),
      pricingSnapshotCapturedAt: observedDate.optional(),
      pricingSnapshotSource: nonBlank.optional(),
      provider: nonBlank.optional(),
      model: nonBlank.optional(),
      currency: nonBlank.optional(),
    })
    .default({ status: 'unpriced' }),
});

function parseReceipt(value: unknown, stationId: string): UsageReceipt {
  const result = peerReceipt.safeParse(value);
  if (!result.success || result.data.stationId !== stationId)
    throw new Error('mismatched usage receipt');
  const { pricing, estimatedCost, provider, model } = result.data;
  if (
    pricing.status === 'priced' &&
    (pricing.provider !== provider ||
      pricing.model !== model ||
      !pricing.pricingSnapshotCapturedAt ||
      !estimatedCost ||
      estimatedCost.currency !== pricing.currency ||
      estimatedCost.pricingSnapshotId !== pricing.pricingSnapshotId ||
      estimatedCost.pricingSnapshotObservedAt !==
        pricing.pricingSnapshotCapturedAt)
  )
    throw new Error('mismatched usage pricing provenance');
  if (pricing.status === 'unpriced' && estimatedCost !== undefined)
    throw new Error('unpriced usage receipt cannot carry an estimate');
  return result.data;
}

const coverageWindow = z.object({ from: z.string(), to: z.string() });
const coverageDetails = z.object({
  state: z.enum(['complete', 'partial', 'offline', 'stale', 'unknown']),
  window: coverageWindow,
  reason: z
    .string()
    .transform((reason) => sanitizeFreeText(reason, 120))
    .optional(),
  observedThrough: observedDate.optional(),
  freshness: z.enum(['fresh', 'stale', 'unknown']).optional(),
  observedTurnCount: z.number().int().safe().nonnegative().optional(),
  usageReportedTurnCount: z.number().int().safe().nonnegative().optional(),
});
const peerCoverageSchema = coverageDetails.extend({
  stationId: nonBlank,
  observedAt: observedDate.optional(),
  droppedReceiptCount: z.number().int().safe().positive().optional(),
  droppedReceiptWindow: coverageWindow.optional(),
  providers: z
    .array(coverageDetails.extend({ provider: nonBlank }))
    .max(32)
    .optional(),
});
function parseCoverage(
  value: unknown,
  stationId: string,
  request: Pick<UsageRollupRequest, 'from' | 'to'>,
): UsageCoverage {
  const result = peerCoverageSchema.safeParse(value);
  if (!result.success || result.data.stationId !== stationId)
    throw new Error('mismatched usage coverage');
  const coverage = result.data;
  const matches = (window: UsageCoverage['window']) =>
    window.from === request.from && window.to === request.to;
  if (
    !matches(coverage.window) ||
    (coverage.droppedReceiptWindow && !matches(coverage.droppedReceiptWindow))
  )
    throw new Error('mismatched usage coverage window');
  if (coverage.providers?.some((provider) => !matches(provider.window)))
    throw new Error('invalid provider coverage');
  return coverage;
}
