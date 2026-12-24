import { sessionReadAuthorityFromRequest } from '@kontourai/station-contracts/tenancy';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { usageCredentialAccountKey } from '../../providers/app-home/app-home-profiles.js';
import type {
  UsageReceiptSource,
  UsageRollupReadAuthority,
} from '../usage-rollup-service.js';
import {
  RemoteStationUsageReceiptSource,
  UsageRollupService,
} from '../usage-rollup-service.js';

const request = { from: '2026-08-01', to: '2026-08-30' } as const;
const authority = sessionReadAuthorityFromRequest(
  'usage-reader',
  undefined,
  undefined,
);

describe('UsageRollupService (station#4135)', () => {
  afterEach(() => vi.useRealTimers());
  function pagedSource(stationId: string, ids: string[]): UsageReceiptSource {
    const aggregateReceipts = ids.map((id) => ({
      id,
      stationId,
      observedAt: '2026-08-02T00:00:00Z',
      provider: 'codex',
      pricing: { status: 'unpriced' as const },
    }));
    return {
      stationId,
      read: async ({ cursor, pageSize }) => {
        const start = Number(cursor ?? 0);
        const end = start + (pageSize ?? 50);
        return {
          receipts: aggregateReceipts.slice(start, end),
          aggregateReceipts,
          coverage: { stationId, state: 'complete', window: request },
          nextCursor: end < ids.length ? String(end) : undefined,
        };
      },
    };
  }
  test.each([1, 2])(
    'preserves unconsumed rows when merging source pages of size %i',
    async (pageSize) => {
      const service = new UsageRollupService([
        pagedSource('local', ['a', 'c', 'e']),
        pagedSource('peer', ['b', 'd', 'f']),
      ]);
      const ids: string[] = [];
      let cursor: string | undefined;
      for (let page = 0; page < 7; page++) {
        const result = await service.read(
          { ...request, cursor, pageSize },
          authority,
        );
        expect(result.rows[0]?.receiptCount).toBe(6);
        ids.push(...result.receipts.map((row) => row.id));
        cursor = result.nextCursor;
        if (!cursor) break;
      }
      expect(ids).toEqual(['a', 'b', 'c', 'd', 'e', 'f']);
      expect(cursor).toBeUndefined();
    },
  );
  test('changing page size never moves a peer past unseen earlier receipts', async () => {
    const service = new UsageRollupService([
      pagedSource('local', ['a', 'c', 'd']),
      pagedSource('peer', ['b', 'y', 'z']),
    ]);
    let cursor: string | undefined;
    const ids: string[] = [];
    for (const pageSize of [2, 4, 4, 4]) {
      const result = await service.read(
        { ...request, cursor, pageSize },
        authority,
      );
      ids.push(...result.receipts.map((row) => row.id));
      cursor = result.nextCursor;
      if (!cursor) break;
    }
    expect(ids).toEqual(['a', 'b', 'c', 'd', 'y', 'z']);
    expect(cursor).toBeUndefined();
  });
  test('resumes all three sources even when their combined cursor exceeds 4 KiB', async () => {
    const sources = ['a', 'b', 'c'].map((stationId) => {
      const source = pagedSource(stationId, [stationId]);
      return {
        ...source,
        read: async (input, authority, signal) => {
          const result = await source.read(
            { ...input, cursor: undefined },
            authority,
            signal,
          );
          const cursor = stationId.repeat(1024);
          return {
            ...result,
            nextCursor: input.cursor ? undefined : cursor,
            receipts: input.cursor === cursor ? result.receipts : [],
          };
        },
      } satisfies UsageReceiptSource;
    });
    const service = new UsageRollupService(sources);
    const first = await service.read(request, authority);
    expect(first.nextCursor?.length).toBeGreaterThan(4096);
    const last = await service.read(
      { ...request, cursor: first.nextCursor },
      authority,
    );
    expect(last.receipts.map((row) => row.id)).toEqual(['a', 'b', 'c']);
    expect(last.nextCursor).toBeUndefined();
  });
  test('an empty filtered source page defers other Stations until its next match is known', async () => {
    const source = pagedSource('local', ['hidden', 'a']);
    const service = new UsageRollupService([
      {
        ...source,
        read: async (input, authority, signal) => {
          const result = await source.read(input, authority, signal);
          return {
            ...result,
            receipts: result.receipts.map((row) =>
              row.id === 'hidden' ? { ...row, provider: 'claude' } : row,
            ),
          };
        },
      },
      pagedSource('peer', ['z']),
    ]);
    const input = { ...request, pageSize: 1, provider: 'codex' };
    const first = await service.read(input, authority);
    expect(first.receipts).toEqual([]);
    expect(first.nextCursor).toBeTruthy();
    const second = await service.read(
      { ...input, cursor: first.nextCursor },
      authority,
    );
    expect(second.receipts.map((row) => row.id)).toEqual(['a']);
    const last = await service.read(
      { ...input, cursor: second.nextCursor },
      authority,
    );
    expect(last.receipts.map((row) => row.id)).toEqual(['z']);
    expect(last.nextCursor).toBeUndefined();
  });
  test('aggregate-only requests skip drilldown and never issue a cursor', async () => {
    const source = pagedSource('local', ['a', 'b']);
    const read = vi.spyOn(source, 'read');
    const result = await new UsageRollupService([source]).read(
      { ...request, drilldown: false, pageSize: 1 },
      authority,
    );
    expect(read.mock.calls[0]?.[0].drilldown).toBe(false);
    expect(result.receipts).toEqual([]);
    expect(result.nextCursor).toBeUndefined();
    expect(result.rows[0]?.receiptCount).toBe(2);
  });
  test('sanitizes failure details before publishing coverage', async () => {
    const service = new UsageRollupService([
      {
        stationId: 'local',
        read: async () => {
          throw new Error(
            'failed https://example.test/private password=fixture-value',
          );
        },
      },
    ]);
    const result = await service.read(request, authority);
    expect(result.coverage[0]?.reason).toContain('failed');
    expect(result.coverage[0]?.reason).not.toMatch(
      /example|private|fixture-value/,
    );
  });

  test('an engine filter excludes other provider receipts and aggregate costs', async () => {
    const receipts = [
      {
        id: 'claude-1',
        occurredAt: '2026-08-10T00:00:00Z',
        observedAt: '2026-08-10T00:00:00Z',
        stationId: 'local',
        provider: 'claude',
        inputTokens: 10,
        reportedCost: { amount: 2, currency: 'USD' },
        pricing: { status: 'unpriced' as const },
      },
      {
        id: 'codex-1',
        occurredAt: '2026-08-10T00:00:00Z',
        observedAt: '2026-08-10T00:00:00Z',
        stationId: 'local',
        provider: 'codex',
        inputTokens: 99,
        reportedCost: { amount: 50, currency: 'USD' },
        pricing: { status: 'unpriced' as const },
      },
    ];
    const source: UsageReceiptSource = {
      stationId: 'local',
      read: async () => ({
        receipts,
        aggregateReceipts: receipts,
        coverage: { stationId: 'local', state: 'complete', window: request },
      }),
    };
    const result = await new UsageRollupService([source]).read(
      { ...request, provider: 'claude' },
      authority,
    );
    expect(result.receipts.map((r) => r.provider)).toEqual(['claude']);
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0].inputTokens).toBe(10);
    expect(result.rows[0].reportedCost?.amount).toBe(2);
  });

  test.each([null, 'work'])(
    'account filter %s keeps only attributed receipts and matching aggregates',
    async (credentialProfileRef) => {
      const receipts = [undefined, null, 'work', 'personal'].map(
        (ref, index) => ({
          id: `account-${index}`,
          provider: 'codex',
          stationId: 'local',
          observedAt: '2026-08-10T00:00:00Z',
          inputTokens: 10 + index,
          ...(ref !== undefined
            ? { accountKey: usageCredentialAccountKey('codex', ref) }
            : {}),
          reportedCost: { amount: index + 1, currency: 'USD' },
          pricing: { status: 'unpriced' as const },
        }),
      );
      const source: UsageReceiptSource = {
        stationId: 'local',
        read: async () => ({
          receipts,
          aggregateReceipts: receipts,
          coverage: { stationId: 'local', state: 'complete', window: request },
        }),
      };
      const result = await new UsageRollupService([source]).read(
        { ...request, provider: 'codex', credentialProfileRef },
        authority,
      );
      expect(result.receipts).toHaveLength(1);
      expect(result.receipts[0]?.accountKey).toBe(
        usageCredentialAccountKey('codex', credentialProfileRef),
      );
      expect(result.rows[0]?.reportedCost?.amount).toBe(
        credentialProfileRef === null ? 2 : 3,
      );
      expect(result.coverage[0]?.state).toBe('partial');
      expect(result.coverage[0]?.reason).toContain(
        'without recorded credential-profile attribution',
      );
    },
  );

  test('converts a peer read failure into offline coverage while retaining local receipts', async () => {
    const local: UsageReceiptSource = {
      stationId: 'local',
      read: async () => ({
        receipts: [
          {
            id: 'r',
            stationId: 'local',
            provider: 'claude',
            inputTokens: 4,
            observedAt: '2026-08-10T00:00:00.000Z',
            pricing: { status: 'unpriced' as const },
          },
        ],
        coverage: { stationId: 'local', state: 'complete', window: request },
      }),
    };
    const down: UsageReceiptSource = {
      stationId: 'peer',
      read: async () => {
        throw new Error('connection refused');
      },
    };
    const result = await new UsageRollupService([local, down]).read(
      request,
      authority,
    );
    expect(result.rows[0]?.inputTokens).toBe(4);
    expect(result.coverage).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ stationId: 'peer', state: 'offline' }),
      ]),
    );
  });

  test.each([401, 403])(
    'a Station that answers %s is not offline: its connection does not include usage',
    async (status) => {
      const source = new RemoteStationUsageReceiptSource(
        'peer-a',
        'https://peer.example.test',
        'peer-bearer-credential-0123456789abcdef',
        'orchestration:read orchestration:operate',
        async (url) =>
          String(url).includes('.well-known')
            ? new Response(
                JSON.stringify({
                  schemaVersion: 1,
                  environmentId: 'peer-a',
                  authentication: { scheme: 'bearer', protocolVersion: 1 },
                  transports: { http: 1, sse: 1, websocket: 1 },
                  compatibility: {
                    serverVersion: 'test',
                    protocolVersion: 1,
                    minClientProtocol: 1,
                  },
                }),
              )
            : new Response('{}', { status }),
      );
      const result = await new UsageRollupService([source]).read(
        request,
        authority,
      );
      expect(result.coverage).toEqual([
        expect.objectContaining({
          stationId: 'peer-a',
          state: 'unknown',
          reason: 'This connection does not include usage from that Station.',
        }),
      ]);
    },
  );

  test('requires the narrow read authority and rejects unbounded source sets', async () => {
    const source: UsageReceiptSource = {
      stationId: 'local',
      read: async () => ({
        receipts: [],
        coverage: { stationId: 'local', state: 'complete', window: request },
      }),
    };
    expect(
      () =>
        new UsageRollupService([
          source,
          { ...source, stationId: 'two' },
          { ...source, stationId: 'three' },
          { ...source, stationId: 'four' },
        ]),
    ).toThrow(/1-3/);
    await expect(
      new UsageRollupService([source]).read(request, {
        canReadUsageRollup: false,
      } as any),
    ).rejects.toThrow(/denied/);
  });

  test('turns an abort-ignoring peer into stale coverage at the fixed deadline', async () => {
    vi.useFakeTimers();
    const hanging: UsageReceiptSource = {
      stationId: 'peer-hanging',
      read: async () => new Promise(() => undefined),
    };
    const pending = new UsageRollupService([hanging]).read(request, authority);
    await vi.advanceTimersByTimeAsync(3_000);
    await expect(pending).resolves.toMatchObject({
      coverage: [
        expect.objectContaining({ state: 'stale', reason: 'deadline' }),
      ],
    });
  });

  test('uses the configured bearer only after an exact Station handshake and folds a remote replay once', async () => {
    let accountKey: unknown = usageCredentialAccountKey('claude', 'work');
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const source = new RemoteStationUsageReceiptSource(
      'peer-a',
      'https://peer.example.test',
      'peer-bearer-credential-0123456789abcdef',
      'orchestration:read',
      async (url, init) => {
        calls.push({ url: String(url), init });
        if (String(url).includes('.well-known')) {
          return new Response(
            JSON.stringify({
              schemaVersion: 1,
              environmentId: 'peer-a',
              authentication: { scheme: 'bearer', protocolVersion: 1 },
              transports: { http: 1, sse: 1, websocket: 1 },
              compatibility: {
                serverVersion: 'test',
                protocolVersion: 1,
                minClientProtocol: 1,
              },
            }),
          );
        }
        return new Response(
          JSON.stringify({
            success: true,
            data: {
              receipts: [
                {
                  id: 'same-receipt',
                  privateDebug: 'fixture-only',
                  pricing: { status: 'unpriced', privateDebug: 'fixture-only' },
                  connectionId: 'peer-connection',
                  stationId: 'peer-a',
                  provider: 'claude',
                  inputTokens: 9,
                  accountKey,
                  observedAt: '2026-08-20T00:00:00.000Z',
                },
                {
                  id: 'same-receipt',
                  privateDebug: 'fixture-only',
                  pricing: { status: 'unpriced', privateDebug: 'fixture-only' },
                  connectionId: 'peer-connection',
                  stationId: 'peer-a',
                  provider: 'claude',
                  inputTokens: 9,
                  accountKey,
                  observedAt: '2026-08-20T00:00:00.000Z',
                },
              ],
              coverage: [
                {
                  stationId: 'peer-a',
                  state: 'complete',
                  window: request,
                  privateDebug: 'fixture-only',
                  providers: [
                    {
                      provider: 'claude',
                      state: 'complete',
                      window: request,
                      reason: 'password=fixture-only',
                    },
                  ],
                },
              ],
            },
          }),
        );
      },
    );
    const result = await new UsageRollupService([source]).read(
      request,
      authority,
    );
    expect(result.rows[0]).toMatchObject({ inputTokens: 9, receiptCount: 1 });
    expect(calls).toHaveLength(2);
    expect(calls[1]?.init?.headers).toEqual({
      Authorization: 'Bearer peer-bearer-credential-0123456789abcdef',
    });
    expect(calls[1]?.url).toContain('localOnly=1');
    expect(result.receipts[0]?.accountKey).toBe(accountKey);
    expect(JSON.stringify(result)).not.toMatch(/fixture-only|peer-connection/);
    expect(result.coverage[0]?.providers?.[0]?.reason).toContain('[REDACTED]');
    accountKey = null;
    const malformed = await new UsageRollupService([source]).read(
      request,
      authority,
    );
    expect(malformed.rows).toHaveLength(0);
    expect(malformed.coverage[0]?.state).toBe('offline');
  });

  test('keeps cursors source-owned and rejects a malformed or mismatched peer body', async () => {
    const local: UsageReceiptSource = {
      stationId: 'local',
      read: async (input) => ({
        receipts: [
          {
            id: 'local',
            stationId: 'local',
            provider: 'claude',
            observedAt: '2026-08-10T00:00:00.000Z',
            pricing: { status: 'unpriced' as const },
          },
        ],
        coverage: { stationId: 'local', state: 'complete', window: request },
        nextCursor: input.cursor ? undefined : 'local-next',
      }),
    };
    const first = await new UsageRollupService([local]).read(
      request,
      authority,
    );
    expect(first.nextCursor).toBeTruthy();
    await new UsageRollupService([local]).read(
      { ...request, cursor: first.nextCursor },
      authority,
    );

    const remote = new RemoteStationUsageReceiptSource(
      'peer-a',
      'https://peer.example.test',
      'credential',
      'orchestration:read',
      async (url) =>
        String(url).includes('.well-known')
          ? new Response(
              JSON.stringify({
                schemaVersion: 1,
                environmentId: 'peer-a',
                authentication: { scheme: 'bearer', protocolVersion: 1 },
                transports: { http: 1, sse: 1, websocket: 1 },
                compatibility: {
                  serverVersion: 'test',
                  protocolVersion: 1,
                  minClientProtocol: 1,
                },
              }),
            )
          : new Response(
              JSON.stringify({
                success: true,
                data: {
                  receipts: [
                    { id: 'bad', stationId: 'other', provider: 'claude' },
                  ],
                  coverage: [],
                },
              }),
            ),
    );
    await expect(
      remote.read(request, authority, new AbortController().signal),
    ).rejects.toThrow(/mismatched/);
  });

  test('marks exhausted sources and never replays their first page while totals remain stable', async () => {
    const calls: Array<{ cursor?: string; drilldown?: boolean }> = [];
    const source: UsageReceiptSource = {
      stationId: 'local',
      read: async (input) => {
        calls.push({ cursor: input.cursor, drilldown: input.drilldown });
        return {
          aggregateReceipts: [
            {
              id: 'one',
              stationId: 'local',
              provider: 'claude',
              inputTokens: 1,
              observedAt: '2026-08-10T00:00:00.000Z',
              pricing: { status: 'unpriced' as const },
            },
            {
              id: 'two',
              stationId: 'local',
              provider: 'claude',
              inputTokens: 2,
              observedAt: '2026-08-11T00:00:00.000Z',
              pricing: { status: 'unpriced' as const },
            },
          ],
          receipts: input.cursor
            ? [
                {
                  id: 'two',
                  stationId: 'local',
                  provider: 'claude',
                  observedAt: '2026-08-11T00:00:00.000Z',
                  pricing: { status: 'unpriced' as const },
                },
              ]
            : [
                {
                  id: 'one',
                  stationId: 'local',
                  provider: 'claude',
                  observedAt: '2026-08-10T00:00:00.000Z',
                  pricing: { status: 'unpriced' as const },
                },
              ],
          coverage: { stationId: 'local', state: 'complete', window: request },
          ...(input.cursor ? {} : { nextCursor: 'two' }),
        };
      },
    };
    const service = new UsageRollupService([source]);
    const first = await service.read(request, authority);
    const second = await service.read(
      { ...request, cursor: first.nextCursor },
      authority,
    );
    expect(first.rows[0]?.inputTokens).toBe(3);
    expect(second.rows[0]?.inputTokens).toBe(3);
    expect(second.receipts.map((item) => item.id)).toEqual(['two']);
    expect(second.nextCursor).toBeUndefined();
    await service.read({ ...request, cursor: first.nextCursor }, authority);
    expect(calls.at(-1)).toEqual({ cursor: 'two', drilldown: true });
  });

  test('discloses globally capped aggregate material by source instead of silently folding the earliest 500', async () => {
    const source = (stationId: string): UsageReceiptSource => ({
      stationId,
      read: async () => {
        const aggregateReceipts = Array.from({ length: 200 }, (_, index) => ({
          id: `${stationId}-${String(index).padStart(3, '0')}`,
          stationId,
          provider: 'claude',
          inputTokens: 1,
          observedAt: '2026-08-10T00:00:00.000Z',
          pricing: { status: 'unpriced' as const },
        }));
        return {
          receipts: aggregateReceipts,
          aggregateReceipts,
          coverage: { stationId, state: 'complete' as const, window: request },
        };
      },
    });
    const result = await new UsageRollupService([
      source('source-a'),
      source('source-b'),
      source('source-c'),
    ]).read({ ...request, groupBy: 'station' }, authority);

    expect(
      result.rows.reduce((total, row) => total + (row.inputTokens ?? 0), 0),
    ).toBe(500);
    expect(result.coverage).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          stationId: 'source-c',
          state: 'partial',
          reason: 'aggregate receipt cap reached',
          droppedReceiptCount: 100,
          droppedReceiptWindow: request,
        }),
      ]),
    );
    expect(
      result.coverage.some((coverage) => coverage.state === 'complete'),
    ).toBe(true);
    expect(
      result.coverage.every((coverage) => coverage.state === 'complete'),
    ).toBe(false);
  });

  test('does not disclose an aggregate cap when cross-source replacements deduplicate below it', async () => {
    const source = (
      stationId: string,
      observedAt: string,
    ): UsageReceiptSource => ({
      stationId,
      read: async () => {
        const aggregateReceipts = Array.from({ length: 300 }, (_, index) => ({
          id: `shared-${String(index).padStart(3, '0')}`,
          stationId,
          provider: 'claude',
          inputTokens: stationId === 'source-b' ? 2 : 1,
          observedAt,
          pricing: { status: 'unpriced' as const },
        }));
        return {
          receipts: aggregateReceipts,
          aggregateReceipts,
          coverage: { stationId, state: 'complete' as const, window: request },
        };
      },
    });
    const result = await new UsageRollupService([
      source('source-a', '2026-08-10T00:00:00.000Z'),
      source('source-b', '2026-08-11T00:00:00.000Z'),
    ]).read(request, authority);

    expect(result.rows[0]).toMatchObject({
      inputTokens: 600,
      receiptCount: 300,
    });
    expect(result.coverage).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ stationId: 'source-a', state: 'complete' }),
        expect.objectContaining({ stationId: 'source-b', state: 'complete' }),
      ]),
    );
    expect(
      result.coverage.some(
        (coverage) => coverage.reason === 'aggregate receipt cap reached',
      ),
    ).toBe(false);
  });

  test('rejects a hostile peer body larger than its streaming byte cap and invalid nested coverage', async () => {
    const source = new RemoteStationUsageReceiptSource(
      'peer-a',
      'https://peer.example.test',
      'credential',
      'orchestration:read',
      async (url) =>
        String(url).includes('.well-known')
          ? new Response(
              JSON.stringify({
                schemaVersion: 1,
                environmentId: 'peer-a',
                authentication: { scheme: 'bearer', protocolVersion: 1 },
                transports: { http: 1, sse: 1, websocket: 1 },
                compatibility: {
                  serverVersion: 'test',
                  protocolVersion: 1,
                  minClientProtocol: 1,
                },
              }),
            )
          : new Response(
              JSON.stringify({
                success: true,
                data: {
                  receipts: [],
                  coverage: [
                    {
                      stationId: 'peer-a',
                      state: 'complete',
                      window: request,
                      providers: [
                        {
                          provider: 'claude',
                          state: 'complete',
                          window: { from: 'wrong', to: request.to },
                        },
                      ],
                    },
                  ],
                },
              }),
            ),
    );
    await expect(
      source.read(request, authority, new AbortController().signal),
    ).rejects.toThrow(/provider coverage/);
    const oversized = new RemoteStationUsageReceiptSource(
      'peer-a',
      'https://peer.example.test',
      'credential',
      'orchestration:read',
      async (url) =>
        String(url).includes('.well-known')
          ? new Response(
              JSON.stringify({
                schemaVersion: 1,
                environmentId: 'peer-a',
                authentication: { scheme: 'bearer', protocolVersion: 1 },
                transports: { http: 1, sse: 1, websocket: 1 },
                compatibility: {
                  serverVersion: 'test',
                  protocolVersion: 1,
                  minClientProtocol: 1,
                },
              }),
            )
          : new Response('x'.repeat(512 * 1024 + 1)),
    );
    await expect(
      oversized.read(request, authority, new AbortController().signal),
    ).rejects.toThrow(/byte limit/);
  });
});

