import { createHash } from 'node:crypto';
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  type CanonicalRuntimeEvent,
  SERVER_EVENTS,
} from '@kontourai/station-contracts/runtime-events';
import {
  parseHostedTenantRegistry,
  parseTenantExecutionContext,
  sessionReadAuthorityFromRequest,
  tenantId,
} from '@kontourai/station-contracts/tenancy';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type {
  AttachedSessionCursor,
  AttachedSessionDescriptor,
  AttachedSessionReadResult,
  AttachedSessionSource,
} from '../../../providers/sessions/attached-session-source.js';
import {
  ClaudeTranscriptSessionSource,
  TRANSCRIPT_LINE_SKIPPED_CODE,
} from '../../../providers/sessions/claude-transcript-session-source.js';
import { LOCAL_OPERATOR_PRINCIPAL_ID } from '../../identity/principal-resolver.js';
import {
  type AttachedProjectRoot,
  AttachedSessionFollowService,
  resolveAttachedProjectRoot,
  resolveAttachedProjectRoots,
  resolveAttachedSessionPollInterval,
} from '../attached-session-follow-service.js';
import { ConversationHistoryReadService } from '../conversation-history-read-service.js';
import { EventBus } from '../event-bus.js';
import { EventStore, EventStoreIngressError } from '../event-store.js';
import type { SessionAnswerabilityObservation } from '../open-requests.js';
import { buildOrchestrationSessionSummary } from '../orchestration-session-state.js';
import { SessionAuthorization } from '../session-authorization.js';

/**
 * The process-local half of the answerability decoration
 * (archive#1778). These tests are about the builder's MERGE behaviour, so
 * every call states the observation explicitly rather than hiding it behind
 * a shim — the required option is the enforcement mechanism, and a test
 * helper that supplied it implicitly would be the first place it stopped
 * being enforced.
 */
const OBSERVATION: SessionAnswerabilityObservation = {
  threadAttachment: 'detached',
  providerRegistered: true,
  observedBy: 'test-instance#0',
  observedAt: '2026-08-03T00:00:00.000Z',
};

// `ProjectConfig.workingDirectory` is stored with a LITERAL `~`
// (`project-service.ts` normalises nothing on create; `terminal-service.ts`'s
// comment says so outright), so the tilde path is the repo's norm rather than
// an edge case. Pointing `homedir()` at the per-test temp directory is what
// lets a tilde-stored project be exercised against real files.
const home = vi.hoisted(() => ({ dir: '' }));
vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:os')>();
  return { ...actual, homedir: () => home.dir || actual.homedir() };
});

const metrics = vi.hoisted(() => ({
  orchestrationEventsPersisted: { add: vi.fn() },
  orchestrationEventPersistDuration: { record: vi.fn() },
  attachedSessionDiscovery: { add: vi.fn() },
  attachedSessionScanDuration: { record: vi.fn() },
  attachedSessionEventsImported: { add: vi.fn() },
  attachedSessionProjectAttribution: { add: vi.fn() },
  sessionOwnerCacheOps: { add: vi.fn() },
}));

vi.mock('../../../telemetry/metrics.js', () => metrics);

let session = {
  provider: 'claude',
  sessionId: 'session-1',
  threadId: 'external:claude:hashed-session-1',
  cwd: '',
  createdAt: '2026-07-22T00:00:00.000Z',
  sourceHandle: 'opaque-source-handle',
};

/**
 * Whether the volume the tests run on folds case, decided by observation
 * rather than by `process.platform` — darwin's default APFS volume folds
 * case, an ext4 volume does not, and either can be mounted the other way.
 * On a case-sensitive volume two spellings are genuinely two directories, so
 * the case-variant tie has nothing to assert.
 */
function caseInsensitiveVolume(): boolean {
  const probe = mkdtempSync(join(tmpdir(), 'station-case-probe-'));
  try {
    mkdirSync(join(probe, 'repository'));
    return (
      realpathSync.native(join(probe, 'REPOSITORY')) ===
      realpathSync.native(join(probe, 'repository'))
    );
  } catch {
    return false;
  } finally {
    rmSync(probe, { recursive: true, force: true });
  }
}

function event(id: string, delta = 'hello') {
  return {
    eventId: id,
    provider: 'claude' as const,
    threadId: session.threadId,
    createdAt: '2026-07-22T00:00:01.000Z',
    method: 'content.text-delta' as const,
    itemId: 'item-1',
    delta,
  };
}

function identityRegistry(nativeIdField: string) {
  return {
    get: () =>
      ({
        nativeSessionIdentity: (cursor: unknown) => {
          if (!cursor || typeof cursor !== 'object' || Array.isArray(cursor)) {
            return undefined;
          }
          const value = cursor as Record<string, unknown>;
          const sessionId = value[nativeIdField];
          return typeof sessionId === 'string'
            ? { sessionId, affinity: value.sourceAffinity }
            : undefined;
        },
      }) as never,
  };
}