test('Task outcome joins use full-window canonical receipts and exact Station identity, preserving unknown outcomes and zero reports', async () => {
  const receipts = ['local', 'peer'].map((stationId) => ({
    id: `${stationId}-usage`,
    stationId,
    provider: 'engine',
    taskId: 'same-id',
    observedAt: '2026-08-10T00:00:00.000Z',
    reportedCost: { amount: 0, currency: 'USD' },
    pricing: { status: 'unpriced' as const },
  }));
  const read = vi.fn(
    async (
      tasks: readonly { stationId: string; taskId: string }[],
      passedAuthority: UsageRollupReadAuthority,
    ) => {
      expect(passedAuthority).toBe(authority);
      expect(tasks).toEqual([
        { stationId: 'local', taskId: 'same-id' },
        { stationId: 'peer', taskId: 'same-id' },
      ]);
      return new Map([
        [
          '["local","same-id"]',
          {
            state: 'available' as const,
            taskCreatedAt: '2026-08-01T00:00:00.000Z',
            status: 'done' as const,
          },
        ],
      ]);
    },
  );
  const sources: UsageReceiptSource[] = receipts.map((receipt) => ({
    stationId: receipt.stationId,
    read: async () => ({
      receipts: [],
      aggregateReceipts: [receipt],
      coverage: {
        stationId: receipt.stationId,
        state: 'complete',
        window: request,
      },
    }),
  }));
  const result = await new UsageRollupService(sources, [], { read }).read(
    request,
    authority,
  );
  expect(result.receipts).toEqual([]);
  expect(result.taskOutcomes).toEqual([
    {
      stationId: 'local',
      taskId: 'same-id',
      receiptCount: 1,
      reportedCostBuckets: [{ amount: 0, currency: 'USD' }],
      state: 'available',
      taskCreatedAt: '2026-08-01T00:00:00.000Z',
      status: 'done',
    },
    {
      stationId: 'peer',
      taskId: 'same-id',
      receiptCount: 1,
      reportedCostBuckets: [{ amount: 0, currency: 'USD' }],
      state: 'unavailable',
    },
  ]);
});