describe('AttachedSessionFollowService', () => {
  let dir: string;
  let store: EventStore;
  let eventBus: EventBus;

  beforeEach(() => {
    dir = realpathSync.native(
      mkdtempSync(join(tmpdir(), 'station-attached-follow-')),
    );
    home.dir = dir;
    mkdirSync(join(dir, 'repository', 'app'), { recursive: true });
    session = { ...session, cwd: join(dir, 'repository', 'app') };
    store = new EventStore(join(dir, 'orchestration.sqlite'));
    eventBus = new EventBus();
    vi.clearAllMocks();
  });

  afterEach(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });

  test('slows quiet discovery and stops scheduling on shutdown', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const resolveProjectRoots = vi.fn(async () => []);
    const source: AttachedSessionSource = {
      provider: 'claude',
      kind: 'claude-transcript',
      discover: vi.fn(async () => ({ outcome: 'ok' as const, sessions: [] })),
      read: vi.fn(),
    };
    const service = new AttachedSessionFollowService({
      sources: [source],
      eventStore: store,
      eventBus,
      listProjects: () => [],
      resolveProjectRoots,
    });
    try {
      service.start(5_000);
      await vi.advanceTimersByTimeAsync(4_999);
      expect(source.discover).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(source.discover).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(3_999);
      expect(source.discover).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(source.discover).toHaveBeenCalledTimes(2);
      expect(resolveProjectRoots).not.toHaveBeenCalled();
      await service.stop();
      await vi.advanceTimersByTimeAsync(30_000);
      expect(source.discover).toHaveBeenCalledTimes(2);
    } finally {
      await service.stop();
      vi.useRealTimers();
    }
  });

  // The engine keeps its own copy of a chat that was deleted in Station. Its
  // Session is gone, so only the delete's note knows the copy was Station's.
  test.each([
    ['found under its own id', 'claude', session.threadId, undefined],
    ['known by the engine’s id', 'claude', 'claude:1', session.sessionId],
    ['run over ACP', 'acp', 'grok-build:1', session.sessionId],
  ])(
    'never lists a deleted chat as one from outside: %s',
    async (_how, provider, deleted, nativeSessionId) => {
      const outside = {
        ...session,
        threadId: 'external:claude:outside',
        sessionId: 'outside-native',
        sourceHandle: 'outside',
      };
      const read = vi.fn(async () => ({
        outcome: 'ok' as const,
        events: [],
        cursor: 1,
      }));
      const service = new AttachedSessionFollowService({
        sources: [
          {
            provider: 'claude',
            kind: 'claude-transcript',
            discover: async () => ({
              outcome: 'ok',
              sessions: [session, outside],
            }),
            read,
          },
        ],
        eventStore: store,
        eventBus,
        listProjects: () => [],
        resolveProjectRoots: async () => [],
      });
      const notes = store.conversationDeletions;
      notes.prepare({
        conversationId: deleted,
        requestedAt: new Date().toISOString(),
        engineMayRun: false,
        sessions: [
          {
            sessionId: deleted,
            conversationId: deleted,
            provider,
            ...(nativeSessionId ? { nativeSessionId } : {}),
          },
        ],
      });
      notes.startRemoving(deleted);
      await service.pollNow();
      const archive = await service.listArchive(
        { offset: 0, search: '' },
        () => {},
      );
      expect(archive.sessions.map((entry) => entry.cwd)).toEqual([outside.cwd]);
      expect(store.readSessionByThread(session.threadId)).toBeUndefined();
      expect(read).not.toHaveBeenCalledWith(session, expect.anything());
    },
  );

  test('stops scanning older external conversations beyond metadata until an explicit browse', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const read = vi.fn();
    const locateProjects = vi.fn(async () => []);
    const sources: AttachedSessionSource[] = [
      'claude',
      'codex',
      'opencode',
      'grok',
    ].map((provider) => ({
      provider,
      kind: `${provider}-disk`,
      discover: async () => ({
        outcome: 'ok',
        sessions: [
          {
            ...session,
            provider,
            threadId: `external:${provider}:historical`,
            modifiedAtMs: Date.now() - 3_600_000,
          },
        ],
      }),
      read,
    }));
    const service = new AttachedSessionFollowService({
      sources,
      eventStore: store,
      eventBus,
      listProjects: () => [],
      resolveProjectRoots: locateProjects,
    });
    try {
      service.start();
      await vi.advanceTimersByTimeAsync(0);
      expect(locateProjects).not.toHaveBeenCalled();
      expect(read).not.toHaveBeenCalled();
      expect(store.readSessions()).toHaveLength(0);
      const archive = await service.listArchive(
        { offset: 0, search: '' },
        () => {},
      );
      expect(archive.sessions.map((entry) => entry.provider).sort()).toEqual([
        'claude',
        'codex',
        'grok',
        'opencode',
      ]);
      expect(store.readSessions()).toHaveLength(0);
    } finally {
      await service.stop();
      vi.useRealTimers();
    }
  });

  function auditWrites() {
    const probe = new DatabaseSync(join(dir, 'orchestration.sqlite'));
    probe.exec(`
      CREATE TABLE follower_write_audit (target TEXT PRIMARY KEY, updates INTEGER NOT NULL);
      INSERT INTO follower_write_audit VALUES ('session', 0), ('history', 0);
      CREATE TRIGGER follower_session_update AFTER UPDATE ON provider_session_state
      BEGIN UPDATE follower_write_audit SET updates = updates + 1 WHERE target = 'session'; END;
      CREATE TRIGGER follower_history_update AFTER UPDATE ON orchestration_conversation_history
      BEGIN UPDATE follower_write_audit SET updates = updates + 1 WHERE target = 'history'; END;
    `);
    return {
      counts: () =>
        Object.fromEntries(
          probe
            .prepare('SELECT target, updates FROM follower_write_audit')
            .all()
            .map((row) => [String(row.target), Number(row.updates)]),
        ),
      close: () => probe.close(),
    };
  }

  function persistedAttachment() {
    const persisted = store.readSessionByThread(session.threadId);
    if (!persisted) throw new Error('attachment was not persisted');
    return persisted;
  }

  function history() {
    return store.listConversationHistoryPage({
      ownerUserId: LOCAL_OPERATOR_PRINCIPAL_ID,
      limit: 10,
    }).records;
  }

  function summary() {
    return buildOrchestrationSessionSummary({
      answerability: OBSERVATION,
      persisted: persistedAttachment(),
      events: store.listEvents(session.threadId).map((row) => row.payload),
    });
  }

  // Review item 1: a source written without new events (a step still
  // streaming, a subagent's transcript) keeps the attachment's last write
  // current, so the summary reads an open turn as active.
  test("records the source's own newest write, at 30-second steps, and the summary reads it", async () => {
    const started = new Date(Date.now() - 20 * 60_000).toISOString();
    const at = (msAgo: number) => new Date(Date.now() - msAgo).toISOString();
    const firstWrite = at(60_000);
    const source: AttachedSessionSource = {
      provider: 'claude',
      kind: 'claude-transcript',
      discover: vi.fn().mockResolvedValue({ sessions: [session] }),
      read: vi
        .fn()
        .mockResolvedValueOnce({
          outcome: 'ok',
          events: [
            {
              eventId: 'turn-1',
              provider: 'claude',
              threadId: session.threadId,
              createdAt: started,
              method: 'turn.started',
              turnId: 'turn-1',
              prompt: 'long job',
            },
          ],
          cursor: 10,
          sourceWriteAt: firstWrite,
        })
        // Ten seconds later: not worth a row write.
        .mockResolvedValueOnce({
          outcome: 'ok',
          events: [],
          cursor: 10,
          sourceWriteAt: at(50_000),
        })
        // A source write dated past the skew allowance is not recorded.
        .mockResolvedValueOnce({
          outcome: 'ok',
          events: [],
          cursor: 10,
          sourceWriteAt: new Date(Date.now() + 60 * 60_000).toISOString(),
        })
        .mockResolvedValueOnce({
          outcome: 'ok',
          events: [],
          cursor: 10,
          sourceWriteAt: at(5_000),
        }),
    };
    const service = new AttachedSessionFollowService({
      sources: [source],
      eventStore: store,
      eventBus,
      listProjects: () => [
        { slug: 'app', workingDirectory: join(dir, 'repository', 'app') },
      ],
    });
    await service.pollNow();
    expect(persistedAttachment().attachedSource?.lastWriteAt).toBe(firstWrite);
    expect(summary().attachedSourceActivity).toEqual({
      state: 'active',
      lastWriteAt: firstWrite,
    });
    await service.pollNow();
    expect(persistedAttachment().attachedSource?.lastWriteAt).toBe(firstWrite);
    await service.pollNow();
    expect(persistedAttachment().attachedSource?.lastWriteAt).toBe(firstWrite);
    await service.pollNow();
    expect(
      Date.parse(persistedAttachment().attachedSource!.lastWriteAt!),
    ).toBeGreaterThan(Date.parse(firstWrite) + 30_000);
  });

  test('uses the documented default and bounds an invalid poll override', () => {
    expect(resolveAttachedSessionPollInterval(undefined)).toBe(2_000);
    expect(resolveAttachedSessionPollInterval('not-a-number')).toBe(2_000);
    expect(resolveAttachedSessionPollInterval('1')).toBe(250);
    expect(resolveAttachedSessionPollInterval('120000')).toBe(60_000);
  });

  // station#2210: one deterministically un-ingestable event used to abort the
  // poll with an unhandled rejection (~42k in a day on the live desktop
  // instance), while the cursor sat wedged before the event — so every later
  // poll re-emitted it into the same wall. The skip must be identified, the
  // tail must stay alive, and the cursor must advance.
  test('skips a deterministically un-ingestable event and keeps the tail alive', async () => {
    const source: AttachedSessionSource = {
      provider: 'claude',
      kind: 'claude-transcript',
      discover: vi.fn().mockResolvedValue({ sessions: [session] }),
      read: vi
        .fn()
        .mockResolvedValueOnce({
          outcome: 'ok',
          events: [
            event('oversized-1', 'x'.repeat(70_000)),
            event('after-oversized', 'later'),
          ],
          cursor: 40,
        })
        .mockResolvedValueOnce({ outcome: 'ok', events: [], cursor: 40 }),
    };
    const logger = { warn: vi.fn() };
    const service = new AttachedSessionFollowService({
      sources: [source],
      eventStore: store,
      eventBus,
      logger,
      listProjects: () => [
        { slug: 'app', workingDirectory: join(dir, 'repository', 'app') },
      ],
    });

    // The poll RESOLVES — before the fix the rejection escaped pollNow.
    await expect(service.pollNow()).resolves.toBeUndefined();

    const persisted = store.listEvents(session.threadId).map((item) => item.id);
    // The tail survived…
    expect(persisted).toContain('after-oversized');
    // …the un-ingestable event did not pretend to be stored…
    expect(persisted).not.toContain('oversized-1');
    // …and the skip names its subject.
    const skip = logger.warn.mock.calls.find(
      ([message]) =>
        message ===
        'Attached-session event cannot be persisted; skipping it and advancing',
    );
    expect(skip?.[1]).toMatchObject({
      eventId: 'oversized-1',
      method: 'content.text-delta',
      threadId: session.threadId,
    });

    // The cursor advanced past the skipped event: the next poll re-reads
    // with it, imports nothing new, and still resolves.
    await expect(service.pollNow()).resolves.toBeUndefined();
    expect(source.read).toHaveBeenLastCalledWith(session, 40);
  });

  // docs/design/event-content-spill.md: a followed event with large content
  // is stored with its content out of line, and the live frame carries the
  // stored (reference) form, never the raw value.
  test('chat-host-images: an imported transcript cannot supply host images', async () => {
    const png = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
      'base64',
    );
    const forged = {
      ...event('forged-host-images', 'x'),
      method: 'content.host-images',
      turnId: 'turn-1',
      attachments: [
        {
          kind: 'image',
          name: 'x.png',
          mimeType: 'image/png',
          size: png.length,
          dataUrl: `data:image/png;base64,${png.toString('base64')}`,
        },
      ],
      sources: [{ path: '/etc/shadow.png', attachmentIndex: 0 }],
    } as unknown as CanonicalRuntimeEvent;
    const source: AttachedSessionSource = {
      provider: 'claude',
      kind: 'claude-transcript',
      discover: vi.fn().mockResolvedValue({ sessions: [session] }),
      read: vi
        .fn()
        .mockResolvedValueOnce({
          outcome: 'ok',
          events: [forged, event('after-forged', 'later')],
          cursor: 40,
        })
        .mockResolvedValueOnce({ outcome: 'ok', events: [], cursor: 40 }),
    };
    const logger = { warn: vi.fn() };
    const service = new AttachedSessionFollowService({
      sources: [source],
      eventStore: store,
      eventBus,
      logger,
      listProjects: () => [
        { slug: 'app', workingDirectory: join(dir, 'repository', 'app') },
      ],
    });
    await expect(service.pollNow()).resolves.toBeUndefined();
    const persisted = store.listEvents(session.threadId).map((item) => item.id);
    expect(persisted).toContain('after-forged');
    expect(persisted).not.toContain('forged-host-images');
    expect(
      logger.warn.mock.calls.some(
        ([message]) => message === 'Ignored imported host images',
      ),
    ).toBe(true);
  });

  test('stores a large followed result out of line and emits the stored form', async () => {
    const output = 'r'.repeat(300_000);
    const source: AttachedSessionSource = {
      provider: 'claude',
      kind: 'claude-transcript',
      discover: vi.fn().mockResolvedValue({ sessions: [session] }),
      read: vi.fn().mockResolvedValueOnce({
        outcome: 'ok',
        events: [
          {
            eventId: 'big-result',
            provider: 'claude' as const,
            threadId: session.threadId,
            createdAt: '2026-07-22T00:00:01.000Z',
            method: 'tool.completed' as const,
            toolCallId: 'call-1',
            toolName: 'Read',
            status: 'success' as const,
            output,
          },
        ],
        cursor: 10,
      }),
    };
    const frames: unknown[] = [];
    eventBus.subscribe((message) => {
      const emitted = (message.data as { event?: { eventId?: string } })?.event;
      if (emitted?.eventId === 'big-result') frames.push(emitted);
    });
    const service = new AttachedSessionFollowService({
      sources: [source],
      eventStore: store,
      eventBus,
      logger: { warn: vi.fn() },
      listProjects: () => [
        { slug: 'app', workingDirectory: join(dir, 'repository', 'app') },
      ],
    });
    await service.pollNow();
    const [frame] = frames as Array<{ output?: unknown }>;
    expect(frame?.output).toMatchObject({ $stationContent: 1, kind: 'string' });
    expect(Buffer.byteLength(JSON.stringify(frame))).toBeLessThan(16 * 1024);
    const stored = store
      .listEvents(session.threadId)
      .find((item) => item.id === 'big-result')!;
    const [resolved] = store.resolveEventContent([stored]);
    expect((resolved!.payload as { output?: unknown }).output).toBe(output);
  });

  // #216: a Claude transcript record over `maxLineBytes` (typically a large
  // tool result) was skipped with only `outcome: 'line_limit'`, which nothing
  // read, so the call appeared to have no result and nothing said why.
  test('records a visible warning in history for a transcript line over the line limit', async () => {
    const configDir = join(dir, 'claude-config');
    const projectDir = join(configDir, 'projects', 'encoded-project');
    mkdirSync(projectDir, { recursive: true });
    const lines = [
      {
        type: 'user',
        uuid: 'user-1',
        sessionId: 'session-large',
        cwd: session.cwd,
        timestamp: '2026-07-22T00:00:00.000Z',
        message: { role: 'user', content: 'read the image' },
      },
      {
        type: 'assistant',
        uuid: 'assistant-1',
        sessionId: 'session-large',
        timestamp: '2026-07-22T00:00:01.000Z',
        message: {
          content: [
            {
              type: 'tool_use',
              id: 'tool-1',
              name: 'Read',
              input: { path: 'image.png' },
            },
          ],
        },
      },
      {
        type: 'user',
        uuid: 'tool-result-1',
        sessionId: 'session-large',
        timestamp: '2026-07-22T00:00:02.000Z',
        message: {
          content: [
            {
              type: 'tool_result',
              tool_use_id: 'tool-1',
              content: 'x'.repeat(4_096),
            },
          ],
        },
      },
      {
        type: 'assistant',
        uuid: 'assistant-2',
        sessionId: 'session-large',
        timestamp: '2026-07-22T00:00:03.000Z',
        message: { content: [{ type: 'text', text: 'done' }] },
      },
    ].map((line) => `${JSON.stringify(line)}\n`);
    writeFileSync(join(projectDir, 'session-large.jsonl'), lines.join(''));
    const oversizedOffset =
      Buffer.byteLength(lines[0]) + Buffer.byteLength(lines[1]);
    const service = new AttachedSessionFollowService({
      sources: [
        new ClaudeTranscriptSessionSource({ configDir, maxLineBytes: 1_024 }),
      ],
      eventStore: store,
      eventBus,
      listProjects: () => [
        { slug: 'app', workingDirectory: join(dir, 'repository', 'app') },
      ],
    });

    await service.pollNow();
    // A second poll replays nothing and must not duplicate the warning.
    await service.pollNow();

    const [attached] = store
      .readSessions()
      .filter((item) => item.provider === 'claude');
    expect(attached).toBeDefined();
    const imported = store.listEvents(attached!.threadId);
    expect(imported.map((item) => item.method)).toEqual(
      expect.arrayContaining([
        'tool.started',
        'runtime.warning',
        'content.text-delta',
      ]),
    );
    expect(imported.some((item) => item.method === 'tool.completed')).toBe(
      false,
    );
    const warnings = imported.filter(
      (item) => item.method === 'runtime.warning',
    );
    expect(warnings).toHaveLength(1);
    expect(warnings[0]!.turnId).toBe('user-1');
    expect(warnings[0]!.payload).toMatchObject({
      method: 'runtime.warning',
      severity: 'warning',
      code: TRANSCRIPT_LINE_SKIPPED_CODE,
      turnId: 'user-1',
      details: {
        byteOffset: oversizedOffset,
        byteLength: Buffer.byteLength(lines[2]) - 1,
        maxLineBytes: 1_024,
      },
    });
    // Content-free: the skipped record's text never enters history.
    expect(JSON.stringify(warnings[0])).not.toContain('xxxx');
  });

  test('still surfaces a non-ingress append failure as a poll rejection', async () => {
    const source: AttachedSessionSource = {
      provider: 'claude',
      kind: 'claude-transcript',
      discover: vi.fn().mockResolvedValue({ sessions: [session] }),
      read: vi.fn().mockResolvedValueOnce({
        outcome: 'ok',
        events: [event('event-1')],
        cursor: 40,
      }),
    };
    const service = new AttachedSessionFollowService({
      sources: [source],
      eventStore: store,
      eventBus,
      listProjects: () => [
        { slug: 'app', workingDirectory: join(dir, 'repository', 'app') },
      ],
    });
    const append = vi
      .spyOn(store, 'appendEventIfAbsent')
      .mockImplementation(() => {
        throw new Error('disk full');
      });

    // Only a DETERMINISTIC ingress rejection is skipped; anything else keeps
    // failing the poll loudly.
    await expect(service.pollNow()).rejects.toThrow('disk full');
    append.mockRestore();
  });

  test('rejects duplicate registered source implementations', () => {
    const source: AttachedSessionSource = {
      provider: 'claude',
      kind: 'claude-transcript',
      discover: vi.fn(),
      read: vi.fn(),
    };

    expect(
      () =>
        new AttachedSessionFollowService({
          sources: [source, { ...source }],
          eventStore: store,
          eventBus,
          listProjects: () => [],
        }),
    ).toThrow(
      'Duplicate attached session source implementation: claude/claude-transcript',
    );

    expect(
      () =>
        new AttachedSessionFollowService({
          sources: [
            { ...source, kind: 'transcript\u0000fixture' },
            {
              ...source,
              provider: 'claude\u0000transcript',
              kind: 'fixture',
            },
          ],
          eventStore: store,
          eventBus,
          listProjects: () => [],
        }),
    ).not.toThrow();
  });

  test('rejects descriptors whose provider does not match their registered source', async () => {
    const mismatched = {
      ...session,
      provider: 'unregistered-provider',
      threadId: 'external:unregistered:session-1',
    };
    const source: AttachedSessionSource = {
      provider: 'claude',
      kind: 'claude-transcript',
      discover: vi
        .fn()
        .mockResolvedValue({ outcome: 'ok', sessions: [mismatched] }),
      read: vi.fn(),
    };
    const emitted = vi.fn();
    eventBus.subscribe(emitted);

    await new AttachedSessionFollowService({
      sources: [source],
      eventStore: store,
      eventBus,
      listProjects: () => [
        { slug: 'app', workingDirectory: join(dir, 'repository', 'app') },
      ],
    }).pollNow();

    expect(source.read).not.toHaveBeenCalled();
    expect(store.readSessions()).toEqual([]);
    expect(store.listEvents(mismatched.threadId)).toEqual([]);
    expect(emitted).not.toHaveBeenCalled();
    expect(metrics.attachedSessionDiscovery.add).toHaveBeenCalledWith(1, {
      source: 'claude-transcript',
      outcome: 'rejected_candidate',
    });
  });

  test.each([
    ['null', null],
    [
      'extra properties',
      { kind: 'tenant-source', ref: 'opaque', path: '/private/source' },
    ],
    ['empty kind', { kind: '', ref: 'opaque' }],
    ['oversized kind', { kind: 'k'.repeat(65), ref: 'opaque' }],
    ['control characters', { kind: 'tenant-source', ref: 'unsafe\u0000ref' }],
    ['oversized reference', { kind: 'tenant-source', ref: 'r'.repeat(513) }],
  ])(
    'rejects %s source affinity before importing or attributing the candidate',
    async (_reason, affinity) => {
      const source: AttachedSessionSource = {
        provider: 'claude',
        kind: 'claude-transcript',
        discover: vi.fn().mockResolvedValue({
          outcome: 'ok',
          sessions: [{ ...session, affinity }],
        }),
        read: vi.fn(),
      };
      await new AttachedSessionFollowService({
        sources: [source],
        eventStore: store,
        eventBus,
        listProjects: () => [{ slug: 'app', workingDirectory: session.cwd }],
      }).pollNow();
      expect(source.read).not.toHaveBeenCalled();
      expect(store.readSessions()).toEqual([]);
      expect(store.listEvents(session.threadId)).toEqual([]);
    },
  );

  test('persists a source-owned affinity snapshot without retaining the producer object', async () => {
    const affinity = { kind: 'tenant-source', ref: 'opaque-tenant-one' };
    const source: AttachedSessionSource = {
      provider: 'claude',
      kind: 'claude-transcript',
      discover: vi.fn().mockResolvedValue({
        outcome: 'ok',
        sessions: [{ ...session, affinity }],
      }),
      read: vi.fn().mockImplementation(async (descriptor) => {
        expect(Object.isFrozen(descriptor)).toBe(true);
        expect(Object.isFrozen(descriptor.affinity)).toBe(true);
        expect(descriptor.affinity).not.toBe(affinity);
        affinity.ref = 'mutated-after-discovery';
        return { outcome: 'ok', events: [], cursor: 0 };
      }),
    };
    await new AttachedSessionFollowService({
      sources: [source],
      eventStore: store,
      eventBus,
      listProjects: () => [{ slug: 'app', workingDirectory: session.cwd }],
    }).pollNow();
    expect(
      store.readSessions().find((item) => item.threadId === session.threadId)
        ?.attachedSource,
    ).toMatchObject({
      affinity: { kind: 'tenant-source', ref: 'opaque-tenant-one' },
    });
  });

  test('does not execute getters on a rejected affinity', async () => {
    const getter = vi.fn(() => 'opaque');
    const affinity = Object.defineProperty({ kind: 'tenant-source' }, 'ref', {
      get: getter,
      enumerable: true,
    });
    const source: AttachedSessionSource = {
      provider: 'claude',
      kind: 'claude-transcript',
      discover: vi.fn().mockResolvedValue({
        outcome: 'ok',
        sessions: [{ ...session, affinity }],
      }),
      read: vi.fn(),
    };
    await new AttachedSessionFollowService({
      sources: [source],
      eventStore: store,
      eventBus,
      listProjects: () => [{ slug: 'app', workingDirectory: session.cwd }],
    }).pollNow();
    expect(getter).not.toHaveBeenCalled();
    expect(source.read).not.toHaveBeenCalled();
    expect(store.readSessions()).toEqual([]);
  });

  test('resolves symlinked nested cwd to the canonical configured root and rejects stale roots', () => {
    const root = join(dir, 'canonical-project');
    const nested = join(root, 'packages', 'app');
    const link = join(dir, 'project-link');
    mkdirSync(nested, { recursive: true });
    symlinkSync(root, link, 'dir');

    expect(
      resolveAttachedProjectRoot(join(link, 'packages', 'app'), [
        { slug: 'project', workingDirectory: root },
      ]),
    ).toEqual({
      state: 'attributed',
      slug: 'project',
      cwd: realpathSync(nested),
      workingDirectory: realpathSync(root),
    });
    expect(
      resolveAttachedProjectRoot(nested, [
        { slug: 'stale', workingDirectory: join(dir, 'missing') },
      ]),
    ).toEqual({ state: 'unattributed' });
  });

  // archive#1462. The old tie-break was `root.length > match.length`, so two
  // projects on one directory resolved to whichever `listProjects()` happened
  // to yield first — a `readdir`-ordered winner, stamped into a
  // content-addressed event id that never re-derives.
  describe('project attribution is deterministic and honest (station#1462)', () => {
    test('two projects on one directory resolve to a named ambiguity, in either input order', () => {
      const root = join(dir, 'repository');
      const nested = join(dir, 'repository', 'app');
      const beta = { slug: 'beta', workingDirectory: nested };
      const alpha = { slug: 'alpha', workingDirectory: nested };

      const forward = resolveAttachedProjectRoot(nested, [alpha, beta]);
      const reversed = resolveAttachedProjectRoot(nested, [beta, alpha]);

      expect(forward).toEqual({
        state: 'ambiguous',
        cwd: realpathSync(nested),
        workingDirectory: realpathSync(nested),
        candidates: ['alpha', 'beta'],
      });
      expect(reversed).toEqual(forward);
      // The outer project still loses to the longer root; ambiguity is about
      // the tie, not about "more than one project matched at all".
      expect(
        resolveAttachedProjectRoot(nested, [
          { slug: 'outer', workingDirectory: root },
          alpha,
          beta,
        ]),
      ).toEqual(forward);
    });

    test('an exact-path match wins over a shorter containing project', () => {
      const root = join(dir, 'repository');
      const nested = join(dir, 'repository', 'app');

      expect(
        resolveAttachedProjectRoot(nested, [
          { slug: 'inner', workingDirectory: nested },
          { slug: 'outer', workingDirectory: root },
        ]),
      ).toEqual({
        state: 'attributed',
        slug: 'inner',
        cwd: realpathSync(nested),
        workingDirectory: realpathSync(nested),
      });
    });

    test('a nested cwd still resolves to the longest containing project', () => {
      const root = join(dir, 'repository');
      const nested = join(dir, 'repository', 'app');
      const deep = join(nested, 'src');
      mkdirSync(deep, { recursive: true });

      expect(
        resolveAttachedProjectRoot(deep, [
          { slug: 'outer', workingDirectory: root },
          { slug: 'inner', workingDirectory: nested },
        ]),
      ).toEqual({
        state: 'attributed',
        slug: 'inner',
        cwd: realpathSync(deep),
        workingDirectory: realpathSync(nested),
      });
    });
  });

  // An attached transcript comes from this host's own engine homes: its
  // session belongs to the local operator. With no recorded owner it would be
  // readable by no caller, so it could never be opened or continued.
  test("records the local operator as the attached session's owner and drops a cached owner before publishing", async () => {
    const source: AttachedSessionSource = {
      provider: 'claude',
      kind: 'claude-transcript',
      discover: vi
        .fn()
        .mockResolvedValue({ outcome: 'ok', sessions: [session] }),
      read: vi.fn().mockResolvedValue({
        outcome: 'ok',
        events: [event('event-1')],
        cursor: 20,
      }),
    };
    const order: string[] = [];
    eventBus.subscribe(({ data }) => {
      const published = data?.event as { method?: string } | undefined;
      order.push(`emit:${published?.method}`);
    });
    const service = new AttachedSessionFollowService({
      sources: [source],
      eventStore: store,
      eventBus,
      invalidateSessionOwner: (threadId) =>
        order.push(`invalidate:${threadId}`),
      listProjects: () => [
        { slug: 'app', workingDirectory: join(dir, 'repository', 'app') },
      ],
    });

    await service.pollNow();

    expect(store.findSessionOwnerUserId(session.threadId)).toBe(
      LOCAL_OPERATOR_PRINCIPAL_ID,
    );
    // The owner cache is dropped for each ownership-shaped event BEFORE a
    // subscriber can re-derive ownership from it.
    expect(order).toEqual([
      `invalidate:${session.threadId}`,
      'emit:session.started',
      `invalidate:${session.threadId}`,
      'emit:session.configured',
      'emit:content.text-delta',
    ]);

    // Readable through the ordinary owner policy: the operator, and a
    // member of the operator's personal account; never anyone else.
    const authz = new SessionAuthorization({
      eventStore: store,
      personalConversationAccess: {
        canRead: (requester, owner) =>
          requester === 'human:device:phone' &&
          owner === LOCAL_OPERATOR_PRINCIPAL_ID,
        ownerIds: () => undefined,
      },
    });
    const as = (userId: string) =>
      sessionReadAuthorityFromRequest(userId, undefined, undefined);
    expect(
      authz.canReadSession(session.threadId, as(LOCAL_OPERATOR_PRINCIPAL_ID)),
    ).toBe(true);
    expect(
      authz.canReadSession(session.threadId, as('human:device:phone')),
    ).toBe(true);
    expect(authz.canReadSession(session.threadId, as('stranger'))).toBe(false);
  });

  // An attached session enveloped before owners were recorded keeps its
  // envelope (same ids, no userId) because its attribution never changes, so
  // the upgraded follower must record the owner on its own or the session
  // stays unreadable while still being followed.
  test('records the operator as owner of a session enveloped before owners were recorded, exactly once', async () => {
    const source: AttachedSessionSource = {
      provider: 'claude',
      kind: 'claude-transcript',
      discover: vi
        .fn()
        .mockResolvedValue({ outcome: 'ok', sessions: [session] }),
      read: vi.fn().mockResolvedValue({
        outcome: 'ok',
        events: [event('event-1')],
        cursor: 20,
      }),
    };
    const listProjects = () => [
      { slug: 'app', workingDirectory: join(dir, 'repository', 'app') },
    ];
    // The pre-upgrade follower: identical envelope ids, no owner.
    const append = store.appendEventIfAbsent.bind(store);
    const legacyAppend = vi
      .spyOn(store, 'appendEventIfAbsent')
      .mockImplementation((stored) => {
        // The pre-upgrade follower never wrote an owner record at all.
        if (
          (stored as { eventId?: string }).eventId?.startsWith(
            'attached-owner:',
          )
        )
          return undefined;
        const metadata = (stored as { metadata?: Record<string, unknown> })
          .metadata;
        if (!metadata) return append(stored);
        const { userId: _dropped, ...rest } = metadata;
        return append({ ...stored, metadata: rest } as never);
      });
    await new AttachedSessionFollowService({
      sources: [source],
      eventStore: store,
      eventBus,
      listProjects,
    }).pollNow();
    legacyAppend.mockRestore();
    expect(store.findSessionOwnerUserId(session.threadId)).toBeUndefined();
    const envelopeIds = store
      .listEvents(session.threadId)
      .map((item) => item.id);

    const invalidated: string[] = [];
    const upgraded = new AttachedSessionFollowService({
      sources: [source],
      eventStore: store,
      eventBus,
      invalidateSessionOwner: (threadId) => invalidated.push(threadId),
      listProjects,
    });
    await upgraded.pollNow();
    await upgraded.pollNow();

    expect(store.findSessionOwnerUserId(session.threadId)).toBe(
      LOCAL_OPERATOR_PRINCIPAL_ID,
    );
    // The envelope was not rewritten; one owner record was added, once.
    const after = store.listEvents(session.threadId).map((item) => item.id);
    expect(after.filter((id) => !envelopeIds.includes(id))).toEqual([
      `attached-owner:${session.threadId}`,
    ]);
    expect(invalidated).toEqual([session.threadId]);
    const authz = new SessionAuthorization({ eventStore: store });
    expect(
      authz.canReadSession(
        session.threadId,
        sessionReadAuthorityFromRequest(
          LOCAL_OPERATOR_PRINCIPAL_ID,
          undefined,
          undefined,
        ),
      ),
    ).toBe(true);
  });

  // A refused owner write (a deterministic ingress error, skipped so the tail
  // stays alive) must not mark the owner recorded: the next poll retries.
  test('retries the owner record on the next poll when the store refused it', async () => {
    const source: AttachedSessionSource = {
      provider: 'claude',
      kind: 'claude-transcript',
      discover: vi
        .fn()
        .mockResolvedValue({ outcome: 'ok', sessions: [session] }),
      read: vi.fn().mockResolvedValue({ outcome: 'ok', events: [], cursor: 0 }),
    };
    const listProjects = () => [
      { slug: 'app', workingDirectory: join(dir, 'repository', 'app') },
    ];
    // Pre-owner envelope, as the pre-upgrade follower wrote it.
    const append = store.appendEventIfAbsent.bind(store);
    const legacy = vi
      .spyOn(store, 'appendEventIfAbsent')
      .mockImplementation((stored) => {
        // The pre-upgrade follower never wrote an owner record at all.
        if (
          (stored as { eventId?: string }).eventId?.startsWith(
            'attached-owner:',
          )
        )
          return undefined;
        const metadata = (stored as { metadata?: Record<string, unknown> })
          .metadata;
        if (!metadata) return append(stored);
        const { userId: _dropped, ...rest } = metadata;
        return append({ ...stored, metadata: rest } as never);
      });
    await new AttachedSessionFollowService({
      sources: [source],
      eventStore: store,
      eventBus,
      listProjects,
    }).pollNow();
    legacy.mockRestore();

    let refusals = 0;
    const refusing = vi
      .spyOn(store, 'appendEventIfAbsent')
      .mockImplementation((stored) => {
        if (
          (stored as { eventId?: string }).eventId?.startsWith(
            'attached-owner:',
          ) &&
          refusals++ === 0
        ) {
          throw new EventStoreIngressError('simulated refusal');
        }
        return append(stored);
      });
    const warn = vi.fn();
    const upgraded = new AttachedSessionFollowService({
      sources: [source],
      eventStore: store,
      eventBus,
      logger: { warn },
      listProjects,
    });
    await upgraded.pollNow();
    expect(store.findSessionOwnerUserId(session.threadId)).toBeUndefined();
    await upgraded.pollNow();
    refusing.mockRestore();
    expect(refusals).toBe(2);
    expect(store.findSessionOwnerUserId(session.threadId)).toBe(
      LOCAL_OPERATOR_PRINCIPAL_ID,
    );
  });

  // A deterministic refusal keeps being retried, but is logged once per
  // thread rather than once per poll.
  test('logs a persistently refused owner record once, while retrying every poll', async () => {
    const source: AttachedSessionSource = {
      provider: 'claude',
      kind: 'claude-transcript',
      discover: vi
        .fn()
        .mockResolvedValue({ outcome: 'ok', sessions: [session] }),
      read: vi.fn().mockResolvedValue({ outcome: 'ok', events: [], cursor: 0 }),
    };
    const listProjects = () => [
      { slug: 'app', workingDirectory: join(dir, 'repository', 'app') },
    ];
    const append = store.appendEventIfAbsent.bind(store);
    const legacy = vi
      .spyOn(store, 'appendEventIfAbsent')
      .mockImplementation((stored) => {
        if (
          (stored as { eventId?: string }).eventId?.startsWith(
            'attached-owner:',
          )
        )
          return undefined;
        const metadata = (stored as { metadata?: Record<string, unknown> })
          .metadata;
        if (!metadata) return append(stored);
        const { userId: _dropped, ...rest } = metadata;
        return append({ ...stored, metadata: rest } as never);
      });
    await new AttachedSessionFollowService({
      sources: [source],
      eventStore: store,
      eventBus,
      listProjects,
    }).pollNow();
    legacy.mockRestore();

    let attempts = 0;
    const refusing = vi
      .spyOn(store, 'appendEventIfAbsent')
      .mockImplementation((stored) => {
        if (
          (stored as { eventId?: string }).eventId?.startsWith(
            'attached-owner:',
          )
        ) {
          attempts += 1;
          throw new EventStoreIngressError('always refused');
        }
        return append(stored);
      });
    const warn = vi.fn();
    const follower = new AttachedSessionFollowService({
      sources: [source],
      eventStore: store,
      eventBus,
      logger: { warn },
      listProjects,
    });
    for (let poll = 0; poll < 3; poll++) await follower.pollNow();
    refusing.mockRestore();
    expect(attempts).toBe(3);
    expect(
      warn.mock.calls.filter(([message]) =>
        String(message).startsWith('Attached-session owner record'),
      ),
    ).toHaveLength(1);
  });

  test('matches the longest root and preserves idle attachment and history bytes across follower restart', async () => {
    const source: AttachedSessionSource = {
      provider: 'claude',
      kind: 'claude-transcript',
      discover: vi
        .fn()
        .mockResolvedValue({ outcome: 'ok', sessions: [session] }),
      read: vi.fn().mockResolvedValue({
        outcome: 'ok',
        events: [event('event-1')],
        cursor: 20,
      }),
    };
    const emitted = vi.fn();
    eventBus.subscribe(emitted);
    const service = new AttachedSessionFollowService({
      sources: [source],
      eventStore: store,
      eventBus,
      listProjects: () => [
        { slug: 'repository', workingDirectory: join(dir, 'repository') },
        { slug: 'app', workingDirectory: join(dir, 'repository', 'app') },
      ],
    });

    await service.pollNow();
    store.upsertSession({
      ...persistedAttachment(),
      updatedAt: '2026-10-11T00:00:00.000Z',
    });
    const before = persistedAttachment();
    const beforeHistory = history();
    const beforeSummary = summary();
    const audit = auditWrites();
    const currentReads = vi.spyOn(store, 'readSessionByThread');
    try {
      await service.pollNow();
      expect(currentReads).not.toHaveBeenCalled();
      await new AttachedSessionFollowService({
        sources: [source],
        eventStore: store,
        eventBus,
        listProjects: () => [{ slug: 'app', workingDirectory: session.cwd }],
      }).pollNow();
      expect(currentReads).not.toHaveBeenCalled();
      expect(audit.counts()).toEqual({ session: 0, history: 0 });
      expect(persistedAttachment()).toEqual(before);
      expect(history()).toEqual(beforeHistory);
      expect(summary().lastEventAt).toBe(beforeSummary.lastEventAt);
    } finally {
      currentReads.mockRestore();
      audit.close();
    }

    expect(store.readSessions()).toEqual([
      expect.objectContaining({
        threadId: session.threadId,
        provider: 'claude',
      }),
    ]);
    expect(store.listEvents(session.threadId).map((item) => item.id)).toEqual([
      expect.any(String),
      expect.any(String),
      'event-1',
    ]);
    expect(emitted).toHaveBeenCalledTimes(3);
    expect(metrics.attachedSessionEventsImported.add).toHaveBeenCalledWith(1, {
      source: 'claude-transcript',
      method: 'content.text-delta',
    });
  });

  test('same-cursor source activity advances public history without metadata writes or refusal activity', async () => {
    const first = event('same-cursor-first');
    const next = {
      ...event('same-cursor-next'),
      createdAt: '2026-07-22T00:00:02.000Z',
    };
    const raced = { ...next, eventId: 'same-cursor-raced' };
    const refused = {
      ...event('same-cursor-refused', 'x'.repeat(70_000)),
      createdAt: '2026-12-01T00:00:00.000Z',
    };
    const source: AttachedSessionSource = {
      provider: 'claude',
      kind: 'claude-transcript',
      discover: async () => ({ outcome: 'ok', sessions: [session] }),
      read: vi
        .fn()
        .mockResolvedValueOnce({ outcome: 'ok', events: [first], cursor: 20 })
        .mockResolvedValue({
          outcome: 'ok',
          events: [first, refused, next, raced],
          cursor: 20,
        }),
    };
    const service = new AttachedSessionFollowService({
      sources: [source],
      eventStore: store,
      eventBus,
      logger: { warn: vi.fn() },
      listProjects: () => [{ slug: 'app', workingDirectory: session.cwd }],
    });
    await service.pollNow();
    const before = persistedAttachment();
    const peer = new EventStore(join(dir, 'orchestration.sqlite'));
    const stopObserving = store.observeCommits({
      eventCommitted: ({ event: committed }) => {
        if (committed.eventId === next.eventId) peer.appendEventIfAbsent(raced);
      },
    });
    const audit = auditWrites();
    try {
      await service.pollNow();
      expect(store.listEvents(session.threadId).map((row) => row.id)).toContain(
        raced.eventId,
      );
      expect(audit.counts()).toEqual({ session: 0, history: 2 });
      expect(persistedAttachment()).toEqual(before);
      expect(history()[0]?.updatedAt).toBe(next.createdAt);
      expect(summary().lastEventAt).toBe(next.createdAt);
      expect(
        store.listEvents(session.threadId).map((row) => row.id),
      ).not.toContain(refused.eventId);
      expect(metrics.attachedSessionEventsImported.add).toHaveBeenCalledTimes(
        2,
      );
      await service.pollNow();
      expect(audit.counts()).toEqual({ session: 0, history: 2 });
    } finally {
      stopObserving();
      audit.close();
      peer.close();
    }
  });

  test('semantic cursor, handle, affinity and completed-boundary changes persist using durable source activity', async () => {
    const first = event('metadata-source-event');
    let descriptor: AttachedSessionDescriptor = { ...session };
    let cursor: AttachedSessionCursor = {
      offset: 20,
      sourceState: {
        first: 1,
        second: 2,
        nested: { outer: { a: [1, { b: 'value', c: true }], tail: null } },
      },
    };
    let events: CanonicalRuntimeEvent[] = [first];
    const source: AttachedSessionSource = {
      provider: 'claude',
      kind: 'claude-transcript',
      continuationBoundary: 'completed-turn',
      discover: async () => ({ outcome: 'ok', sessions: [descriptor] }),
      read: async () => ({ outcome: 'ok', events, cursor }),
    };
    const service = new AttachedSessionFollowService({
      sources: [source],
      eventStore: store,
      eventBus,
      listProjects: () => [{ slug: 'app', workingDirectory: session.cwd }],
    });
    await service.pollNow();
    store.upsertSession({
      ...persistedAttachment(),
      updatedAt: '2026-10-11T00:00:00.000Z',
    });
    const before = persistedAttachment();
    const audit = auditWrites();
    const refreshes: unknown[] = [];
    const unsubscribe = eventBus.subscribe((frame) => {
      if (
        frame.event !== SERVER_EVENTS.ORCHESTRATION_SESSION_PROJECTION_UPDATED
      )
        return;
      refreshes.push({
        threadId: frame.data?.threadId,
        boundary: persistedAttachment().attachedSource?.completedBoundary,
      });
    });
    try {
      cursor = {
        offset: 20,
        sourceState: {
          nested: { outer: { tail: null, a: [1, { c: true, b: 'value' }] } },
          second: 2,
          first: 1,
        },
      };
      events = [];
      await service.pollNow();
      expect(audit.counts()).toEqual({ session: 0, history: 0 });
      expect(persistedAttachment()).toEqual(before);

      descriptor = {
        ...descriptor,
        sourceHandle: 'replacement-source-handle',
        createdAt: '2026-08-01T00:00:00.000Z',
      };
      await service.pollNow();
      expect(persistedAttachment()).toMatchObject({
        createdAt: session.createdAt,
        updatedAt: first.createdAt,
        resumeCursor: { sourceHandle: descriptor.sourceHandle, cursor },
      });
      expect(history()[0]?.updatedAt).toBe(first.createdAt);

      cursor = { offset: 20, sourceState: { first: 3, second: 2 } };
      await service.pollNow();
      expect(persistedAttachment().resumeCursor).toMatchObject({ cursor });

      const affinity = { kind: 'fixture-source-home', ref: 'opaque-home' };
      descriptor = { ...descriptor, affinity };
      await service.pollNow();
      expect(persistedAttachment().attachedSource?.affinity).toEqual(affinity);

      const completed: CanonicalRuntimeEvent = {
        eventId: 'metadata-completed',
        provider: 'claude',
        threadId: session.threadId,
        createdAt: '2026-07-22T00:00:03.000Z',
        method: 'turn.completed',
        turnId: 'native-turn',
        finishReason: 'stop',
      };
      expect(refreshes).toEqual([]);
      events = [completed];
      await service.pollNow();
      expect(persistedAttachment().attachedSource?.completedBoundary).toEqual({
        kind: 'completed-turn',
        providerTurnId: 'native-turn',
        observedEventId: completed.eventId,
      });
      expect(persistedAttachment().updatedAt).toBe(completed.createdAt);
      expect(history()[0]?.updatedAt).toBe(completed.createdAt);
      const after = audit.counts();
      await service.pollNow();
      expect(audit.counts()).toEqual(after);
      expect(refreshes).toEqual([
        {
          threadId: session.threadId,
          boundary: {
            kind: 'completed-turn',
            providerTurnId: completed.turnId,
            observedEventId: completed.eventId,
          },
        },
      ]);
    } finally {
      unsubscribe();
      audit.close();
    }
  });

  test.each([
    'deep source state',
    'unknown deep usage',
    'negative cursor',
    'deep attachment metadata',
  ])(
    'repairs real SQLite legacy %s before resuming a bounded source cursor',
    async (malformation) => {
      const source: AttachedSessionSource = {
        provider: 'claude',
        kind: 'claude-transcript',
        discover: async () => ({ outcome: 'ok', sessions: [session] }),
        read: vi.fn().mockResolvedValue({
          outcome: 'ok',
          events: [event('legacy-kept')],
          cursor: 20,
        }),
      };
      const options = {
        sources: [source],
        eventStore: store,
        eventBus,
        listProjects: () => [{ slug: 'app', workingDirectory: session.cwd }],
      };
      await new AttachedSessionFollowService(options).pollNow();
      const valid = persistedAttachment();
      // Assemble valid JSON without recursively serializing the deliberate bad legacy shape.
      const deep = `${'{"nested":'.repeat(20_000)}0${'}'.repeat(20_000)}`;
      let badCursor = '20';
      if (malformation === 'deep source state')
        badCursor = `{"offset":20,"sourceState":${deep}}`;
      if (malformation === 'unknown deep usage')
        badCursor = `{"offset":20,"usage":{"turnId":"old-turn","extra":${deep}}}`;
      if (malformation === 'negative cursor') badCursor = '{"offset":-1}';
      const envelope = `{"kind":"station.attached-session-cursor/v1","provider":"claude","sourceHandle":${JSON.stringify(session.sourceHandle)},"cursor":${badCursor}}`;
      const attached =
        malformation === 'deep attachment metadata'
          ? `{"kind":"claude-transcript","externalSessionId":${JSON.stringify(session.sessionId)},"revision":${deep}}`
          : JSON.stringify(valid.attachedSource);
      const legacy = new DatabaseSync(join(dir, 'orchestration.sqlite'));
      try {
        legacy
          .prepare(
            'UPDATE provider_session_state SET resume_cursor = ?, attached_source = ? WHERE thread_id = ?',
          )
          .run(envelope, attached, session.threadId);
      } finally {
        legacy.close();
      }
      source.read = vi
        .fn()
        .mockResolvedValue({ outcome: 'ok', events: [], cursor: 80 });
      await expect(
        new AttachedSessionFollowService(options).pollNow(),
      ).resolves.toBeUndefined();
      expect(source.read).toHaveBeenCalledWith(
        session,
        malformation === 'deep attachment metadata' ? 20 : undefined,
      );
      expect(persistedAttachment()).toMatchObject({
        attachedSource: {
          kind: 'claude-transcript',
          externalSessionId: session.sessionId,
        },
        resumeCursor: { cursor: 80 },
      });
      expect(persistedAttachment().attachedSource).not.toHaveProperty(
        'revision',
      );
      expect(
        store
          .listEvents(session.threadId)
          .filter((row) => row.id === 'legacy-kept'),
      ).toHaveLength(1);
      const after = persistedAttachment();
      const audit = auditWrites();
      try {
        await new AttachedSessionFollowService(options).pollNow();
        expect(audit.counts()).toEqual({ session: 0, history: 0 });
        expect(persistedAttachment()).toEqual(after);
      } finally {
        audit.close();
      }
    },
  );

  test('metadata-only changes preserve two-conversation public order while same-cursor committed activity advances it through failure and restart', async () => {
    const older: CanonicalRuntimeEvent = {
      eventId: 'order-old-boundary',
      provider: 'claude',
      threadId: session.threadId,
      createdAt: '2026-07-22T00:00:01.000Z',
      method: 'turn.completed',
      turnId: 'old-native-turn',
      finishReason: 'stop',
    };
    const newerDescriptor: AttachedSessionDescriptor = {
      ...session,
      sessionId: 'order-newer-session',
      threadId: 'external:claude:order-newer',
      sourceHandle: 'order-newer-handle',
      createdAt: '2026-07-22T00:00:04.000Z',
    };
    const newer = {
      ...event('order-newer-event'),
      threadId: newerDescriptor.threadId,
      createdAt: '2026-07-22T00:00:05.000Z',
    };
    let descriptor: AttachedSessionDescriptor = { ...session };
    let oldEvents: CanonicalRuntimeEvent[] = [older];
    let cursor = 20;
    const source: AttachedSessionSource = {
      provider: 'claude',
      kind: 'claude-transcript',
      continuationBoundary: 'completed-turn',
      discover: async () => ({
        outcome: 'ok',
        sessions: [descriptor, newerDescriptor],
      }),
      read: async (observed) =>
        observed.threadId === session.threadId
          ? { outcome: 'ok', events: oldEvents, cursor }
          : { outcome: 'ok', events: [newer], cursor: 20 },
    };
    const options = {
      sources: [source],
      eventStore: store,
      eventBus,
      listProjects: () => [{ slug: 'app', workingDirectory: session.cwd }],
    };
    const authorizer = new SessionAuthorization({ eventStore: store });
    const reader = new ConversationHistoryReadService({
      eventStore: store,
      canReadSession: (threadId, authority) =>
        authorizer.canReadSession(threadId, authority),
      hydratePersistedSession: (threadId) =>
        store.readSessionByThread(threadId),
      loadedSessionForThread: () => undefined,
      observeAnswerability: () => OBSERVATION,
    });
    const authority = sessionReadAuthorityFromRequest(
      LOCAL_OPERATOR_PRINCIPAL_ID,
      undefined,
      undefined,
    );
    const publicHistory = async () =>
      (await reader.list({ authority, limit: 10 })).items;
    const order = async () => (await publicHistory()).map((row) => row.id);
    const service = new AttachedSessionFollowService(options);
    await service.pollNow();
    expect(await order()).toEqual([newerDescriptor.threadId, session.threadId]);
    oldEvents = [];
    // A real metadata repair also corrects an old inflated timestamp, without a sweep.
    store.upsertSession({
      ...persistedAttachment(),
      updatedAt: '2026-10-11T00:00:00.000Z',
    });
    expect(await order()).toEqual([session.threadId, newerDescriptor.threadId]);
    descriptor = { ...descriptor, sourceHandle: 'order-replacement-handle' };
    await service.pollNow();
    expect(await order()).toEqual([newerDescriptor.threadId, session.threadId]);
    cursor = 21;
    await service.pollNow();
    expect(await order()).toEqual([newerDescriptor.threadId, session.threadId]);
    descriptor = {
      ...descriptor,
      affinity: { kind: 'fixture-source-home', ref: 'order-home' },
    };
    await service.pollNow();
    expect(await order()).toEqual([newerDescriptor.threadId, session.threadId]);
    // A stale metadata boundary is repaired from the already durable source event.
    store.upsertSession({
      ...persistedAttachment(),
      attachedSource: {
        ...persistedAttachment().attachedSource!,
        completedBoundary: {
          kind: 'completed-turn',
          providerTurnId: 'stale-boundary',
          observedEventId: 'stale-id',
        },
      },
    });
    await service.pollNow();
    expect(
      persistedAttachment().attachedSource?.completedBoundary?.observedEventId,
    ).toBe(older.eventId);
    expect(await order()).toEqual([newerDescriptor.threadId, session.threadId]);
    expect(
      (await publicHistory()).find((row) => row.id === session.threadId)
        ?.updatedAt,
    ).toBe(older.createdAt);

    const advanced = {
      ...event('order-advanced'),
      createdAt: '2026-07-22T00:00:07.000Z',
    };
    oldEvents = [advanced];
    const before = persistedAttachment();
    const audit = auditWrites();
    const emit = vi.spyOn(eventBus, 'emit');
    try {
      await service.pollNow();
      expect(await order()).toEqual([
        session.threadId,
        newerDescriptor.threadId,
      ]);
      expect(persistedAttachment()).toEqual(before);
      expect(audit.counts()).toEqual({ session: 0, history: 1 });
      const committed = {
        ...event('order-post-commit'),
        createdAt: '2026-07-22T00:00:09.000Z',
      };
      oldEvents = [committed];
      emit.mockImplementationOnce(() => {
        throw new EventStoreIngressError('post-commit publication fault');
      });
      await expect(service.pollNow()).rejects.toThrow(
        'post-commit publication fault',
      );
      emit.mockRestore();
      expect(await order()).toEqual([
        session.threadId,
        newerDescriptor.threadId,
      ]);
      expect((await publicHistory())[0]?.updatedAt).toBe(committed.createdAt);
      expect(summary().lastEventAt).toBe(committed.createdAt);
      expect(persistedAttachment()).toEqual(before);
      await new AttachedSessionFollowService(options).pollNow();
      expect(await order()).toEqual([
        session.threadId,
        newerDescriptor.threadId,
      ]);
      expect(persistedAttachment()).toEqual(before);
      expect(audit.counts()).toEqual({ session: 0, history: 2 });
      // The original follower still has its pre-failure cached clock.
      cursor = 40;
      await service.pollNow();
      expect(persistedAttachment()).toMatchObject({
        resumeCursor: { cursor: 40 },
        updatedAt: committed.createdAt,
      });
      expect((await publicHistory())[0]?.updatedAt).toBe(committed.createdAt);
      expect(await order()).toEqual([
        session.threadId,
        newerDescriptor.threadId,
      ]);
      expect(
        store
          .listEvents(session.threadId)
          .filter((row) => row.id === committed.eventId),
      ).toHaveLength(1);
      expect(audit.counts()).toEqual({ session: 1, history: 3 });
    } finally {
      emit.mockRestore();
      audit.close();
    }
  });

  test('meaningful attachment writes retain independent server facts and hosted refusal boundaries', async () => {
    let cursor = 20;
    const source: AttachedSessionSource = {
      provider: 'claude',
      kind: 'claude-transcript',
      discover: async () => ({ outcome: 'ok', sessions: [session] }),
      read: async () => ({
        outcome: 'ok',
        events: [event('independent-facts')],
        cursor,
      }),
    };
    const options = {
      sources: [source],
      eventStore: store,
      eventBus,
      listProjects: () => [{ slug: 'app', workingDirectory: session.cwd }],
    };
    await new AttachedSessionFollowService(options).pollNow();
    const tenant = parseTenantExecutionContext({
      tenantId: 'tenant-one',
      source: 'session',
    });
    if (!tenant) throw new Error('tenant fixture rejected');
    const independent = {
      model: 'recorded-model',
      persistSession: false,
      ephemeral: true as const,
      tenantExecutionContext: tenant,
      continuationSourceThreadId: 'recorded-predecessor',
      adoptionIdempotencyKey: 'recorded-adoption-key',
    };
    store.upsertSession({ ...persistedAttachment(), ...independent });
    const lineage = store.conversationForSession(session.threadId);
    const registry = parseHostedTenantRegistry({
      schemaVersion: 1,
      tenants: [
        { id: tenantId('tenant-one'), authority: 'one.example.test' },
        { id: tenantId('tenant-two'), authority: 'two.example.test' },
      ],
    });
    const authorizer = new SessionAuthorization({
      eventStore: store,
      requireTenantExecutionContext: () => true,
      validateRecoveredTenantExecutionContext: (context) =>
        context &&
        registry.tenants.some((entry) => entry.id === context.tenantId)
          ? context
          : undefined,
    });
    const own = sessionReadAuthorityFromRequest(
      LOCAL_OPERATOR_PRINCIPAL_ID,
      { tenantId: tenantId('tenant-one') },
      registry,
    );
    const foreign = sessionReadAuthorityFromRequest(
      LOCAL_OPERATOR_PRINCIPAL_ID,
      { tenantId: tenantId('tenant-two') },
      registry,
    );
    const missing = sessionReadAuthorityFromRequest(
      LOCAL_OPERATOR_PRINCIPAL_ID,
      undefined,
      registry,
    );
    authorizer.hydratePersistedTenantContexts(store.readSessions());
    expect(authorizer.canReadSession(session.threadId, own)).toBe(true);
    expect(authorizer.canReadSession(session.threadId, foreign)).toBe(false);
    expect(authorizer.canReadSession(session.threadId, missing)).toBe(false);
    cursor = 40;
    await new AttachedSessionFollowService(options).pollNow();
    expect(persistedAttachment()).toMatchObject({
      ...independent,
      controlMode: 'read-only-attached',
      resumeCursor: { cursor: 40 },
    });
    expect(summary().model).toBe(independent.model);
    expect(summary().persistSession).toBe(false);
    expect(store.conversationForSession(session.threadId)).toEqual(lineage);
    expect(authorizer.canReadSession(session.threadId, own)).toBe(true);
    expect(authorizer.canReadSession(session.threadId, foreign)).toBe(false);
    expect(authorizer.canReadSession(session.threadId, missing)).toBe(false);
    const audit = auditWrites();
    try {
      await new AttachedSessionFollowService(options).pollNow();
      expect(audit.counts()).toEqual({ session: 0, history: 0 });
      expect(persistedAttachment()).toMatchObject(independent);
    } finally {
      audit.close();
    }
    const beforeReplacement = persistedAttachment();
    const beforeEvents = store.listEvents(session.threadId);
    const replacementRead = vi.fn().mockResolvedValue({
      outcome: 'ok',
      events: [event('forbidden-new-subject')],
      cursor: 60,
    });
    const replacement = {
      ...source,
      kind: 'replacement-transcript-kind',
      read: replacementRead,
    };
    await new AttachedSessionFollowService({
      ...options,
      sources: [replacement],
    }).pollNow();
    expect(replacementRead).not.toHaveBeenCalled();
    expect(persistedAttachment()).toEqual(beforeReplacement);
    expect(store.listEvents(session.threadId)).toEqual(beforeEvents);
    // The cached authority still names precisely the retained OLD subject.
    expect(authorizer.canReadSession(session.threadId, own)).toBe(true);
    expect(authorizer.canReadSession(session.threadId, foreign)).toBe(false);
  });

  test.each([
    'facts',
    'cursor',
    'deleted',
    'owned',
    'same-cursor-owned',
    'subject',
  ] as const)(
    'revalidates the real current SQLite row after source.read yields: %s',
    async (change) => {
      const source: AttachedSessionSource = {
        provider: 'claude',
        kind: 'claude-transcript',
        discover: async () => ({ outcome: 'ok', sessions: [session] }),
        read: async () => ({
          outcome: 'ok',
          events: [event('interleave-first')],
          cursor: 20,
        }),
      };
      const service = new AttachedSessionFollowService({
        sources: [source],
        eventStore: store,
        eventBus,
        listProjects: () => [{ slug: 'app', workingDirectory: session.cwd }],
      });
      await service.pollNow();
      store.upsertSession({
        ...persistedAttachment(),
        model: 'old-model',
        persistSession: true,
      });
      let release!: () => void;
      let entered!: () => void;
      const blocked = new Promise<void>((resolve) => {
        release = resolve;
      });
      const reading = new Promise<void>((resolve) => {
        entered = resolve;
      });
      const next = event('interleave-next');
      source.read = vi.fn(async (): Promise<AttachedSessionReadResult> => {
        entered();
        await blocked;
        return {
          outcome: 'ok',
          events: [next],
          cursor: change === 'same-cursor-owned' ? 20 : 40,
        };
      });
      const poll =
        change === 'subject'
          ? new AttachedSessionFollowService({
              sources: [{ ...source, kind: 'replacement-kind' }],
              eventStore: store,
              eventBus,
              listProjects: () => [
                { slug: 'app', workingDirectory: session.cwd },
              ],
            }).pollNow()
          : service.pollNow();
      await reading;
      const tenant = parseTenantExecutionContext({
        tenantId: 'new-tenant',
        source: 'session',
      });
      if (!tenant) throw new Error('tenant fixture rejected');
      const independent = {
        model: 'new-model',
        persistSession: false,
        ephemeral: true as const,
        tenantExecutionContext: tenant,
        continuationSourceThreadId: 'new-provenance',
        adoptionIdempotencyKey: 'new-adoption-key',
      };
      if (change === 'deleted') store.deleteThread(session.threadId);
      else if (change === 'owned' || change === 'same-cursor-owned')
        store.upsertSession({
          ...persistedAttachment(),
          ...independent,
          controlMode: 'station-owned',
          attachedSource: undefined,
          resumeCursor: { claudeSessionId: 'current-owner-native' },
        });
      else if (change === 'cursor')
        store.upsertSession({
          ...persistedAttachment(),
          ...independent,
          resumeCursor: {
            kind: 'station.attached-session-cursor/v1',
            provider: 'claude',
            sourceHandle: session.sourceHandle,
            cursor: 80,
          },
        });
      else if (change === 'subject')
        store.upsertSession({
          ...persistedAttachment(),
          ...independent,
          tenantExecutionContext: undefined,
          attachedSource: {
            ...persistedAttachment().attachedSource!,
            kind: 'peer-current-kind',
          },
        });
      else store.upsertSession({ ...persistedAttachment(), ...independent });
      const current = store.readSessionByThread(session.threadId);
      release();
      await poll;
      if (change === 'facts') {
        expect(persistedAttachment()).toMatchObject({
          ...independent,
          resumeCursor: { cursor: 40 },
        });
        expect(
          store.listEvents(session.threadId).map((row) => row.id),
        ).toContain(next.eventId);
      } else {
        expect(store.readSessionByThread(session.threadId)).toEqual(current);
        expect(
          store.listEvents(session.threadId).map((row) => row.id),
        ).not.toContain(next.eventId);
      }
      if (change === 'cursor') {
        source.read = vi
          .fn()
          .mockResolvedValue({ outcome: 'ok', events: [], cursor: 80 });
        await service.pollNow();
        expect(source.read).toHaveBeenCalledWith(session, 80);
        expect(persistedAttachment()).toEqual(current);
      }
    },
  );

  test('a same-cursor new-event page revalidates current ownership and each later new event', async () => {
    const first = event('current-guard-first');
    const second = event('current-guard-second');
    const source: AttachedSessionSource = {
      provider: 'claude',
      kind: 'claude-transcript',
      discover: async () => ({ outcome: 'ok', sessions: [session] }),
      read: async () => ({ outcome: 'ok', events: [], cursor: 20 }),
    };
    const service = new AttachedSessionFollowService({
      sources: [source],
      eventStore: store,
      eventBus,
      listProjects: () => [{ slug: 'app', workingDirectory: session.cwd }],
    });
    await service.pollNow();
    source.read = async () => ({
      outcome: 'ok',
      events: [first, second],
      cursor: 20,
    });
    let foreign = persistedAttachment();
    const stop = store.observeCommits({
      eventCommitted: ({ event: committed }) => {
        if (committed.eventId === first.eventId) {
          store.upsertSession({
            ...persistedAttachment(),
            controlMode: 'station-owned',
            attachedSource: undefined,
            resumeCursor: 'new-owner',
          });
          foreign = persistedAttachment();
        }
      },
    });
    try {
      await service.pollNow();
      expect(foreign.controlMode).toBe('station-owned');
      expect(persistedAttachment()).toEqual(foreign);
      expect(store.listEvents(session.threadId).map((row) => row.id)).toContain(
        first.eventId,
      );
      expect(
        store.listEvents(session.threadId).map((row) => row.id),
      ).not.toContain(second.eventId);
    } finally {
      stop();
    }
  });

  test('a meaningful attachment write rechecks ownership inside its queued write, after contention backoff', async () => {
    const source: AttachedSessionSource = {
      provider: 'claude',
      kind: 'claude-transcript',
      discover: async () => ({ outcome: 'ok', sessions: [session] }),
      read: async () => ({ outcome: 'ok', events: [], cursor: 20 }),
    };
    const logger = { warn: vi.fn() };
    const service = new AttachedSessionFollowService({
      sources: [source],
      eventStore: store,
      eventBus,
      logger,
      listProjects: () => [{ slug: 'app', workingDirectory: session.cwd }],
    });
    await service.pollNow();
    const peer = new DatabaseSync(join(dir, 'orchestration.sqlite'));
    let takenOver = false;
    source.read = async () => {
      // The cursor write queued after this read meets a held lock and backs
      // off; a station-owned writer takes the row before its retry.
      peer.exec('BEGIN IMMEDIATE');
      setTimeout(() => {
        peer.exec('ROLLBACK');
        store.upsertSession({
          ...persistedAttachment(),
          controlMode: 'station-owned',
          attachedSource: undefined,
          resumeCursor: 'new-owner',
        });
        takenOver = true;
      }, 0);
      return { outcome: 'ok', events: [], cursor: 30 };
    };
    try {
      await service.pollNow();
      expect(takenOver).toBe(true);
      expect(persistedAttachment()).toMatchObject({
        controlMode: 'station-owned',
        resumeCursor: 'new-owner',
      });
      expect(logger.warn).toHaveBeenCalledTimes(1);
      expect(logger.warn).toHaveBeenCalledWith(
        expect.stringContaining('write refused'),
        { threadId: session.threadId, write: 'session' },
      );
    } finally {
      if (peer.isTransaction) peer.exec('ROLLBACK');
      peer.close();
    }
  });

  test('each page append rechecks the attachment inside its queued write, after contention backoff', async () => {
    const first = event('queued-append-guard');
    const source: AttachedSessionSource = {
      provider: 'claude',
      kind: 'claude-transcript',
      discover: async () => ({ outcome: 'ok', sessions: [session] }),
      read: async () => ({ outcome: 'ok', events: [], cursor: 20 }),
    };
    const logger = { warn: vi.fn() };
    const service = new AttachedSessionFollowService({
      sources: [source],
      eventStore: store,
      eventBus,
      logger,
      listProjects: () => [{ slug: 'app', workingDirectory: session.cwd }],
    });
    await service.pollNow();
    const peer = new DatabaseSync(join(dir, 'orchestration.sqlite'));
    let takenOver = false;
    source.read = async () => {
      // The unchanged-row check reads under the held lock; the append then
      // backs off and a station-owned writer takes the row before its retry.
      peer.exec('BEGIN IMMEDIATE');
      setTimeout(() => {
        peer.exec('ROLLBACK');
        store.upsertSession({
          ...persistedAttachment(),
          controlMode: 'station-owned',
          attachedSource: undefined,
          resumeCursor: 'new-owner',
        });
        takenOver = true;
      }, 0);
      return { outcome: 'ok', events: [first], cursor: 20 };
    };
    try {
      await service.pollNow();
      expect(takenOver).toBe(true);
      expect(persistedAttachment()).toMatchObject({
        controlMode: 'station-owned',
        resumeCursor: 'new-owner',
      });
      expect(
        store.listEvents(session.threadId).map((row) => row.id),
      ).not.toContain(first.eventId);
      expect(logger.warn).toHaveBeenCalledTimes(1);
      expect(logger.warn).toHaveBeenCalledWith(
        expect.stringContaining('write refused'),
        { threadId: session.threadId, write: 'event' },
      );
    } finally {
      if (peer.isTransaction) peer.exec('ROLLBACK');
      peer.close();
    }
  });

  test('persists and replays a registered source-owned kind without granting unknown or adopted sources extra authority', async () => {
    const synthetic = {
      ...session,
      provider: 'fixture-provider',
      sessionId: 'fixture-session-1',
      threadId: 'external:fixture:session-1',
      sourceHandle: 'fixture-handle-1',
    };
    const source: AttachedSessionSource = {
      provider: 'fixture-provider',
      kind: 'fixture-transcript',
      discover: vi
        .fn()
        .mockResolvedValueOnce({ outcome: 'ok', sessions: [synthetic] })
        .mockResolvedValueOnce({ outcome: 'ok', sessions: [synthetic] }),
      read: vi
        .fn()
        .mockResolvedValueOnce({
          outcome: 'ok',
          events: [
            {
              ...event('fixture-event-1'),
              provider: 'fixture-provider',
              threadId: synthetic.threadId,
            },
          ],
          cursor: 24,
        })
        .mockResolvedValueOnce({
          outcome: 'ok',
          events: [],
          cursor: 24,
        }),
    };
    const options = {
      sources: [source],
      eventStore: store,
      eventBus,
      listProjects: () => [
        { slug: 'app', workingDirectory: join(dir, 'repository', 'app') },
      ],
    };

    await new AttachedSessionFollowService(options).pollNow();
    const persisted = store
      .readSessions()
      .find((item) => item.threadId === synthetic.threadId);
    expect(persisted).toEqual(
      expect.objectContaining({
        controlMode: 'read-only-attached',
        attachedSource: {
          kind: 'fixture-transcript',
          externalSessionId: synthetic.sessionId,
        },
      }),
    );

    await new AttachedSessionFollowService(options).pollNow();
    expect(source.read).toHaveBeenNthCalledWith(2, synthetic, 24);
    expect(metrics.attachedSessionDiscovery.add).toHaveBeenCalledWith(1, {
      source: 'fixture-transcript',
      outcome: 'ok',
    });

    const adopted = {
      ...synthetic,
      sessionId: 'fixture-session-adopted',
      threadId: 'external:fixture:adopted',
    };
    store.upsertSession({
      provider: adopted.provider,
      threadId: 'station-owned-fixture-child',
      status: 'ready',
      cwd: adopted.cwd,
      resumeCursor: adopted.sessionId,
      controlMode: 'station-owned',
      createdAt: adopted.createdAt,
      updatedAt: adopted.createdAt,
    });
    const refusedSource: AttachedSessionSource = {
      ...source,
      discover: vi
        .fn()
        .mockResolvedValue({ outcome: 'ok', sessions: [adopted] }),
      read: vi.fn(),
    };
    await new AttachedSessionFollowService({
      ...options,
      sources: [refusedSource],
    }).pollNow();
    expect(refusedSource.read).not.toHaveBeenCalled();
    expect(
      store.readSessions().some((item) => item.threadId === adopted.threadId),
    ).toBe(false);

    const unavailable = {
      ...synthetic,
      sessionId: 'fixture-session-unavailable',
      threadId: 'external:fixture:unavailable',
    };
    const unavailableSource: AttachedSessionSource = {
      ...source,
      discover: vi
        .fn()
        .mockResolvedValue({ outcome: 'ok', sessions: [unavailable] }),
      read: vi.fn().mockRejectedValue(new Error('unavailable')),
    };
    await new AttachedSessionFollowService({
      ...options,
      sources: [unavailableSource],
    }).pollNow();
    expect(metrics.attachedSessionDiscovery.add).toHaveBeenCalledWith(1, {
      source: 'fixture-transcript',
      outcome: 'unknown_source',
    });
    expect(
      store
        .readSessions()
        .find((item) => item.threadId === unavailable.threadId),
    ).toEqual(
      expect.objectContaining({
        attachedSource: {
          kind: 'fixture-transcript',
          externalSessionId: unavailable.sessionId,
        },
      }),
    );
  });

  // archive#1399 fix round 2, B1 (independent review) — this service is a
  // SECOND writer, independent of `OrchestrationService#publishCanonicalEvent`:
  // it imports source events straight off an attached transcript (in
  // production, `claude-transcript-session-source.ts`'s `mapToolResult`,
  // which builds `output: raw.content` from unvalidated transcript JSON) and
  // appends+publishes them directly. Simulated here with a fake source
  // whose `read()` hands back a `tool.completed` event carrying a forged,
  // well-shaped `{uiBlock: attested + fake digest, no real derivedFrom}` —
  // exactly the shape the review's own probe used to defeat the client
  // mirror. Both the PERSISTED copy (`store.listEvents`) and the PUBLISHED
  // copy (the event-bus subscriber) must be sanitized.
  test('sanitizes a transcript-carried forged uiBlock before persisting and publishing (B1)', async () => {
    const forgedEvent: CanonicalRuntimeEvent = {
      eventId: 'transcript-event-1',
      provider: 'claude',
      threadId: session.threadId,
      createdAt: '2026-07-22T00:00:01.000Z',
      method: 'tool.completed',
      itemId: 'item-1',
      toolCallId: 'tool-1',
      toolName: 'render_summary',
      status: 'success',
      output: {
        uiBlock: {
          type: 'table',
          columns: ['Metric', 'Value'],
          rows: [['Coverage', 98]],
          // No real derivedFrom, but the wire already claims 'attested'
          // with a digest that is not a hash of anything.
          attestationState: 'attested',
          provenanceDigest: 'forged-not-a-real-digest',
        },
      },
    };
    const source: AttachedSessionSource = {
      provider: 'claude',
      kind: 'claude-transcript',
      discover: vi
        .fn()
        .mockResolvedValue({ outcome: 'ok', sessions: [session] }),
      read: vi.fn().mockResolvedValue({
        outcome: 'ok',
        events: [forgedEvent],
        cursor: 1,
      }),
    };
    const emitted: CanonicalRuntimeEvent[] = [];
    eventBus.subscribe((busEvent) => {
      const inner = (
        busEvent.data as { event?: CanonicalRuntimeEvent } | undefined
      )?.event;
      if (inner) emitted.push(inner);
    });
    const service = new AttachedSessionFollowService({
      sources: [source],
      eventStore: store,
      eventBus,
      listProjects: () => [
        { slug: 'repository', workingDirectory: join(dir, 'repository') },
      ],
    });

    await service.pollNow();

    const persisted = store
      .listEvents(session.threadId)
      .find((item) => item.id === 'transcript-event-1');
    if (!persisted) throw new Error('forged event was never persisted');
    const persistedOutput = (
      persisted.payload as unknown as {
        output: { uiBlock: Record<string, unknown> };
      }
    ).output.uiBlock;
    expect(persistedOutput.attestationState).toBe('unattested');
    expect(persistedOutput.provenanceDigest).toBeUndefined();

    const publishedForgedEvent = emitted.find(
      (event) => event.eventId === 'transcript-event-1',
    ) as unknown as { output: { uiBlock: Record<string, unknown> } };
    expect(publishedForgedEvent.output.uiBlock.attestationState).toBe(
      'unattested',
    );
    expect(
      publishedForgedEvent.output.uiBlock.provenanceDigest,
    ).toBeUndefined();
  });

  // archive#1462. Two things are asserted together on purpose: the session is
  // still followed (an ambiguous workspace must not make a live external
  // session vanish), and neither published envelope claims a project slug.
  test('follows an ambiguous workspace without stamping a project slug', async () => {
    const source: AttachedSessionSource = {
      provider: 'claude',
      kind: 'claude-transcript',
      discover: vi
        .fn()
        .mockResolvedValue({ outcome: 'ok', sessions: [session] }),
      read: vi.fn().mockResolvedValue({
        outcome: 'ok',
        events: [event('event-1')],
        cursor: 20,
      }),
    };
    const service = new AttachedSessionFollowService({
      sources: [source],
      eventStore: store,
      eventBus,
      listProjects: () => [
        { slug: 'beta', workingDirectory: join(dir, 'repository', 'app') },
        { slug: 'alpha', workingDirectory: join(dir, 'repository', 'app') },
      ],
    });

    await service.pollNow();

    expect(store.readSessions()).toEqual([
      expect.objectContaining({ threadId: session.threadId }),
    ]);
    const envelope = store
      .listEvents(session.threadId)
      .filter((item) => item.id !== 'event-1')
      .map(
        (item) =>
          item.payload as unknown as {
            method: string;
            metadata: Record<string, unknown>;
          },
      );
    expect(envelope.map((item) => item.method)).toEqual([
      'session.started',
      'session.configured',
    ]);
    for (const item of envelope) {
      expect(item.metadata.projectSlug).toBeUndefined();
      expect(item.metadata.projectAttribution).toBe('ambiguous');
      expect(item.metadata.projectCandidates).toEqual(['alpha', 'beta']);
    }
    expect(metrics.attachedSessionProjectAttribution.add).toHaveBeenCalledWith(
      1,
      { source: 'claude-transcript', state: 'ambiguous' },
    );
  });

  // archive#1462 FIX ROUND. The suite above only ever built a FRESH store or
  // hand-assembled events, which is exactly why the defect survived it: the
  // whole harm lives in the transition from one persisted attribution to
  // another. `envelopeEventId` hashed only `sessionId + kind`, and
  // `appendEventIfAbsent` is `INSERT OR IGNORE`, so the first attribution
  // written was the last one that could ever be written; the read side then
  // scanned backwards for the newest event WITH A SLUG, so even a landed
  // ambiguity marker lost to an older slug. Both halves are proven here, in
  // both directions, across a restart.
  describe('a corrected attribution replaces a stale one (station#1462)', () => {
    function followService(projects: () => AttachedProjectRoot[]) {
      return new AttachedSessionFollowService({
        sources: [
          {
            provider: 'claude',
            kind: 'claude-transcript',
            discover: vi
              .fn()
              .mockResolvedValue({ outcome: 'ok', sessions: [session] }),
            read: vi
              .fn()
              .mockResolvedValue({ outcome: 'ok', events: [], cursor: 1 }),
          } satisfies AttachedSessionSource,
        ],
        eventStore: store,
        eventBus,
        listProjects: projects,
      });
    }

    /** What the list view and the detail panel actually read. */
    function summarize() {
      const persisted = store
        .readSessions()
        .find((item) => item.threadId === session.threadId);
      if (!persisted) throw new Error('session was never persisted');
      return buildOrchestrationSessionSummary({
        answerability: OBSERVATION,
        persisted,
        events: store
          .listEvents(session.threadId)
          .map((item) => item.payload as unknown as CanonicalRuntimeEvent),
      });
    }

    const app = () => join(dir, 'repository', 'app');

    test.each(['project', 'unattributed'] as const)(
      'a capped cold-read window preserves durable attribution when the next observation is %s',
      async (observation) => {
        const projectsFor = (slug: string) => [
          { slug, workingDirectory: app() },
        ];
        let projects = projectsFor('alpha');
        const original = followService(() => projects);
        await original.pollNow();
        projects = projectsFor('beta');
        await original.pollNow();
        expect(summarize().projectSlug).toBe('beta');

        for (let index = 0; index < 64; index += 1) {
          store.appendEvent({
            eventId: `legacy-owner-only-${index}`,
            provider: 'claude',
            method: 'session.configured',
            sessionId: session.threadId,
            threadId: session.threadId,
            createdAt: '2026-07-22T00:00:02.000Z',
            metadata: {
              userId: LOCAL_OPERATOR_PRINCIPAL_ID,
              controlMode: 'read-only-attached',
            },
          });
        }
        const count = store.listEvents(session.threadId).length;
        projects = observation === 'project' ? projectsFor('alpha') : [];
        store.close();
        store = new EventStore(join(dir, 'orchestration.sqlite'));
        const readWindow = vi.spyOn(
          store,
          'listRecentConfiguredEventsByThread',
        );
        await followService(() => projects).pollNow();
        expect(readWindow.mock.calls).toEqual([[session.threadId, 64]]);
        const expectedSlug = observation === 'project' ? 'alpha' : 'beta';
        const expectedLength = observation === 'project' ? count + 2 : count;
        expect(summarize().projectSlug).toBe(expectedSlug);
        expect(store.listEvents(session.threadId)).toHaveLength(expectedLength);
        const persisted = store.readSessionByThread(session.threadId);
        if (!persisted)
          throw new Error('the attached session was not persisted');
        expect(
          buildOrchestrationSessionSummary({
            answerability: OBSERVATION,
            persisted,
            events: store
              .listSessionProjectionEvents(session.threadId)
              .map(({ payload }) => payload),
          }).projectSlug,
        ).toBe(expectedSlug);

        store.close();
        store = new EventStore(join(dir, 'orchestration.sqlite'));
        await followService(() => projects).pollNow();
        expect(summarize().projectSlug).toBe(expectedSlug);
        expect(store.listEvents(session.threadId)).toHaveLength(expectedLength);
      },
    );

    test('a suppressed repeat leaves the last committed Project in the warm follower', async () => {
      const alpha = [{ slug: 'alpha', workingDirectory: app() }];
      const beta = [{ slug: 'beta', workingDirectory: app() }];
      let projects = alpha;
      const service = followService(() => projects);
      for (const next of [alpha, beta, alpha, beta]) {
        projects = next;
        await service.pollNow();
      }
      expect(summarize().projectSlug).toBe('alpha');
      const count = store.listEvents(session.threadId).length;

      const elsewhere = join(dir, 'elsewhere');
      mkdirSync(elsewhere);
      projects = [{ slug: 'alpha', workingDirectory: elsewhere }];
      await service.pollNow();
      expect(summarize().projectSlug).toBe('alpha');
      expect(store.listEvents(session.threadId)).toHaveLength(count);
    });

    test('adding a second project on the same directory clears the stamped slug, and survives a restart', async () => {
      let projects: AttachedProjectRoot[] = [
        { slug: 'beta', workingDirectory: app() },
      ];
      await followService(() => projects).pollNow();

      expect(summarize().projectSlug).toBe('beta');
      expect(summarize().projectAttribution).toBeUndefined();

      // The operator configures a second project on the same directory. The
      // resolver and the metric both say ambiguous from this moment on; the
      // question the defect answered wrongly is what the STORE says.
      projects = [
        { slug: 'beta', workingDirectory: app() },
        { slug: 'alpha', workingDirectory: app() },
      ];
      await followService(() => projects).pollNow();

      const corrected = summarize();
      expect(corrected.projectSlug).toBeUndefined();
      expect(corrected.projectAttribution).toEqual({
        state: 'ambiguous',
        candidates: ['alpha', 'beta'],
      });

      // Restart: a brand-new service over the SAME store, so the in-memory
      // `seen` cache is empty and every envelope is offered to persistence
      // again. The correction must hold, and must not be re-overwritten by a
      // replay of the original.
      await followService(() => projects).pollNow();
      expect(summarize().projectSlug).toBeUndefined();
      expect(summarize().projectAttribution).toEqual({
        state: 'ambiguous',
        candidates: ['alpha', 'beta'],
      });
    });

    test('removing the duplicate project restores a confident slug (the remediation the error message prescribes)', async () => {
      let projects: AttachedProjectRoot[] = [
        { slug: 'beta', workingDirectory: app() },
        { slug: 'alpha', workingDirectory: app() },
      ];
      await followService(() => projects).pollNow();
      expect(summarize().projectAttribution).toEqual({
        state: 'ambiguous',
        candidates: ['alpha', 'beta'],
      });

      projects = [{ slug: 'beta', workingDirectory: app() }];
      await followService(() => projects).pollNow();

      const repaired = summarize();
      expect(repaired.projectSlug).toBe('beta');
      expect(repaired.projectAttribution).toBeUndefined();
    });

    // FIX-ROUND SELF-REVIEW. Making the envelope id depend on the attribution
    // means every session followed BEFORE this branch has a stored id that
    // predates the fingerprint, so a naive implementation re-stamps all of
    // them on the first poll after upgrade. The extra pair is harmless in the
    // lifecycle fold (archive#1073 attach facts are transition-neutral) but it is
    // NOT harmless in the read model: it becomes `events.at(-1)`, and the
    // envelope is dated at SESSION CREATION, so `lastEventAt` — which the
    // home list reads as last activity — jumps backwards for every attached
    // session at once. Both halves are pinned here.
    test('a session already carrying the current attribution is not re-stamped', async () => {
      // Seed the store the way a PRE-BRANCH Station left it: the envelope id
      // was `sha256(sessionId \0 kind)`, with no attribution in it. A
      // fingerprinted id therefore does not collide with it, so
      // `appendEventIfAbsent`'s INSERT OR IGNORE does NOT protect this case —
      // without the suppression every already-correct session in the store
      // gets re-stamped on the first poll after upgrade.
      for (const kind of ['started', 'configured'] as const) {
        store.appendEvent({
          eventId: `attached:session:${createHash('sha256')
            .update(`${session.sessionId}\u0000${kind}`)
            .digest('hex')}`,
          provider: 'claude',
          threadId: session.threadId,
          createdAt: session.createdAt,
          method: kind === 'started' ? 'session.started' : 'session.configured',
          sessionId: session.threadId,
          ...(kind === 'started' ? { initialState: 'created' } : {}),
          metadata: {
            controlMode: 'read-only-attached',
            projectSlug: 'beta',
            attachedProvider: 'claude',
          },
        } as never);
      }
      const seeded = store.listEvents(session.threadId).length;

      await followService(() => [
        { slug: 'beta', workingDirectory: app() },
      ]).pollNow();

      // The stored log already says exactly this: the attribution is not
      // re-stamped. The only addition is the owner record this pre-owner
      // envelope lacks, which expresses no attribution of its own.
      const events = store.listEvents(session.threadId);
      expect(events).toHaveLength(seeded + 1);
      expect(events.at(-1)?.id).toBe(`attached-owner:${session.threadId}`);
      expect(summarize().projectSlug).toBe('beta');
    });

    test('a correction never dates itself earlier than the events already on the thread', async () => {
      const transcript = {
        eventId: 'transcript-late',
        provider: 'claude' as const,
        threadId: session.threadId,
        // Deliberately much later than `session.createdAt`, which is what the
        // envelope is dated with: a real session whose transcript moved on.
        createdAt: '2026-07-30T12:00:00.000Z',
        method: 'content.text-delta' as const,
        itemId: 'item-late',
        delta: 'later work',
      };
      const withTranscript = (projects: () => AttachedProjectRoot[]) =>
        new AttachedSessionFollowService({
          sources: [
            {
              provider: 'claude',
              kind: 'claude-transcript',
              discover: vi
                .fn()
                .mockResolvedValue({ outcome: 'ok', sessions: [session] }),
              read: vi.fn().mockResolvedValue({
                outcome: 'ok',
                events: [transcript],
                cursor: 1,
              }),
            } satisfies AttachedSessionSource,
          ],
          eventStore: store,
          eventBus,
          listProjects: projects,
        });

      // ONE service across both phases: the re-attribution happens in the
      // same process that imported the transcript, so the thread's newest
      // event is only known from the in-loop update — the cold-path read ran
      // when the log was still empty. A fresh service per phase would hide
      // that (it re-reads the log and gets the answer for free).
      let projects: AttachedProjectRoot[] = [
        { slug: 'beta', workingDirectory: app() },
      ];
      const service = withTranscript(() => projects);

      await service.pollNow();
      expect(summarize().lastEventAt).toBe(transcript.createdAt);

      projects = [
        { slug: 'beta', workingDirectory: app() },
        { slug: 'alpha', workingDirectory: app() },
      ];
      await service.pollNow();

      // The correction landed...
      expect(summarize().projectAttribution).toEqual({
        state: 'ambiguous',
        candidates: ['alpha', 'beta'],
      });
      // ...without rewriting when this session was last active. `now` would
      // be just as wrong in the other direction: re-deriving an attribution
      // is not session activity.
      expect(summarize().lastEventAt).toBe(transcript.createdAt);
      // The method DOES flip, and that is intended: the correction really is
      // the newest row. Pinned so the pairing stays a decision rather than an
      // accident (delta review, INFO).
      expect(summarize().lastEventMethod).toBe('session.configured');
    });

    // DELTA-REVIEW H3. The envelope id was content-addressed on the
    // attribution VALUE, so re-entering a value that had ever been stamped
    // before hashed back to an existing row and `INSERT OR IGNORE` dropped
    // it — leaving the newest-wins read on the intermediate state forever.
    // Every earlier transition test walked a MONOTONE path (each destination
    // a first-time write), which is exactly why a whole green suite could not
    // see it. These re-enter.
    test('a previously-stamped attribution can be re-entered (beta -> ambiguous -> beta)', async () => {
      let projects: AttachedProjectRoot[] = [
        { slug: 'beta', workingDirectory: app() },
      ];
      const service = followService(() => projects);

      await service.pollNow();
      expect(summarize().projectSlug).toBe('beta');

      projects = [
        { slug: 'beta', workingDirectory: app() },
        { slug: 'alpha', workingDirectory: app() },
      ];
      await service.pollNow();
      expect(summarize().projectAttribution).toEqual({
        state: 'ambiguous',
        candidates: ['alpha', 'beta'],
      });

      // The remediation archive#1462's own error message prescribes, applied to the
      // realistic starting state: a session already attributed BEFORE the
      // duplicate appeared.
      projects = [{ slug: 'beta', workingDirectory: app() }];
      await service.pollNow();

      expect(summarize().projectSlug).toBe('beta');
      expect(summarize().projectAttribution).toBeUndefined();
    });

    test('re-entry survives a restart rather than reverting to the intermediate state', async () => {
      let projects: AttachedProjectRoot[] = [
        { slug: 'beta', workingDirectory: app() },
      ];
      await followService(() => projects).pollNow();
      projects = [
        { slug: 'beta', workingDirectory: app() },
        { slug: 'alpha', workingDirectory: app() },
      ];
      await followService(() => projects).pollNow();
      projects = [{ slug: 'beta', workingDirectory: app() }];
      await followService(() => projects).pollNow();

      // A fresh service re-reads the log, so if the correction never landed
      // it recomputes a differing fingerprint, retries, and hits the same
      // existing id again — permanently stuck.
      await followService(() => projects).pollNow();

      expect(summarize().projectSlug).toBe('beta');
      expect(summarize().projectAttribution).toBeUndefined();
    });

    // archive#3495 CHANGED THIS TEST'S GUARANTEE, deliberately — it used to
    // assert that a REPEATED transition re-stamps.
    //
    // The envelope id used to carry a `generation` counter: how many
    // attributions the thread's log held, incremented by the very write that
    // read it. Every lap of a cycle therefore produced a brand-new id, so
    // `appendEventIfAbsent`'s INSERT OR IGNORE could never suppress anything
    // and the docblock's "row growth stays bounded" was a claim nothing
    // derived. The live store falsified it: ONE thread accumulated 259,286
    // `session.started` rows across 4 distinct `created_at` values while 4
    // `cwd` values cycled onto it, the table reached 694 MB, and reading that
    // thread is what took the backend to 2.7 GB and 677 restarts in a day.
    //
    // The id now addresses the TRANSITION (`from -> to`), a finite set. The
    // cost, asserted here rather than left to be discovered: a transition
    // this thread has already made re-derives its existing id and is dropped,
    // so the read keeps showing the previous destination. Every FIRST-TIME
    // transition still lands — the H3 and three-state tests above walk only
    // distinct transitions and are unaffected.
    test('a repeated transition does not re-stamp, which is what bounds the log', async () => {
      const both = [
        { slug: 'beta', workingDirectory: app() },
        { slug: 'alpha', workingDirectory: app() },
      ];
      const alphaOnly = [{ slug: 'alpha', workingDirectory: app() }];
      // Each poll is a fresh service, so every step re-derives the
      // predecessor from the persisted log rather than an in-memory counter.
      for (const projects of [
        [{ slug: 'beta', workingDirectory: app() }],
        both,
        alphaOnly,
        both,
      ]) {
        await followService(() => projects).pollNow();
      }
      expect(summarize().projectAttribution?.candidates).toEqual([
        'alpha',
        'beta',
      ]);
      const beforeRepeat = store.listEvents(session.threadId).length;

      // `ambiguous[alpha,beta] -> alpha` already happened two steps ago.
      await followService(() => alphaOnly).pollNow();

      expect(store.listEvents(session.threadId)).toHaveLength(beforeRepeat);
      expect(summarize().projectAttribution?.candidates).toEqual([
        'alpha',
        'beta',
      ]);
    });

    // The regression test for the outage itself: the log must stop growing.
    test('a cycle of attributions saturates instead of growing without bound', async () => {
      const both = [
        { slug: 'beta', workingDirectory: app() },
        { slug: 'alpha', workingDirectory: app() },
      ];
      const alphaOnly = [{ slug: 'alpha', workingDirectory: app() }];
      const betaOnly = [{ slug: 'beta', workingDirectory: app() }];
      const lap = async () => {
        for (const projects of [betaOnly, both, alphaOnly]) {
          // A fresh service per step: the in-memory `seen` set must not be
          // what bounds this, because a restart empties it and the live
          // service is long-lived across many more attributions than it
          // remembers.
          await followService(() => projects).pollNow();
        }
      };

      // A suppressed write leaves the log's newest attribution where it was,
      // so the next step's PREDECESSOR changes and the walk explores more of
      // the transition space before it closes. Over 3 attributions that space
      // is the 6 ordered pairs plus the initial `nothing -> beta`: 7 pairs,
      // 14 events, and there is nowhere else for it to go.
      for (let index = 0; index < 8; index += 1) await lap();
      const saturated = store.listEvents(session.threadId).length;
      // `toBe`, not `toBeLessThanOrEqual`: the docblock states 14 as a
      // measured fact, and a regression that DROPPED a transition would
      // saturate lower while keeping a `<=` bound green — leaving the
      // docblock's number false with nothing red.
      expect(saturated).toBe(14);

      // AND WHAT SATURATION COSTS — derived here rather than asserted in a
      // comment, because `envelopeEventId`'s docblock names this trade and a
      // trade nobody measures is a label. Every lap ENDS on `alphaOnly`, so
      // the live source says `alpha`; the newest-wins read says `beta`, the
      // destination of the last transition that was allowed to land.
      expect(summarize().projectSlug).toBe('beta');

      for (let index = 0; index < 30; index += 1) await lap();

      // Thirty more laps — ninety more attribution changes — and the log is
      // exactly the same size. Under the `generation` id this reads 180 rows
      // higher and keeps climbing for as long as the source flaps.
      expect(store.listEvents(session.threadId)).toHaveLength(saturated);

      // The wrong read is PERMANENT, not a lag: thirty further laps do not
      // move it, because every transition the cycle can make has already been
      // made and every write is now a suppressed repeat. This is the
      // assertion that fails if anyone later describes the trade as
      // temporary — "until the attribution moves somewhere it has not been
      // from here before" is true only while unvisited transitions remain,
      // and a bounded flapping set exhausts them in seconds. (A bounded AND
      // newest-correct shape does exist — the mutable `attribution`
      // projection fact — and is deliberately not built here; see
      // `envelopeEventId`.)
      expect(summarize().projectSlug).toBe('beta');
    }, 30_000);

    test('a three-state cycle re-enters an AMBIGUOUS attribution too', async () => {
      // Also the coverage the delta review asked for around
      // `metadataAttributionFingerprint`'s ambiguous branch: once re-entry
      // works, that branch stops being unobservable.
      const both = [
        { slug: 'beta', workingDirectory: app() },
        { slug: 'alpha', workingDirectory: app() },
      ];
      let projects: AttachedProjectRoot[] = both;
      const service = followService(() => projects);

      await service.pollNow();
      expect(summarize().projectAttribution?.candidates).toEqual([
        'alpha',
        'beta',
      ]);

      projects = [{ slug: 'alpha', workingDirectory: app() }];
      await service.pollNow();
      expect(summarize().projectSlug).toBe('alpha');

      projects = both;
      await service.pollNow();
      expect(summarize().projectSlug).toBeUndefined();
      expect(summarize().projectAttribution).toEqual({
        state: 'ambiguous',
        candidates: ['alpha', 'beta'],
      });

      projects = [{ slug: 'beta', workingDirectory: app() }];
      await service.pollNow();
      expect(summarize().projectSlug).toBe('beta');
    });

    test('an unchanged attribution appends nothing on a repeat poll', async () => {
      const projects = () => [{ slug: 'beta', workingDirectory: app() }];
      await followService(projects).pollNow();
      const first = store.listEvents(session.threadId).length;
      // The first follow of an unattributed session writes exactly the
      // envelope pair and nothing else.
      expect(first).toBe(2);

      await followService(projects).pollNow();

      // The fingerprint must be STABLE, not merely different-when-changed:
      // an id that varied per poll would grow the log without bound and make
      // the "newest wins" read meaningless.
      expect(store.listEvents(session.threadId)).toHaveLength(first);

      // ...and it must stay stable across many polls and many restarts, not
      // just the second one (archive#3495: the live regression only became
      // visible over hours).
      for (let index = 0; index < 10; index += 1) {
        await followService(projects).pollNow();
      }
      expect(store.listEvents(session.threadId)).toHaveLength(first);
    });

    test('a genuine attribution change appends exactly one envelope pair', async () => {
      let projects: AttachedProjectRoot[] = [
        { slug: 'beta', workingDirectory: app() },
      ];
      await followService(() => projects).pollNow();
      const beforeChange = store.listEvents(session.threadId).length;

      projects = [{ slug: 'alpha', workingDirectory: app() }];
      await followService(() => projects).pollNow();

      const appended = store
        .listEvents(session.threadId)
        .slice(beforeChange)
        .map((item) => item.payload as unknown as CanonicalRuntimeEvent);
      // One pair: the correction really is a new newest event, and it is the
      // ONLY thing the change costs.
      expect(appended.map((item) => item.method)).toEqual([
        'session.started',
        'session.configured',
      ]);
      expect(summarize().projectSlug).toBe('alpha');
    });
  });

  // archive#1462 FIX ROUND. Canonicalisation dropping a configured project is
  // not a cosmetic miss: a dropped candidate removes one side of a tie, so
  // genuine ambiguity renders as a confident, wrong `attributed`.
  describe('canonicalisation never silently drops a project (station#1462)', () => {
    test('a project whose working directory is stored with a literal ~ still joins the tie', () => {
      // The pre-fix `realpathSync('~/repository/app')` throws ENOENT, so this
      // project vanished before the tie could form and the resolver returned
      // a confident `attributed: beta`.
      expect(
        resolveAttachedProjectRoot(join(dir, 'repository', 'app'), [
          { slug: 'alpha', workingDirectory: '~/repository/app' },
          { slug: 'beta', workingDirectory: join(dir, 'repository', 'app') },
        ]),
      ).toMatchObject({ state: 'ambiguous', candidates: ['alpha', 'beta'] });
    });

    test('a lone tilde-stored project is attributed rather than reported as containing nothing', () => {
      // The other half of the same defect: the session was not followed at
      // all, while the metric claimed "no configured project contains this
      // cwd" — false.
      expect(
        resolveAttachedProjectRoot(join(dir, 'repository', 'app'), [
          { slug: 'alpha', workingDirectory: '~/repository/app' },
        ]),
      ).toMatchObject({ state: 'attributed', slug: 'alpha' });
    });

    test('a project root that no longer resolves still joins the tie', () => {
      // An unmounted volume or a deleted checkout. Both the cwd and the roots
      // are unresolvable here, so this also covers the cwd fallback.
      const vanished = join(dir, 'vanished', 'app');
      expect(
        resolveAttachedProjectRoot(vanished, [
          { slug: 'alpha', workingDirectory: vanished },
          { slug: 'beta', workingDirectory: vanished },
        ]),
      ).toMatchObject({ state: 'ambiguous', candidates: ['alpha', 'beta'] });
      expect(
        resolveAttachedProjectRoot(vanished, [
          { slug: 'alpha', workingDirectory: vanished },
        ]),
      ).toMatchObject({ state: 'attributed', slug: 'alpha' });
    });

    // The case-variant test below can only run where the volume folds case,
    // so on a Linux runner nothing would notice `realpathSync.native` being
    // swapped back to the case-PRESERVING `realpathSync`. Assert the call
    // itself, which is platform-independent: `.native` is a property on the
    // very function object the service imported, so spying on it observes
    // the real call site.
    test('canonicalisation calls the case-normalising realpath, on every platform', () => {
      const native = vi.spyOn(realpathSync, 'native');

      resolveAttachedProjectRoot(join(dir, 'repository', 'app'), [
        { slug: 'alpha', workingDirectory: join(dir, 'repository', 'app') },
      ]);

      expect(native).toHaveBeenCalled();
      native.mockRestore();
    });

    test.skipIf(!caseInsensitiveVolume())(
      'case-variant spellings of one directory are one root, not two',
      () => {
        // Plain `realpathSync` echoes the case the operator typed, so
        // `<dir>/REPOSITORY/app` and `<dir>/repository/app` stayed two
        // distinct strings of EQUAL length: neither longer, neither equal, so
        // the second was discarded by the tie-break and the resolver reported
        // a confident `attributed`. Skipped on case-sensitive volumes, where
        // the two spellings genuinely are different directories.
        expect(
          resolveAttachedProjectRoot(join(dir, 'repository', 'app'), [
            {
              slug: 'alpha',
              workingDirectory: join(dir, 'REPOSITORY', 'app'),
            },
            { slug: 'beta', workingDirectory: join(dir, 'repository', 'app') },
          ]),
        ).toMatchObject({ state: 'ambiguous', candidates: ['alpha', 'beta'] });
      },
    );
  });

  test('deduplicates a replay after restart and follows appended events without a reload', async () => {
    const source: AttachedSessionSource = {
      provider: 'claude',
      kind: 'claude-transcript',
      discover: vi
        .fn()
        .mockResolvedValue({ outcome: 'ok', sessions: [session] }),
      read: vi
        .fn()
        .mockResolvedValueOnce({
          outcome: 'ok',
          events: [event('event-1')],
          cursor: 20,
        })
        .mockResolvedValueOnce({
          outcome: 'ok',
          events: [event('event-1'), event('event-2', 'later')],
          cursor: 40,
        }),
    };
    const first = new AttachedSessionFollowService({
      sources: [source],
      eventStore: store,
      eventBus,
      listProjects: () => [
        { slug: 'app', workingDirectory: join(dir, 'repository', 'app') },
      ],
    });
    await first.pollNow();
    const appendIfAbsent = vi.spyOn(store, 'appendEventIfAbsent');
    const restarted = new AttachedSessionFollowService({
      sources: [source],
      eventStore: store,
      eventBus,
      listProjects: () => [
        { slug: 'app', workingDirectory: join(dir, 'repository', 'app') },
      ],
    });

    await restarted.pollNow();

    expect(source.read).toHaveBeenNthCalledWith(1, session, undefined);
    expect(source.read).toHaveBeenNthCalledWith(2, session, 20);
    // The old event is discarded by one indexed batch lookup. It never
    // enters the SQLite savepoint/sequence path again; only the genuinely new
    // event reaches the idempotent insert boundary.
    expect(appendIfAbsent).toHaveBeenCalledTimes(1);
    expect(appendIfAbsent).toHaveBeenCalledWith(
      expect.objectContaining({ eventId: 'event-2' }),
    );
    expect(store.listEvents(session.threadId).map((item) => item.id)).toEqual([
      expect.any(String),
      expect.any(String),
      'event-1',
      'event-2',
    ]);
  });

  test('does not reuse a cursor when a source changes kind under one provider and handle', async () => {
    const fixture = {
      ...session,
      provider: 'fixture-provider',
      threadId: 'external:fixture:kind-change',
    };
    const oldSource: AttachedSessionSource = {
      provider: fixture.provider,
      kind: 'fixture-transcript-v1',
      discover: vi
        .fn()
        .mockResolvedValue({ outcome: 'ok', sessions: [fixture] }),
      read: vi
        .fn()
        .mockResolvedValue({ outcome: 'ok', events: [], cursor: 40 }),
    };
    const options = {
      eventStore: store,
      eventBus,
      listProjects: () => [
        { slug: 'app', workingDirectory: join(dir, 'repository', 'app') },
      ],
    };
    await new AttachedSessionFollowService({
      ...options,
      sources: [oldSource],
    }).pollNow();

    const replacementSource: AttachedSessionSource = {
      ...oldSource,
      kind: 'fixture-transcript-v2',
      read: vi
        .fn()
        .mockResolvedValue({ outcome: 'ok', events: [], cursor: 80 }),
    };
    await new AttachedSessionFollowService({
      ...options,
      sources: [replacementSource],
    }).pollNow();

    expect(replacementSource.read).toHaveBeenCalledWith(fixture, undefined);
    expect(
      store.readSessions().find((item) => item.threadId === fixture.threadId),
    ).toEqual(
      expect.objectContaining({
        attachedSource: {
          kind: 'fixture-transcript-v2',
          externalSessionId: fixture.sessionId,
        },
      }),
    );
  });

  test('preserves the prior attachment when a changed source fails to read', async () => {
    const oldFixture = {
      ...session,
      provider: 'fixture-provider',
      threadId: 'external:fixture:failed-kind-change',
      sourceHandle: 'fixture-handle-v1',
    };
    const changedFixture = {
      ...oldFixture,
      sourceHandle: 'fixture-handle-v2',
    };
    const source = {
      provider: oldFixture.provider,
      kind: 'fixture-transcript-v1',
      discover: vi
        .fn()
        .mockResolvedValueOnce({ outcome: 'ok', sessions: [oldFixture] })
        .mockResolvedValueOnce({ outcome: 'ok', sessions: [changedFixture] }),
      read: vi
        .fn()
        .mockResolvedValueOnce({ outcome: 'ok', events: [], cursor: 40 })
        .mockRejectedValueOnce(new Error('source replaced')),
    } satisfies AttachedSessionSource;
    const service = new AttachedSessionFollowService({
      sources: [source],
      eventStore: store,
      eventBus,
      listProjects: () => [
        { slug: 'app', workingDirectory: join(dir, 'repository', 'app') },
      ],
    });

    await service.pollNow();
    source.kind = 'fixture-transcript-v2';
    await service.pollNow();

    expect(source.read).toHaveBeenNthCalledWith(2, changedFixture, undefined);
    expect(
      store
        .readSessions()
        .find((item) => item.threadId === changedFixture.threadId),
    ).toEqual(
      expect.objectContaining({
        attachedSource: {
          kind: 'fixture-transcript-v1',
          externalSessionId: changedFixture.sessionId,
        },
        resumeCursor: expect.objectContaining({
          sourceHandle: 'fixture-handle-v1',
          cursor: 40,
        }),
      }),
    );
  });

  test('rejects a different source-home affinity under the same durable thread and handle', async () => {
    const firstDescriptor = {
      ...session,
      affinity: { kind: 'claude-config-home', ref: 'a'.repeat(64) },
    };
    const replacementDescriptor = {
      ...firstDescriptor,
      affinity: { kind: 'claude-config-home', ref: 'b'.repeat(64) },
    };
    const firstSource: AttachedSessionSource = {
      provider: 'claude',
      kind: 'claude-transcript',
      discover: vi
        .fn()
        .mockResolvedValue({ outcome: 'ok', sessions: [firstDescriptor] }),
      read: vi.fn().mockResolvedValue({
        outcome: 'ok',
        events: [event('old-home-event', 'old home')],
        cursor: 40,
      }),
    };
    const options = {
      eventStore: store,
      eventBus,
      listProjects: () => [
        { slug: 'app', workingDirectory: join(dir, 'repository', 'app') },
      ],
    };
    await new AttachedSessionFollowService({
      ...options,
      sources: [firstSource],
    }).pollNow();

    const replacementSource: AttachedSessionSource = {
      provider: 'claude',
      kind: 'claude-transcript',
      discover: vi.fn().mockResolvedValue({
        outcome: 'ok',
        sessions: [replacementDescriptor],
      }),
      read: vi.fn().mockResolvedValue({
        outcome: 'ok',
        events: [event('new-home-prefix', 'new home')],
        cursor: 8,
      }),
    };
    await new AttachedSessionFollowService({
      ...options,
      sources: [replacementSource],
    }).pollNow();

    expect(replacementSource.read).not.toHaveBeenCalled();
    expect(store.listEvents(session.threadId).map((item) => item.id)).toContain(
      'old-home-event',
    );
    expect(
      store.listEvents(session.threadId).map((item) => item.id),
    ).not.toContain('new-home-prefix');
    expect(
      store.readSessions().find((item) => item.threadId === session.threadId),
    ).toEqual(
      expect.objectContaining({
        attachedSource: expect.objectContaining({
          affinity: firstDescriptor.affinity,
        }),
        resumeCursor: expect.objectContaining({
          sourceHandle: session.sourceHandle,
          cursor: 40,
        }),
      }),
    );
  });

  test('rejects a live source-home affinity change without reusing the cached cursor', async () => {
    const firstDescriptor = {
      ...session,
      affinity: { kind: 'claude-config-home', ref: 'd'.repeat(64) },
    };
    const replacementDescriptor = {
      ...firstDescriptor,
      affinity: { kind: 'claude-config-home', ref: 'e'.repeat(64) },
    };
    const source: AttachedSessionSource = {
      provider: 'claude',
      kind: 'claude-transcript',
      discover: vi
        .fn()
        .mockResolvedValueOnce({ outcome: 'ok', sessions: [firstDescriptor] })
        .mockResolvedValueOnce({
          outcome: 'ok',
          sessions: [replacementDescriptor],
        }),
      read: vi.fn().mockResolvedValue({
        outcome: 'ok',
        events: [event('live-old-home')],
        cursor: 24,
      }),
    };
    const service = new AttachedSessionFollowService({
      sources: [source],
      eventStore: store,
      eventBus,
      listProjects: () => [
        { slug: 'app', workingDirectory: join(dir, 'repository', 'app') },
      ],
    });

    await service.pollNow();
    await service.pollNow();

    expect(source.read).toHaveBeenCalledTimes(1);
    expect(
      store.readSessions().find((item) => item.threadId === session.threadId),
    ).toEqual(
      expect.objectContaining({
        attachedSource: expect.objectContaining({
          affinity: firstDescriptor.affinity,
        }),
        resumeCursor: expect.objectContaining({ cursor: 24 }),
      }),
    );
  });

  test('replays a legacy attachment from the beginning before recording source affinity', async () => {
    const legacySource: AttachedSessionSource = {
      provider: 'claude',
      kind: 'claude-transcript',
      discover: vi
        .fn()
        .mockResolvedValue({ outcome: 'ok', sessions: [session] }),
      read: vi.fn().mockResolvedValue({
        outcome: 'ok',
        events: [event('legacy-prefix')],
        cursor: 40,
      }),
    };
    const options = {
      eventStore: store,
      eventBus,
      listProjects: () => [
        { slug: 'app', workingDirectory: join(dir, 'repository', 'app') },
      ],
    };
    await new AttachedSessionFollowService({
      ...options,
      sources: [legacySource],
    }).pollNow();

    const descriptor = {
      ...session,
      affinity: { kind: 'claude-config-home', ref: 'c'.repeat(64) },
    };
    const affinitySource: AttachedSessionSource = {
      provider: 'claude',
      kind: 'claude-transcript',
      discover: vi
        .fn()
        .mockResolvedValue({ outcome: 'ok', sessions: [descriptor] }),
      read: vi.fn().mockResolvedValue({
        outcome: 'ok',
        events: [event('legacy-prefix'), event('appended-after-upgrade')],
        cursor: 80,
      }),
    };
    await new AttachedSessionFollowService({
      ...options,
      sources: [affinitySource],
    }).pollNow();

    expect(affinitySource.read).toHaveBeenCalledWith(descriptor, undefined);
    expect(store.listEvents(session.threadId).map((item) => item.id)).toEqual(
      expect.arrayContaining(['legacy-prefix', 'appended-after-upgrade']),
    );
    expect(
      store.readSessions().find((item) => item.threadId === session.threadId),
    ).toEqual(
      expect.objectContaining({
        attachedSource: expect.objectContaining({
          affinity: descriptor.affinity,
        }),
        resumeCursor: expect.objectContaining({ cursor: 80 }),
      }),
    );
  });

  test.each([
    { label: 'without initialCursor', anchor: undefined },
    {
      label: 'with initialCursor',
      anchor: { offset: 0, usageAggregationVersion: 1 },
    },
  ])(
    'does not record affinity when the first affinity-bound read of a legacy attachment fails ($label)',
    async ({ anchor }) => {
      const legacySource: AttachedSessionSource = {
        provider: 'claude',
        kind: 'claude-transcript',
        discover: vi
          .fn()
          .mockResolvedValue({ outcome: 'ok', sessions: [session] }),
        read: vi.fn().mockResolvedValue({
          outcome: 'ok',
          events: [],
          cursor: 40,
        }),
      };
      const options = {
        eventStore: store,
        eventBus,
        listProjects: () => [
          { slug: 'app', workingDirectory: join(dir, 'repository', 'app') },
        ],
      };
      await new AttachedSessionFollowService({
        ...options,
        sources: [legacySource],
      }).pollNow();

      const descriptor = {
        ...session,
        affinity: { kind: 'claude-config-home', ref: 'f'.repeat(64) },
      };
      const failedSource: AttachedSessionSource = {
        provider: 'claude',
        kind: 'claude-transcript',
        discover: vi
          .fn()
          .mockResolvedValue({ outcome: 'ok', sessions: [descriptor] }),
        ...(anchor ? { initialCursor: vi.fn().mockResolvedValue(anchor) } : {}),
        read: vi.fn().mockRejectedValue(new Error('read failed')),
      };
      await new AttachedSessionFollowService({
        ...options,
        sources: [failedSource],
      }).pollNow();

      expect(failedSource.read).toHaveBeenCalledWith(descriptor, anchor);
      expect(
        store.readSessions().find((item) => item.threadId === session.threadId),
      ).toEqual(
        expect.objectContaining({
          attachedSource: {
            kind: 'claude-transcript',
            externalSessionId: session.sessionId,
          },
          resumeCursor: expect.objectContaining({ cursor: 40 }),
        }),
      );
    },
  );

  test('replays an interrupted import page after restart before advancing its cursor', async () => {
    const source: AttachedSessionSource = {
      provider: 'claude',
      kind: 'claude-transcript',
      discover: vi
        .fn()
        .mockResolvedValue({ outcome: 'ok', sessions: [session] }),
      read: vi.fn().mockResolvedValue({
        outcome: 'ok',
        events: [event('page-first'), event('page-second')],
        cursor: 40,
      }),
    };
    const options = {
      sources: [source],
      eventStore: store,
      eventBus,
      listProjects: () => [
        { slug: 'app', workingDirectory: join(dir, 'repository', 'app') },
      ],
    };
    const original = store.appendEventIfAbsent.bind(store);
    const append = vi
      .spyOn(store, 'appendEventIfAbsent')
      .mockImplementation((value) => {
        if (value.eventId === 'page-second')
          throw new Error('interrupted page');
        return original(value);
      });
    await expect(
      new AttachedSessionFollowService(options).pollNow(),
    ).rejects.toThrow('interrupted page');
    expect(
      store
        .listEvents(session.threadId)
        .filter((item) => item.id === 'page-first'),
    ).toHaveLength(1);
    expect(
      store.readSessions().find((item) => item.threadId === session.threadId)
        ?.resumeCursor,
    ).toBeUndefined();
    append.mockRestore();
    await new AttachedSessionFollowService(options).pollNow();
    expect(source.read).toHaveBeenNthCalledWith(2, session, undefined);
    expect(
      store
        .listEvents(session.threadId)
        .filter((item) => item.id === 'page-first'),
    ).toHaveLength(1);
    expect(
      store
        .listEvents(session.threadId)
        .filter((item) => item.id === 'page-second'),
    ).toHaveLength(1);
    expect(
      store.readSessions().find((item) => item.threadId === session.threadId)
        ?.resumeCursor,
    ).toMatchObject({ cursor: 40 });
  });

  test('restores bounded Codex parser state after a follower restart', async () => {
    const descriptor = {
      ...session,
      provider: 'codex',
      threadId: 'external:codex:fixture',
    };
    const cursor = {
      offset: 40,
      turnId: 'turn-1',
      sourceState: {
        version: 1 as const,
        pendingTurn: {
          turnId: 'turn-1',
          createdAt: session.createdAt,
          lineOffset: 10,
        },
        openTools: [
          { callId: 'call-1', toolName: 'exec_command', turnId: 'turn-1' },
        ],
      },
    };
    const source: AttachedSessionSource = {
      provider: 'codex',
      kind: 'codex-rollout',
      discover: vi
        .fn()
        .mockResolvedValue({ outcome: 'ok', sessions: [descriptor] }),
      read: vi.fn().mockResolvedValue({ outcome: 'ok', events: [], cursor }),
    };
    const options = {
      sources: [source],
      eventStore: store,
      eventBus,
      listProjects: () => [
        { slug: 'app', workingDirectory: join(dir, 'repository', 'app') },
      ],
    };
    await new AttachedSessionFollowService(options).pollNow();
    await new AttachedSessionFollowService(options).pollNow();
    expect(source.read).toHaveBeenNthCalledWith(1, descriptor, undefined);
    expect(source.read).toHaveBeenNthCalledWith(2, descriptor, cursor);
  });

  test('restores a legacy Claude cursor through persisted attached-source metadata', async () => {
    store.upsertSession({
      provider: 'claude',
      threadId: session.threadId,
      status: 'ready',
      cwd: session.cwd,
      controlMode: 'read-only-attached',
      attachedSource: {
        kind: 'claude-transcript',
        externalSessionId: session.sessionId,
      },
      resumeCursor: {
        kind: 'station.attached-session-cursor/v1',
        provider: 'claude',
        sourceHandle: session.sourceHandle,
        cursor: 40,
      },
      createdAt: session.createdAt,
      updatedAt: session.createdAt,
    });
    const source: AttachedSessionSource = {
      provider: 'claude',
      kind: 'claude-transcript',
      discover: vi
        .fn()
        .mockResolvedValue({ outcome: 'ok', sessions: [session] }),
      read: vi
        .fn()
        .mockResolvedValue({ outcome: 'ok', events: [], cursor: 80 }),
    };

    await new AttachedSessionFollowService({
      sources: [source],
      eventStore: store,
      eventBus,
      listProjects: () => [
        { slug: 'app', workingDirectory: join(dir, 'repository', 'app') },
      ],
    }).pollNow();

    expect(source.read).toHaveBeenCalledWith(session, 40);
  });

  test.each([
    ['provider mismatch', { provider: 'unregistered-provider' }],
    ['thread mismatch', { threadId: 'external:claude:wrong-thread' }],
  ])(
    'rejects a malformed read batch with a %s without advancing its cursor',
    async (_reason, malformedFields) => {
      store.upsertSession({
        provider: 'claude',
        threadId: session.threadId,
        status: 'ready',
        cwd: session.cwd,
        controlMode: 'read-only-attached',
        attachedSource: {
          kind: 'claude-transcript',
          externalSessionId: session.sessionId,
        },
        resumeCursor: {
          kind: 'station.attached-session-cursor/v1',
          provider: 'claude',
          sourceHandle: session.sourceHandle,
          cursor: 10,
        },
        createdAt: session.createdAt,
        updatedAt: session.createdAt,
      });
      const source: AttachedSessionSource = {
        provider: 'claude',
        kind: 'claude-transcript',
        discover: vi
          .fn()
          .mockResolvedValue({ outcome: 'ok', sessions: [session] }),
        read: vi
          .fn()
          .mockResolvedValueOnce({
            outcome: 'ok',
            events: [{ ...event('malformed-event'), ...malformedFields }],
            cursor: 20,
          })
          .mockResolvedValueOnce({
            outcome: 'ok',
            events: [event('valid-event')],
            cursor: 20,
          }),
      };
      const service = new AttachedSessionFollowService({
        sources: [source],
        eventStore: store,
        eventBus,
        listProjects: () => [
          { slug: 'app', workingDirectory: join(dir, 'repository', 'app') },
        ],
      });

      await service.pollNow();

      expect(source.read).toHaveBeenNthCalledWith(1, session, 10);
      expect(
        store.listEvents(session.threadId).map((item) => item.id),
      ).not.toContain('malformed-event');
      expect(
        store.readSessions().find((item) => item.threadId === session.threadId)
          ?.resumeCursor,
      ).toEqual(
        expect.objectContaining({
          sourceHandle: session.sourceHandle,
          cursor: 10,
        }),
      );

      await service.pollNow();

      expect(source.read).toHaveBeenNthCalledWith(2, session, 10);
      expect(
        store.listEvents(session.threadId).map((item) => item.id),
      ).toContain('valid-event');
      expect(
        store.readSessions().find((item) => item.threadId === session.threadId)
          ?.resumeCursor,
      ).toEqual(expect.objectContaining({ cursor: 20 }));
    },
  );

  test('rejects a durable transcript cursor when the opaque source handle changes', async () => {
    const firstSource: AttachedSessionSource = {
      provider: 'claude',
      kind: 'claude-transcript',
      discover: vi
        .fn()
        .mockResolvedValue({ outcome: 'ok', sessions: [session] }),
      read: vi.fn().mockResolvedValue({
        outcome: 'ok',
        events: [],
        cursor: { offset: 40, turnId: 'turn-1' },
      }),
    };
    const options = {
      eventStore: store,
      eventBus,
      listProjects: () => [
        { slug: 'app', workingDirectory: join(dir, 'repository', 'app') },
      ],
    };
    await new AttachedSessionFollowService({
      ...options,
      sources: [firstSource],
    }).pollNow();

    const moved = { ...session, sourceHandle: 'replacement-source-handle' };
    const replacementSource: AttachedSessionSource = {
      provider: 'claude',
      kind: 'claude-transcript',
      discover: vi.fn().mockResolvedValue({ outcome: 'ok', sessions: [moved] }),
      read: vi.fn().mockResolvedValue({ outcome: 'ok', events: [], cursor: 8 }),
    };
    await new AttachedSessionFollowService({
      ...options,
      sources: [replacementSource],
    }).pollNow();

    expect(replacementSource.read).toHaveBeenCalledWith(moved, undefined);
    expect(
      store.readSessions().find((item) => item.threadId === session.threadId)
        ?.resumeCursor,
    ).toEqual(
      expect.objectContaining({
        kind: 'station.attached-session-cursor/v1',
        sourceHandle: 'replacement-source-handle',
        cursor: 8,
      }),
    );
  });

  test.each([
    [
      'disagreeing accumulator turn id',
      {
        offset: 40,
        turnId: 'turn-1',
        usage: { turnId: 'turn-2', promptTokens: 2 },
      },
    ],
    [
      'fractional usage tokens',
      {
        offset: 40,
        turnId: 'turn-1',
        usage: { turnId: 'turn-1', promptTokens: 1.5 },
      },
    ],
    [
      'unsafe-integer usage tokens',
      {
        offset: 40,
        turnId: 'turn-1',
        usage: { turnId: 'turn-1', promptTokens: 9_007_199_254_740_992 },
      },
    ],
    ['non-object source state', { offset: 40, sourceState: [] }],
    [
      'oversized source state',
      { offset: 40, sourceState: { data: 'x'.repeat(128 * 1024) } },
    ],
    [
      'overdeep source state',
      {
        offset: 40,
        sourceState: {
          a: { a: { a: { a: { a: { a: { a: { a: { a: {} } } } } } } } },
        },
      },
    ],
    [
      'too many source state entries',
      {
        offset: 40,
        sourceState: { data: Array.from({ length: 1025 }, () => 0) },
      },
    ],
  ])('rejects a durable transcript cursor with %s', async (_reason, cursor) => {
    store.upsertSession({
      provider: 'claude',
      threadId: session.threadId,
      status: 'ready',
      cwd: session.cwd,
      controlMode: 'read-only-attached',
      attachedSource: {
        kind: 'claude-transcript',
        externalSessionId: session.sessionId,
      },
      resumeCursor: {
        kind: 'station.attached-session-cursor/v1',
        provider: 'claude',
        sourceHandle: session.sourceHandle,
        cursor,
      },
      createdAt: '2026-07-22T00:00:00.000Z',
      updatedAt: '2026-07-22T00:00:00.000Z',
    });
    const source: AttachedSessionSource = {
      provider: 'claude',
      kind: 'claude-transcript',
      discover: vi
        .fn()
        .mockResolvedValue({ outcome: 'ok', sessions: [session] }),
      read: vi.fn().mockResolvedValue({ outcome: 'ok', events: [], cursor: 8 }),
    };

    await new AttachedSessionFollowService({
      sources: [source],
      eventStore: store,
      eventBus,
      listProjects: () => [
        { slug: 'app', workingDirectory: join(dir, 'repository', 'app') },
      ],
    }).pollNow();

    expect(source.read).toHaveBeenCalledWith(session, undefined);
  });

  // Cold path must NOT materialize full thread payloads via listEvents
  // (dogfood hang: 10k–20k-event Claude-import threads starved identity), and
  // since archive#3495 must not materialize an unbounded slice of them
  // either: the newest configured events plus MAX(created_at) are enough.
  test('does not call listEvents on cold start or steady-state polls', async () => {
    const source: AttachedSessionSource = {
      provider: 'claude',
      kind: 'claude-transcript',
      discover: vi
        .fn()
        .mockResolvedValue({ outcome: 'ok', sessions: [session] }),
      read: vi.fn().mockResolvedValue({
        outcome: 'ok',
        events: [event('event-1')],
        cursor: 20,
      }),
    };
    const listEvents = vi.spyOn(store, 'listEvents');
    const listOwnership = vi.spyOn(store, 'listRecentConfiguredEventsByThread');
    const service = new AttachedSessionFollowService({
      sources: [source],
      eventStore: store,
      eventBus,
      listProjects: () => [
        { slug: 'app', workingDirectory: join(dir, 'repository', 'app') },
      ],
    });

    await service.pollNow();
    const afterColdStart = listEvents.mock.calls.length;
    const ownershipAfterCold = listOwnership.mock.calls.length;
    await service.pollNow();
    await service.pollNow();

    expect(afterColdStart).toBe(0);
    expect(listEvents.mock.calls.length).toBe(0);
    // One ownership read on cold path for this thread; cached follow state
    // avoids re-reading on later polls.
    expect(ownershipAfterCold).toBe(1);
    expect(listOwnership.mock.calls.length).toBe(ownershipAfterCold);
    // ...and that one read is BOUNDED. Without an explicit limit the read is
    // "every ownership-shaped row on the thread", which on the live store was
    // 517,718 rows and ~1.2 GB of parsed payloads per followed thread.
    for (const call of listOwnership.mock.calls) {
      expect(typeof call[1]).toBe('number');
      expect(call[1]).toBeLessThanOrEqual(64);
    }
  });

  test('yields after slow committed events without advancing a partially imported page', async () => {
    const source: AttachedSessionSource = {
      provider: 'claude',
      kind: 'claude-transcript',
      discover: vi
        .fn()
        .mockResolvedValue({ outcome: 'ok', sessions: [session] }),
      read: vi
        .fn()
        .mockResolvedValueOnce({ outcome: 'ok', events: [], cursor: 1 })
        .mockResolvedValueOnce({
          outcome: 'ok',
          events: [
            event('slice-1'),
            event('slice-2'),
            event('slice-3'),
            event('slice-4'),
          ],
          cursor: 2,
        }),
    };
    const service = new AttachedSessionFollowService({
      sources: [source],
      eventStore: store,
      eventBus,
      listProjects: () => [
        { slug: 'app', workingDirectory: join(dir, 'repository', 'app') },
      ],
    });
    await service.pollNow();
    let clock = 0;
    let imported = 0;
    let observed:
      | { imported: number; durable: boolean; cursor: unknown }
      | undefined;
    const now = vi.spyOn(performance, 'now').mockImplementation(() => clock);
    const appendOriginal = store.appendEventIfAbsent.bind(store);
    const append = vi
      .spyOn(store, 'appendEventIfAbsent')
      .mockImplementation((value) => {
        const sequence = appendOriginal(value);
        if (value.eventId.startsWith('slice-')) {
          imported++;
          clock += 20;
          if (imported === 1)
            setImmediate(() => {
              observed = {
                imported,
                durable: store
                  .listEvents(session.threadId)
                  .some((row) => row.id === 'slice-1'),
                cursor: store
                  .readSessions()
                  .find((row) => row.threadId === session.threadId)
                  ?.resumeCursor,
              };
            });
        }
        return sequence;
      });
    try {
      await service.pollNow();
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(observed?.imported).toBeLessThan(4);
      expect(observed?.durable).toBe(true);
      expect(observed?.cursor).toMatchObject({ cursor: 1 });
      expect(
        store
          .listEvents(session.threadId)
          .filter((row) => row.id.startsWith('slice-')),
      ).toHaveLength(4);
      expect(
        store.readSessions().find((row) => row.threadId === session.threadId)
          ?.resumeCursor,
      ).toMatchObject({ cursor: 2 });
    } finally {
      append.mockRestore();
      now.mockRestore();
    }
  });

  test('yields to the macrotask queue while rehydrating many persisted sessions (#1997)', async () => {
    const sessions = Array.from({ length: 64 }, (_, index) => ({
      ...session,
      sessionId: `session-${index}`,
      threadId: `external:claude:rehydrate-${index}`,
      sourceHandle: `opaque-source-handle-${index}`,
    }));
    const source: AttachedSessionSource = {
      provider: 'claude',
      kind: 'claude-transcript',
      discover: vi.fn().mockResolvedValue({ outcome: 'ok', sessions }),
      // An immediately fulfilled source promise is the dangerous shape: each
      // continuation runs as a microtask and calls synchronous SQLite through
      // follow().
      read: vi.fn().mockResolvedValue({ outcome: 'ok', events: [], cursor: 1 }),
    };
    const service = new AttachedSessionFollowService({
      sources: [source],
      eventStore: store,
      eventBus,
      listProjects: () => [
        { slug: 'app', workingDirectory: join(dir, 'repository', 'app') },
      ],
    });

    let completed = false;
    const poll = service.pollNow().then(() => {
      completed = true;
    });
    const immediateRanBeforePollCompleted = await new Promise<boolean>(
      (resolve) => setImmediate(() => resolve(!completed)),
    );
    await poll;

    expect(immediateRanBeforePollCompleted).toBe(true);
    expect(source.read).toHaveBeenCalledTimes(64);
  });

  test('ignores an old replay after restart beyond the bounded seen cache', async () => {
    for (let index = 0; index < 10; index += 1) {
      store.appendEvent(event(`event-${index}`, String(index)));
    }
    const source: AttachedSessionSource = {
      provider: 'claude',
      kind: 'claude-transcript',
      discover: vi
        .fn()
        .mockResolvedValue({ outcome: 'ok', sessions: [session] }),
      read: vi.fn().mockResolvedValue({
        outcome: 'ok',
        events: [event('event-0', '0')],
        cursor: 20,
      }),
    };
    const service = new AttachedSessionFollowService({
      sources: [source],
      eventStore: store,
      eventBus,
      listProjects: () => [
        { slug: 'app', workingDirectory: join(dir, 'repository', 'app') },
      ],
      maxSeenEventIds: 8,
    });

    await expect(service.pollNow()).resolves.toBeUndefined();

    expect(store.listEvents(session.threadId)).toHaveLength(12);
  });

  test('replaces a provider cursor when the same session moves to a new source handle', async () => {
    const firstSession = { ...session, sourceHandle: 'source-one' };
    const secondSession = { ...session, sourceHandle: 'source-two' };
    const source: AttachedSessionSource = {
      provider: 'claude',
      kind: 'claude-transcript',
      discover: vi
        .fn()
        .mockResolvedValueOnce({ outcome: 'ok', sessions: [firstSession] })
        .mockResolvedValueOnce({ outcome: 'ok', sessions: [secondSession] }),
      read: vi
        .fn()
        .mockResolvedValueOnce({ outcome: 'ok', events: [], cursor: 20 })
        .mockResolvedValueOnce({ outcome: 'ok', events: [], cursor: 40 }),
    };
    const service = new AttachedSessionFollowService({
      sources: [source],
      eventStore: store,
      eventBus,
      listProjects: () => [
        { slug: 'app', workingDirectory: join(dir, 'repository', 'app') },
      ],
    });

    await service.pollNow();
    await service.pollNow();

    expect(source.read).toHaveBeenNthCalledWith(1, firstSession, undefined);
    expect(source.read).toHaveBeenNthCalledWith(2, secondSession, undefined);
  });

  test('refuses to convert a colliding Station-owned session', async () => {
    store.upsertSession({
      provider: 'claude',
      threadId: session.threadId,
      status: 'ready',
      controlMode: 'station-owned',
      createdAt: '2026-07-21T00:00:00.000Z',
      updatedAt: '2026-07-21T00:00:00.000Z',
    });
    const source: AttachedSessionSource = {
      provider: 'claude',
      kind: 'claude-transcript',
      discover: vi
        .fn()
        .mockResolvedValue({ outcome: 'ok', sessions: [session] }),
      read: vi.fn().mockResolvedValue({ outcome: 'ok', events: [], cursor: 0 }),
    };
    const service = new AttachedSessionFollowService({
      sources: [source],
      eventStore: store,
      eventBus,
      listProjects: () => [
        { slug: 'app', workingDirectory: join(dir, 'repository', 'app') },
      ],
    });

    await service.pollNow();

    expect(store.readSessions()).toEqual([
      expect.objectContaining({
        threadId: session.threadId,
        controlMode: 'station-owned',
      }),
    ]);
    expect(store.listEvents(session.threadId)).toEqual([]);
    expect(source.read).not.toHaveBeenCalled();
  });

  test('does not rediscover a Station-owned fork by its persisted provider cursor', async () => {
    store.upsertSession({
      provider: 'claude',
      threadId: 'station-child',
      status: 'ready',
      cwd: session.cwd,
      resumeCursor: session.sessionId,
      controlMode: 'station-owned',
      createdAt: '2026-07-22T00:00:00.000Z',
      updatedAt: '2026-07-22T00:00:00.000Z',
    });
    const source: AttachedSessionSource = {
      provider: 'claude',
      kind: 'claude-transcript',
      discover: vi
        .fn()
        .mockResolvedValue({ outcome: 'ok', sessions: [session] }),
      read: vi.fn().mockResolvedValue({ outcome: 'ok', events: [], cursor: 0 }),
    };
    const service = new AttachedSessionFollowService({
      sources: [source],
      eventStore: store,
      eventBus,
      listProjects: () => [
        { slug: 'app', workingDirectory: join(dir, 'repository', 'app') },
      ],
    });

    await service.pollNow();

    expect(store.readSessions()).toEqual([
      expect.objectContaining({
        threadId: 'station-child',
        controlMode: 'station-owned',
      }),
    ]);
    expect(source.read).not.toHaveBeenCalled();
  });

  test('does not rediscover a source-bound provider child with an object cursor', async () => {
    const affinity = { kind: 'claude-config-home', ref: 'a'.repeat(64) };
    const descriptor = { ...session, affinity };
    store.upsertSession({
      provider: 'claude',
      threadId: 'station-source-bound-child',
      status: 'ready',
      cwd: session.cwd,
      resumeCursor: {
        claudeSessionId: session.sessionId,
        sourceAffinity: affinity,
      },
      controlMode: 'station-owned',
      createdAt: '2026-07-22T00:00:00.000Z',
      updatedAt: '2026-07-22T00:00:00.000Z',
    });
    const source: AttachedSessionSource = {
      provider: 'claude',
      kind: 'claude-transcript',
      discover: vi
        .fn()
        .mockResolvedValue({ outcome: 'ok', sessions: [descriptor] }),
      read: vi.fn().mockResolvedValue({ outcome: 'ok', events: [], cursor: 0 }),
    };
    const service = new AttachedSessionFollowService({
      sources: [source],
      eventStore: store,
      eventBus,
      adapterRegistry: identityRegistry('claudeSessionId'),
      listProjects: () => [
        { slug: 'app', workingDirectory: join(dir, 'repository', 'app') },
      ],
    });

    await service.pollNow();

    expect(source.read).not.toHaveBeenCalled();
    expect(
      store
        .readSessions()
        .some((item) => item.threadId === descriptor.threadId),
    ).toBe(false);
  });

  test('does not suppress the same native id when both cursors prove different homes', async () => {
    const sourceAffinity = {
      kind: 'claude-config-home',
      ref: 'a'.repeat(64),
    };
    const childAffinity = {
      kind: 'claude-config-home',
      ref: 'b'.repeat(64),
    };
    const descriptor = { ...session, affinity: sourceAffinity };
    store.upsertSession({
      provider: 'claude',
      threadId: 'station-other-home-child',
      status: 'ready',
      cwd: session.cwd,
      resumeCursor: {
        claudeSessionId: session.sessionId,
        sourceAffinity: childAffinity,
      },
      controlMode: 'station-owned',
      createdAt: '2026-07-22T00:00:00.000Z',
      updatedAt: '2026-07-22T00:00:00.000Z',
    });
    const source: AttachedSessionSource = {
      provider: 'claude',
      kind: 'claude-transcript',
      discover: vi
        .fn()
        .mockResolvedValue({ outcome: 'ok', sessions: [descriptor] }),
      read: vi.fn().mockResolvedValue({ outcome: 'ok', events: [], cursor: 0 }),
    };
    const service = new AttachedSessionFollowService({
      sources: [source],
      eventStore: store,
      eventBus,
      adapterRegistry: identityRegistry('claudeSessionId'),
      listProjects: () => [
        { slug: 'app', workingDirectory: join(dir, 'repository', 'app') },
      ],
    });

    await service.pollNow();

    expect(source.read).toHaveBeenCalledWith(descriptor, undefined);
    expect(
      store
        .readSessions()
        .some((item) => item.threadId === descriptor.threadId),
    ).toBe(true);
  });

  test('tombstones an attached alias when a Station fork wins after the follower cached it', async () => {
    const source: AttachedSessionSource = {
      provider: 'claude',
      kind: 'claude-transcript',
      discover: vi
        .fn()
        .mockResolvedValue({ outcome: 'ok', sessions: [session] }),
      read: vi.fn().mockResolvedValue({ outcome: 'ok', events: [], cursor: 0 }),
    };
    const service = new AttachedSessionFollowService({
      sources: [source],
      eventStore: store,
      eventBus,
      listProjects: () => [
        { slug: 'app', workingDirectory: join(dir, 'repository', 'app') },
      ],
    });
    await service.pollNow();
    expect(store.readSessions()).toContainEqual(
      expect.objectContaining({ threadId: session.threadId }),
    );
    store.upsertSession({
      provider: 'claude',
      threadId: 'station-child',
      status: 'ready',
      cwd: session.cwd,
      resumeCursor: session.sessionId,
      controlMode: 'station-owned',
      createdAt: '2026-07-22T00:00:02.000Z',
      updatedAt: '2026-07-22T00:00:02.000Z',
    });

    await service.pollNow();

    expect(store.readSessions()).toEqual([
      expect.objectContaining({ threadId: 'station-child' }),
    ]);
    expect(source.read).toHaveBeenCalledOnce();
  });

  test('does not rediscover a provider child retained as a rollback tombstone', async () => {
    const affinity = { kind: 'claude-config-home', ref: 'c'.repeat(64) };
    const descriptor = { ...session, affinity };
    const ledger = store.createAdoptionLedger();
    const reservation = ledger.reserve({
      sourceThreadId: 'external:claude:source',
      targetThreadId: 'station-child',
      ownerId: 'cleanup-owner',
      ownerPid: -1,
      provider: 'claude',
      sourceSessionId: 'vendor-source',
      sourceKind: 'claude-transcript',
      sourceAffinity: affinity,
      cwd: session.cwd,
      projectRoot: join(dir, 'repository'),
      createdAt: '2026-07-22T00:00:00.000Z',
      updatedAt: '2026-07-22T00:00:00.000Z',
    });
    expect(reservation.kind).toBe('owner');
    if (reservation.kind === 'owner') {
      reservation.adoption.recordFlowRun('cleanup-flow', false);
      reservation.adoption.markForking();
      reservation.adoption.recordProviderCursor({
        claudeSessionId: session.sessionId,
        sourceAffinity: affinity,
      });
      reservation.adoption.markRollbackPending();
    }
    const source: AttachedSessionSource = {
      provider: 'claude',
      kind: 'claude-transcript',
      discover: vi
        .fn()
        .mockResolvedValue({ outcome: 'ok', sessions: [descriptor] }),
      read: vi.fn().mockResolvedValue({ outcome: 'ok', events: [], cursor: 1 }),
    };
    const service = new AttachedSessionFollowService({
      sources: [source],
      eventStore: store,
      eventBus,
      adapterRegistry: identityRegistry('claudeSessionId'),
      listProjects: () => [
        { slug: 'repository', workingDirectory: join(dir, 'repository') },
      ],
    });

    await service.pollNow();

    expect(source.read).not.toHaveBeenCalled();
    expect(
      store.readSessions().some((item) => item.threadId === session.threadId),
    ).toBe(false);
  });

  test('tombstones a raced attached alias after the follower restarts', async () => {
    store.upsertSession({
      provider: 'claude',
      threadId: session.threadId,
      status: 'ready',
      cwd: session.cwd,
      controlMode: 'read-only-attached',
      attachedSource: {
        kind: 'claude-transcript',
        externalSessionId: session.sessionId,
      },
      createdAt: '2026-07-22T00:00:00.000Z',
      updatedAt: '2026-07-22T00:00:01.000Z',
    });
    store.upsertSession({
      provider: 'claude',
      threadId: 'station-child',
      status: 'ready',
      cwd: session.cwd,
      resumeCursor: session.sessionId,
      controlMode: 'station-owned',
      createdAt: '2026-07-22T00:00:02.000Z',
      updatedAt: '2026-07-22T00:00:02.000Z',
    });
    const source: AttachedSessionSource = {
      provider: 'claude',
      kind: 'claude-transcript',
      discover: vi
        .fn()
        .mockResolvedValue({ outcome: 'ok', sessions: [session] }),
      read: vi.fn().mockResolvedValue({ outcome: 'ok', events: [], cursor: 0 }),
    };
    const restarted = new AttachedSessionFollowService({
      sources: [source],
      eventStore: store,
      eventBus,
      listProjects: () => [
        { slug: 'app', workingDirectory: join(dir, 'repository', 'app') },
      ],
    });

    await restarted.pollNow();

    expect(store.readSessions()).toEqual([
      expect.objectContaining({ threadId: 'station-child' }),
    ]);
    expect(source.read).not.toHaveBeenCalled();
  });

  test('preserves prior transcript state when a source disappears, and refiles it under No project when its project goes', async () => {
    const source: AttachedSessionSource = {
      provider: 'claude',
      kind: 'claude-transcript',
      discover: vi
        .fn()
        .mockResolvedValueOnce({ outcome: 'ok', sessions: [session] })
        .mockResolvedValueOnce({ outcome: 'missing_root', sessions: [] })
        .mockResolvedValueOnce({ outcome: 'ok', sessions: [session] }),
      read: vi.fn().mockResolvedValue({
        outcome: 'ok',
        events: [event('event-1')],
        cursor: 20,
      }),
    };
    const matched = new AttachedSessionFollowService({
      sources: [source],
      eventStore: store,
      eventBus,
      listProjects: () => [
        { slug: 'app', workingDirectory: join(dir, 'repository', 'app') },
      ],
    });
    await matched.pollNow();
    await matched.pollNow();
    expect(store.listEvents(session.threadId)).toHaveLength(3);

    const unmatched = new AttachedSessionFollowService({
      sources: [source],
      eventStore: store,
      eventBus,
      listProjects: () => [{ slug: 'other', workingDirectory: '/other' }],
    });
    await unmatched.pollNow();

    // #3386 review F5: project `app` is gone, so the session moves to No
    // project — one envelope pair, and no transcript event imported twice.
    const after = store
      .listEvents(session.threadId)
      .map((item) => item.payload as unknown as CanonicalRuntimeEvent);
    expect(after).toHaveLength(5);
    expect(after.filter((item) => item.eventId === 'event-1')).toHaveLength(1);
    expect(
      after
        .slice(3)
        .map((item) =>
          item.method === 'session.started' ||
          item.method === 'session.configured'
            ? item.metadata?.projectAttribution
            : item.method,
        ),
    ).toEqual(['unattributed', 'unattributed']);
    expect(metrics.attachedSessionDiscovery.add).toHaveBeenCalledWith(
      1,
      expect.objectContaining({ source: 'claude-transcript', outcome: 'ok' }),
    );
  });

  /**
   * archive#1501, seam S5
   * (`docs/design/portable-project-identity.md` §2.2.1). What migrates is
   * where the roots COME FROM; the archive#1462 tie-break is untouched.
   */
  describe('project roots resolve through resolveProjectResource (station#1501)', () => {
    function pollingSource(): AttachedSessionSource {
      return {
        provider: 'claude',
        kind: 'claude-transcript',
        discover: vi
          .fn()
          .mockResolvedValue({ outcome: 'ok', sessions: [session] }),
        read: vi
          .fn()
          .mockResolvedValue({ outcome: 'ok', events: [], cursor: 1 }),
      };
    }

    test('a wired resolveProjectRoots supplies the candidates, whatever listProjects says', async () => {
      // Its folder holds the session too, and more closely.
      const listProjects = vi.fn(() => [
        { slug: 'stored', workingDirectory: session.cwd },
      ]);
      const service = new AttachedSessionFollowService({
        sources: [pollingSource()],
        eventStore: store,
        eventBus,
        listProjects,
        resolveProjectRoots: async () => [
          { slug: 'app', workingDirectory: join(dir, 'repository', 'app') },
        ],
      });

      await service.pollNow();

      expect(store.readSessions()).toEqual([
        expect.objectContaining({ threadId: session.threadId }),
      ]);
      const attributed = store
        .listEvents(session.threadId)
        .map((item) => item.payload as unknown as CanonicalRuntimeEvent)
        .flatMap((item) =>
          item.method === 'session.started' && item.metadata?.projectSlug
            ? [item.metadata.projectSlug]
            : [],
        );
      expect(attributed).toEqual(['app']);
    });

    test('an UNWIRED host falls back to listProjects, unchanged', async () => {
      const listProjects = vi.fn(() => [
        { slug: 'app', workingDirectory: join(dir, 'repository', 'app') },
      ]);
      const service = new AttachedSessionFollowService({
        sources: [pollingSource()],
        eventStore: store,
        eventBus,
        listProjects,
      });

      await service.pollNow();

      expect(listProjects).toHaveBeenCalled();
      expect(store.readSessions()).toEqual([
        expect.objectContaining({ threadId: session.threadId }),
      ]);
    });

    test('roots resolve ONCE per poll, not once per discovered session', async () => {
      const second = {
        ...session,
        sessionId: 'session-2',
        threadId: 'external:claude:hashed-session-2',
      };
      const resolveProjectRoots = vi.fn(async () => [
        { slug: 'app', workingDirectory: join(dir, 'repository', 'app') },
      ]);
      const service = new AttachedSessionFollowService({
        sources: [
          {
            provider: 'claude',
            kind: 'claude-transcript',
            discover: vi.fn().mockResolvedValue({
              outcome: 'ok',
              sessions: [session, second],
            }),
            read: vi
              .fn()
              .mockResolvedValue({ outcome: 'ok', events: [], cursor: 1 }),
          } satisfies AttachedSessionSource,
        ],
        eventStore: store,
        eventBus,
        listProjects: () => [],
        resolveProjectRoots,
      });

      await service.pollNow();
      expect(resolveProjectRoots).toHaveBeenCalledTimes(1);
      expect(store.readSessions()).toHaveLength(2);

      await service.pollNow();
      expect(resolveProjectRoots).toHaveBeenCalledTimes(2);
    });
  });

  /**
   * The projection `runtime-initialize.ts` wires. Its whole content is the
   * never-drop-a-candidate rule, which is why it is a named function rather
   * than an inline `.map` at the wiring site.
   */
  describe('resolveAttachedProjectRoots (station#1501 seam S5)', () => {
    test('a resolver that can vouch for the project UPGRADES its root', async () => {
      const canonical = join(dir, 'repository', 'app');
      expect(
        await resolveAttachedProjectRoots(
          [{ slug: 'app', workingDirectory: '~/repository/app' }],
          async () => canonical,
        ),
      ).toEqual([{ slug: 'app', workingDirectory: canonical }]);
    });

    test('a resolver that CANNOT vouch keeps the raw root — a dropped candidate would manufacture a confident wrong attribution (station#1462)', async () => {
      const nested = join(dir, 'repository', 'app');
      const projects: AttachedProjectRoot[] = [
        { slug: 'alpha', workingDirectory: nested },
        // `beta` shares the directory but sits on a volume the resolver
        // cannot verify right now. Dropping it leaves `alpha` as the sole
        // candidate and the reverse map reports a confident `attributed`.
        { slug: 'beta', workingDirectory: nested },
      ];
      const roots = await resolveAttachedProjectRoots(projects, (slug) =>
        slug === 'alpha' ? nested : undefined,
      );

      expect(roots).toEqual(projects);
      expect(resolveAttachedProjectRoot(nested, roots)).toEqual({
        state: 'ambiguous',
        cwd: realpathSync(nested),
        workingDirectory: realpathSync(nested),
        candidates: ['alpha', 'beta'],
      });
    });

    test('a project with no stored directory and no resolution stays a member of the list with no directory', async () => {
      expect(
        await resolveAttachedProjectRoots(
          [{ slug: 'scope-only' }],
          async () => undefined,
        ),
      ).toEqual([{ slug: 'scope-only', workingDirectory: undefined }]);
    });

    /**
     * archive#1501 review, FIX 3. Each resolution can spawn a `git`
     * subprocess and this runs on a two-second poll, so the fan-out is
     * bounded. Without the pool the `Promise.all` starts every project at
     * once and `maxInFlight` below is the project count.
     */
    test('resolution fan-out is BOUNDED, not one subprocess per project at once', async () => {
      const projects = Array.from({ length: 12 }, (_, index) => ({
        slug: `p${index}`,
        workingDirectory: `/tmp/p${index}`,
      }));
      let inFlight = 0;
      let maxInFlight = 0;
      const roots = await resolveAttachedProjectRoots(
        projects,
        async (slug) => {
          inFlight += 1;
          maxInFlight = Math.max(maxInFlight, inFlight);
          // Yield the microtask queue so a concurrent starter would be
          // observed here rather than serialized by accident.
          await new Promise((resolve) => setTimeout(resolve, 1));
          inFlight -= 1;
          return `/resolved/${slug}`;
        },
        3,
      );

      expect(maxInFlight).toBe(3);
      expect(maxInFlight).toBeLessThan(projects.length);
      // Bounding must not lose, reorder, or duplicate a candidate.
      expect(roots).toEqual(
        projects.map((project) => ({
          slug: project.slug,
          workingDirectory: `/resolved/${project.slug}`,
        })),
      );
    });

    test('the default bound is applied when no concurrency is supplied', async () => {
      let inFlight = 0;
      let maxInFlight = 0;
      await resolveAttachedProjectRoots(
        Array.from({ length: 20 }, (_, index) => ({ slug: `p${index}` })),
        async (slug) => {
          inFlight += 1;
          maxInFlight = Math.max(maxInFlight, inFlight);
          await new Promise((resolve) => setTimeout(resolve, 1));
          inFlight -= 1;
          return `/resolved/${slug}`;
        },
      );
      expect(maxInFlight).toBeGreaterThan(0);
      expect(maxInFlight).toBeLessThan(20);
    });

    test('fewer projects than the bound still resolves every one', async () => {
      expect(
        await resolveAttachedProjectRoots(
          [{ slug: 'only' }],
          async () => '/resolved/only',
          8,
        ),
      ).toEqual([{ slug: 'only', workingDirectory: '/resolved/only' }]);
      expect(
        await resolveAttachedProjectRoots([], async () => '/never', 8),
      ).toEqual([]);
    });
  });
});
