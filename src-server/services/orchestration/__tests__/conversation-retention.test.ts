import { spawn } from 'node:child_process';
import {
  existsSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { sessionReadAuthorityFromRequest } from '@kontourai/station-contracts/tenancy';
import { projectRuntimeEventsToMessages } from '@kontourai/station-shared/runtime-event-projection';
import { describe, expect, test, vi } from 'vitest';
import {
  continuityRegistry,
  TerminalHandoffAdapter,
} from '../../../__test-utils__/scripted-continuity-adapter.js';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { createLogger } from '../../../utils/logger.js';
import { BoardStore } from '../../board/board-store.js';
import { FeaturePreviewRegistry } from '../../feature-previews/feature-preview-registry.js';
import { LOCAL_OPERATOR_PRINCIPAL_ID } from '../../identity/principal-resolver.js';
import { createStorageReport } from '../../infra/storage-report.js';
import { attachmentBlobRefFor } from '../attachment-blob-store.js';
import { startConversationRetention } from '../conversation-retention-job.js';
import { EventBus } from '../event-bus.js';
import { EventStore } from '../event-store.js';
import { OrchestrationService } from '../orchestration-service.js';

const owner = LOCAL_OPERATOR_PRINCIPAL_ID;
const timestamp = '2025-01-01T00:00:00.000Z';
const future = () => Date.now() + 40 * 86_400_000;

function eventBase(threadId: string, suffix: string) {
  return {
    threadId,
    provider: 'acp',
    eventId: `${threadId}:${suffix}`,
    createdAt: timestamp,
  };
}

function seed(
  store: EventStore,
  id: string,
  options: { open?: boolean; pinned?: boolean; large?: boolean } = {},
) {
  store.upsertSession({
    threadId: id,
    provider: 'acp',
    status: 'ready',
    createdAt: timestamp,
    updatedAt: timestamp,
  });
  const title = `Investigate retention fixture ${id}`;
  const output = options.large
    ? `Result for ${id} ${id.repeat(12_000)}`
    : `Result for ${id}`;
  const turnId = `${id}:turn`;
  const invocationId = `${id}:invocation`;
  store.appendEvent({
    ...eventBase(id, 'started'),
    method: 'session.started',
    sessionId: id,
    metadata: {
      userId: owner,
      assignedAgentSlug: 'assistant',
      environmentId: 'local',
      ...(options.pinned ? { pinned: true } : {}),
    },
  });
  store.appendEvent({
    ...eventBase(id, 'turn'),
    method: 'turn.started',
    turnId,
    invocationId,
    prompt: title,
  });
  if (!options.open)
    store.appendEvent({
      ...eventBase(id, 'completed'),
      method: 'turn.completed',
      turnId,
      invocationId,
      outputText: output,
    });
  return { title, output };
}

function hotCount(db: DatabaseSync, id: string) {
  return db
    .prepare(
      'SELECT count(*) AS count FROM orchestration_events WHERE thread_id = ?',
    )
    .get(id)?.count;
}

function run(store: EventStore, now = future()) {
  return store.runConversationRetention({
    days: 30,
    now,
    runtimeBlocked: () => false,
  });
}

function node(args: string[]) {
  return new Promise<{
    code: number | null;
    signal: NodeJS.Signals | null;
    output: string;
  }>((resolve, reject) => {
    const child = spawn(process.execPath, ['--import', 'tsx', ...args], {
      stdio: ['ignore', 'ignore', 'pipe'],
      timeout: 20_000,
      killSignal: 'SIGKILL',
      windowsHide: true,
    });
    let output = '';
    child.stderr.setEncoding('utf8').on('data', (chunk) => {
      output += chunk;
    });
    child.once('error', reject);
    child.once('close', (code, signal) => {
      if (child.killed)
        reject(new Error(`Retention child timed out: ${output}`));
      else resolve({ code, signal, output });
    });
  });
}

describe('conversation database retention', () => {
  const tempDir = trackTempDirs();

  function fixture() {
    const path = join(
      tempDir('station-conversation-retention-'),
      'orchestration.sqlite',
    );
    return { path, store: new EventStore(path), db: new DatabaseSync(path) };
  }

  test('moves settled conversations, reclaims hot pages, and replays original transcripts', async () => {
    const { path, store, db } = fixture();
    try {
      const ids = Array.from({ length: 18 }, (_, index) => `settled-${index}`);
      const seeded = ids.map((id) => seed(store, id, { large: true }));
      const transcriptOf = (id: string) =>
        projectRuntimeEventsToMessages(
          store
            .resolveEventContent(store.listEvents(id))
            .map(({ payload }) => payload),
        );
      const transcripts = ids.map(transcriptOf);
      const usage = store.listUsageEventPayloads(ids[0]!);
      expect(usage.map((event) => event.method)).toEqual([
        'session.started',
        'turn.started',
        'turn.completed',
      ]);
      const compact = () =>
        node([
          fileURLToPath(
            new URL('../conversation-retention-worker.ts', import.meta.url),
          ),
          path,
        ]);
      expect(db.prepare('PRAGMA auto_vacuum').get()?.auto_vacuum).toBe(0);
      const converted = await compact();
      expect(converted.code, converted.output).toBe(0);
      db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
      expect(hotCount(db, ids[0]!)).toBe(3);
      expect(db.prepare('PRAGMA auto_vacuum').get()?.auto_vacuum).toBe(2);
      const before = statSync(path).size;
      expect(run(store).moved).toHaveLength(ids.length);
      expect(hotCount(db, ids[0]!)).toBe(0);
      expect(store.listUsageEventPayloads(ids[0]!)).toEqual(usage);
      expect(
        db
          .prepare('SELECT count(*) AS count FROM orchestration_event_content')
          .get()?.count,
      ).toBe(0);
      const compacted = await compact();
      expect(compacted.code, compacted.output).toBe(0);
      expect(db.prepare('PRAGMA auto_vacuum').get()?.auto_vacuum).toBe(2);
      expect(statSync(path).size).toBeLessThan(before);
      const report = await createStorageReport(dirname(path)).report();
      expect(report.stores).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            path: 'orchestration.sqlite.archive.sqlite',
          }),
        ]),
      );
      const history = store.listConversationHistoryPage({
        ownerUserId: owner,
        limit: 30,
      });
      expect(history.records.map((record) => record.title).sort()).toEqual(
        seeded.map(({ title }) => title).sort(),
      );
      expect(
        history.records.every((record) => record.environmentId === 'local'),
      ).toBe(true);
      for (const [index, id] of ids.entries()) {
        expect(hotCount(db, id)).toBe(0);
        expect(store.findSessionOwnerUserId(id)).toBe(owner);
        const transcript = transcriptOf(id);
        expect(transcript).toEqual(transcripts[index]);
        expect(JSON.stringify(transcript)).toContain(seeded[index]!.title);
        expect(JSON.stringify(transcript)).toContain(seeded[index]!.output);
      }
    } finally {
      db.close();
      store.close();
    }
  });

  const exclusions: Record<
    string,
    (store: EventStore, db: DatabaseSync, id: string) => void | Promise<void>
  > = {
    'open turn': (store, _db, id) => {
      seed(store, id, { open: true });
    },
    'running delegated child': (store, db, id) => {
      seed(store, id);
      seed(store, 'delegated-child', { open: true });
      db.prepare(`INSERT INTO orchestration_session_ownership
        (child_session_id, parent_session_id, binding, created_seq, event_id, background_boundary)
        VALUES ('delegated-child', ?, 'verified', 1, 'delegation', 0)`).run(id);
    },
    'running engine child': (store, _db, id) => {
      seed(store, id);
      store.appendEvent({
        ...eventBase(id, 'child'),
        method: 'child-work.updated',
        delta: {
          kind: 'upsert',
          item: {
            producer: 'engine-subagent',
            reporterThreadId: id,
            childId: 'worker',
            status: 'running',
          },
        },
      });
    },
    'open non-blocking approval': (store, _db, id) => {
      seed(store, id);
      store.appendEvent({
        ...eventBase(id, 'approval'),
        method: 'request.opened',
        requestId: 'approval',
        requestType: 'approval',
        blocking: false,
        title: 'Approve action',
      });
    },
    'open input request': (store, _db, id) => {
      seed(store, id);
      store.appendEvent({
        ...eventBase(id, 'input'),
        method: 'request.opened',
        requestId: 'input',
        requestType: 'input',
        blocking: false,
        title: 'Which branch should I use?',
      });
    },
    'pinned status': (store, _db, id) => {
      seed(store, id, { pinned: true });
    },
    'Task execution binding': async (store, _db, id) => {
      seed(store, id);
      expect(
        await store.bindProjectTaskRoomExecution({
          projectId: 'project',
          taskId: 'task',
          sessionId: id,
        }),
      ).toEqual({ kind: 'bound' });
    },
    'undelivered delegation result': (store, db, id) => {
      seed(store, id);
      db.prepare(`INSERT INTO delegation_result_deliveries
        (child_conversation_id, transition_key, transition, parent_conversation_id, child_session_id,
          outcome, delivery_id, text, state, created_at, updated_at)
        VALUES ('child', 'settled:child:turn', 'settled', ?, 'child', 'completed',
          'delivery', 'child result', 'pending', 1, 1)`).run(id);
    },
  };

  test.each(Object.entries(exclusions))(
    '%s keeps a conversation hot',
    async (_name, block) => {
      const { store, db } = fixture();
      try {
        await block(store, db, 'protected');
        seed(store, 'eligible');
        const before = hotCount(db, 'protected');
        expect(before).toBeGreaterThan(0);
        expect(
          run(store).moved.map(({ conversationId }) => conversationId),
        ).toEqual(['eligible']);
        expect(hotCount(db, 'protected')).toBe(before);
        expect(hotCount(db, 'eligible')).toBe(0);
      } finally {
        db.close();
        store.close();
      }
    },
  );

  test('the timer waits for opt-in and preserves a session with a pinned Board widget', async () => {
    const { path, store, db } = fixture();
    const home = tempDir('station-retention-preview-');
    const logger = createLogger({ name: 'retention-preview-test' });
    const registry = new FeaturePreviewRegistry(home, logger);
    const preview = registry.bind({
      id: 'conversation-retention',
      label: 'Conversation database retention',
      description: 'Archive settled conversations.',
    });
    const boards = new BoardStore(join(home, 'boards'));
    await boards.pin(
      { kind: 'session', id: 'pinned' },
      {
        name: 'status',
        block: {
          type: 'card',
          title: 'Status',
          body: 'Active project',
          attestationState: 'decorative',
        },
      },
    );
    seed(store, 'eligible');
    seed(store, 'pinned');
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
    vi.setSystemTime(future());
    const stop = startConversationRetention({
      store,
      path,
      enabled: () =>
        preview.select({ enabled: () => true, disabled: () => false }),
      runtimeBlocker: () => (id) => boards.hasPinnedSessionWidgets(id),
      idle: () => false,
      logger,
    });
    try {
      vi.advanceTimersByTime(60_000);
      expect(existsSync(`${path}.archive.sqlite`)).toBe(false);
      expect(hotCount(db, 'eligible')).toBe(3);
      await registry.setEnabled('conversation-retention', true);
      vi.advanceTimersByTime(60_000);
      expect(hotCount(db, 'eligible')).toBe(0);
      expect(hotCount(db, 'pinned')).toBe(3);
    } finally {
      stop();
      vi.useRealTimers();
      db.close();
      store.close();
    }
  });

  test('an archived chat keeps its picture through the daily check, and shows it when opened again', () => {
    const { path, store, db } = fixture();
    const picture = Buffer.alloc(2048, 7);
    const ref = attachmentBlobRefFor(picture);
    const digest = ref.slice('sha256-'.length);
    const file = join(dirname(path), 'attachments', digest.slice(0, 2), digest);
    try {
      seed(store, 'with-picture');
      store.appendEvent({
        ...eventBase('with-picture', 'picture'),
        method: 'turn.started',
        turnId: 'turn-picture',
        invocationId: 'invocation-picture',
        prompt: 'what is this?',
        attachments: [
          {
            kind: 'image',
            name: 'screenshot.png',
            mimeType: 'image/png',
            size: picture.length,
            dataUrl: `data:image/png;base64,${picture.toString('base64')}`,
          },
        ],
      });
      store.appendEvent({
        ...eventBase('with-picture', 'picture-done'),
        method: 'turn.completed',
        turnId: 'turn-picture',
        invocationId: 'invocation-picture',
        outputText: 'A screenshot.',
      });
      // Sixty days on: nobody opened it, and it went to the archive.
      const later = Date.now() + 60 * 86_400_000;
      expect(run(store, later).moved).toHaveLength(1);
      expect(hotCount(db, 'with-picture')).toBe(0);
      const long = new Date(Date.now() - 60 * 86_400_000);
      utimesSync(file, long, long);

      store.removeUnusedAttachments(later);
      expect(existsSync(file)).toBe(true);
      expect(store.listAttachmentThreads(ref)).toEqual(['with-picture']);

      store.restoreArchivedConversation('with-picture');
      expect(hotCount(db, 'with-picture')).toBeGreaterThan(0);
      store.removeUnusedAttachments(later + 86_400_000);
      expect(store.readAttachmentBlob(ref)).toEqual(picture);

      // The check did run: what nothing uses goes.
      store.storeQueuedAttachmentBlob(Buffer.from('left behind'));
      const left = attachmentBlobRefFor(Buffer.from('left behind')).slice(7);
      const leftFile = join(
        dirname(path),
        'attachments',
        left.slice(0, 2),
        left,
      );
      utimesSync(leftFile, long, long);
      store.removeUnusedAttachments(later + 2 * 86_400_000);
      expect(existsSync(leftFile)).toBe(false);
      expect(existsSync(file)).toBe(true);
    } finally {
      db.close();
      store.close();
    }
  });

  test('files no chat uses are removed with archiving off too, and a failure there does not stop it', async () => {
    const { path, store, db } = fixture();
    const logger = createLogger({ name: 'unused-files-test' });
    const removed = vi
      .spyOn(store, 'removeUnusedAttachments')
      .mockImplementationOnce(() => {
        throw new Error('unreadable');
      });
    const warned = vi.spyOn(logger, 'warn');
    let enabled = false;
    seed(store, 'settled');
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
    vi.setSystemTime(future());
    const stop = startConversationRetention({
      store,
      path,
      enabled: () => enabled,
      runtimeBlocker: () => () => false,
      idle: () => false,
      logger,
    });
    try {
      vi.advanceTimersByTime(60_000);
      expect(removed).toHaveBeenCalledWith(Date.now());
      expect(warned).toHaveBeenCalledOnce();
      enabled = true;
      vi.advanceTimersByTime(60_000);
      expect(removed).toHaveBeenCalledTimes(2);
      expect(hotCount(db, 'settled')).toBe(0);
    } finally {
      stop();
      vi.useRealTimers();
      db.close();
      store.close();
    }
  });

  test('turning the preview off stops new moves and keeps archived conversations readable; turning it on again resumes', async () => {
    const { path, store, db } = fixture();
    const home = tempDir('station-retention-off-');
    const logger = createLogger({ name: 'retention-off-test' });
    const registry = new FeaturePreviewRegistry(home, logger);
    const preview = registry.bind({
      id: 'conversation-retention',
      label: 'Conversation database retention',
      description: 'Archive settled conversations.',
    });
    seed(store, 'first');
    // Held hot by a pin until the preview is off, then eligible.
    seed(store, 'second');
    let secondPinned = true;
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
    vi.setSystemTime(future());
    const stop = startConversationRetention({
      store,
      path,
      enabled: () =>
        preview.select({ enabled: () => true, disabled: () => false }),
      runtimeBlocker: () => (id) => secondPinned && id === 'second',
      idle: () => false,
      logger,
    });
    try {
      await registry.setEnabled('conversation-retention', true);
      vi.advanceTimersByTime(60_000);
      expect(hotCount(db, 'first')).toBe(0);
      const archived = store.listEvents('first').map((event) => event.method);
      expect(archived).toEqual([
        'session.started',
        'turn.started',
        'turn.completed',
      ]);
      expect(hotCount(db, 'second')).toBe(3);
      await registry.setEnabled('conversation-retention', false);
      secondPinned = false;
      vi.advanceTimersByTime(60_000);
      expect(hotCount(db, 'second')).toBe(3);
      expect(store.listEvents('first').map((event) => event.method)).toEqual(
        archived,
      );
      await registry.setEnabled('conversation-retention', true);
      vi.advanceTimersByTime(60_000);
      expect(hotCount(db, 'second')).toBe(0);
      expect(store.listEvents('first').map((event) => event.method)).toEqual(
        archived,
      );
    } finally {
      stop();
      vi.useRealTimers();
      db.close();
      store.close();
    }
  });

  test('opens an archived conversation and sends a new message through orchestration', async () => {
    const { store, db } = fixture();
    const adapter = new TerminalHandoffAdapter('acp');
    const orchestration = new OrchestrationService({
      eventStore: store,
      eventBus: new EventBus(),
      adapterRegistry: continuityRegistry([adapter]),
      logger: createLogger({ name: 'conversation-retention-test' }),
    });
    try {
      const id = 'continued';
      const started = await orchestration.startSessionInternal(
        {
          type: 'start-session',
          input: {
            threadId: id,
            provider: 'acp',
            metadata: { userId: owner, assignedAgentSlug: 'assistant' },
          },
        },
        { userId: owner },
        {
          conversationIdentity: { conversationId: id, environmentId: 'local' },
        },
      );
      expect(started.status).toBe('accepted');
      await vi.waitFor(() =>
        expect(store.findSessionOwnerUserId(id)).toBe(owner),
      );
      const send = (input: string) =>
        orchestration.dispatchWithReceipt(
          { type: 'sendTurn', input: { threadId: id, input } },
          { userId: owner },
        );
      await send('Keep this prior conversation prompt');
      await vi.waitFor(() =>
        expect(
          store
            .listEvents(id)
            .some((event) => event.method === 'turn.completed'),
        ).toBe(true),
      );
      const authority = sessionReadAuthorityFromRequest(
        owner,
        undefined,
        undefined,
      );
      const before = await orchestration.resolveConversationOpen(id, authority);
      expect(before?.status).toBe('resolved');
      expect(
        run(store).moved.map(({ conversationId }) => conversationId),
      ).toEqual([id]);
      expect(hotCount(db, id)).toBe(0);
      expect(
        (await orchestration.resolveConversationOpen(id, authority))
          ?.transcript,
      ).toEqual(before?.transcript);
      expect(hotCount(db, id)).toBeGreaterThan(0);
      const next = await send('Continue with a new message');
      expect(next.receipt.status).toBe('accepted');
      expect(adapter.turns.at(-1)?.input).toContain(
        'Continue with a new message',
      );
      await vi.waitFor(() => {
        expect(
          store
            .listEvents(id)
            .filter((event) => event.method === 'turn.completed'),
        ).toHaveLength(2);
      });
    } finally {
      await orchestration.shutdown();
      db.close();
      store.close();
    }
  });

  test('an archived chat keeps the row it had in the list, also after a restart', async () => {
    const { path, store, db } = fixture();
    const service = (eventStore: EventStore) =>
      new OrchestrationService({
        eventStore,
        eventBus: new EventBus(),
        adapterRegistry: continuityRegistry([
          new TerminalHandoffAdapter('acp'),
        ]),
        logger: createLogger({ name: 'conversation-retention-test' }),
      });
    const authority = sessionReadAuthorityFromRequest(
      owner,
      undefined,
      undefined,
    );
    // Everything a row says except when it was looked at.
    const rows = async (orchestration: OrchestrationService) =>
      JSON.parse(
        JSON.stringify(
          await orchestration.listSessionReadModel(authority, {
            purpose: 'session-list',
          }),
          (key, value) => (key === 'observedAt' ? undefined : value),
        ),
      );
    const first = service(store);
    try {
      const { title } = seed(store, 'finished');
      seed(store, 'named');
      store.setConversationName('named', 'Invoice migration');
      store.upsertSession({
        threadId: 'broken',
        provider: 'acp',
        status: 'ready',
        createdAt: timestamp,
        updatedAt: timestamp,
      });
      store.appendEvent({
        ...eventBase('broken', 'started'),
        method: 'session.started',
        sessionId: 'broken',
        metadata: {
          userId: owner,
          assignedAgentSlug: 'assistant',
          environmentId: 'local',
          projectSlug: 'billing-api',
        },
      });
      store.appendEvent({
        ...eventBase('broken', 'error'),
        method: 'runtime.error',
        severity: 'error',
        message: 'The engine stopped',
      });
      // A turn in the middle that the row still knows: from another device.
      seed(store, 'travelled');
      for (const [turn, deviceId] of [
        ['at-home', 'laptop'],
        ['on-the-way', 'phone'],
        ['back-home', 'laptop'],
      ] as const) {
        store.appendEvent({
          ...eventBase('travelled', turn),
          method: 'turn.started',
          turnId: turn,
          invocationId: `travelled:${turn}`,
          clientOrigin: {
            version: 1,
            actor: { kind: 'device', deviceId },
            reported: { version: 1, surface: 'web', build: null },
          },
        });
        store.appendEvent({
          ...eventBase('travelled', `${turn}-completed`),
          method: 'turn.completed',
          turnId: turn,
          invocationId: `travelled:${turn}`,
        });
      }

      const before = await rows(first);
      expect(
        before.find((row: { threadId: string }) => row.threadId === 'travelled')
          .turnOrigin.hasOtherOrigins,
      ).toBe(true);
      const names = before.map(
        (row: { displayTitle?: string }) => row.displayTitle,
      );
      expect(names).toContain(title);
      expect(names).toContain('Invoice migration');

      expect(run(store).moved).toHaveLength(4);
      expect(hotCount(db, 'finished')).toBe(0);
      expect(await rows(first)).toEqual(before);
      await first.shutdown();

      const reopened = new EventStore(path);
      const second = service(reopened);
      try {
        expect(await rows(second)).toEqual(before);
        const history = await second.listConversationHistoryPage(authority, {
          includeExecutionFlags: true,
          limit: 10,
        });
        expect(history.items).toContainEqual(
          expect.objectContaining({ id: 'finished', archived: true }),
        );
      } finally {
        await second.shutdown();
        reopened.close();
      }
    } finally {
      db.close();
      store.close();
    }
  });

  test.each([
    ['is missing', (archive: string) => rmSync(archive)],
    [
      'is damaged',
      (archive: string) => writeFileSync(archive, 'not a database'),
    ],
  ])(
    'the list keeps every other chat when the archive %s',
    async (_how, spoil) => {
      const { path, store, db } = fixture();
      seed(store, 'archived');
      expect(run(store).moved).toHaveLength(1);
      const { title } = seed(store, 'live');
      store.close();
      for (const end of ['-wal', '-shm'])
        rmSync(`${path}.archive.sqlite${end}`, { force: true });
      spoil(`${path}.archive.sqlite`);
      const reopened = new EventStore(path);
      const service = new OrchestrationService({
        eventStore: reopened,
        eventBus: new EventBus(),
        adapterRegistry: continuityRegistry([
          new TerminalHandoffAdapter('acp'),
        ]),
        logger: createLogger({ name: 'conversation-retention-test' }),
      });
      try {
        const rows = await service.listSessionReadModel(
          sessionReadAuthorityFromRequest(owner, undefined, undefined),
          { purpose: 'session-list' },
        );
        // Whose the archived one is stands only in the lost file.
        expect(
          rows.map(({ threadId, displayTitle }) => [threadId, displayTitle]),
        ).toEqual([['live', title]]);
      } finally {
        await service.shutdown();
        reopened.close();
        db.close();
      }
    },
  );

  test('explicit deletion removes an archived conversation and its stored bodies', () => {
    const { path, store, db } = fixture();
    try {
      seed(store, 'delete-me', { large: true });
      expect(run(store).moved).toHaveLength(1);
      expect(hotCount(db, 'delete-me')).toBe(0);
      store.deleteThread('delete-me');
      expect(store.listEvents('delete-me')).toEqual([]);
      expect(
        store.listConversationHistoryPage({ ownerUserId: owner, limit: 10 })
          .records,
      ).toEqual([]);
      const archive = new DatabaseSync(`${path}.archive.sqlite`, {
        readOnly: true,
      });
      try {
        expect(hotCount(archive, 'delete-me')).toBe(0);
        expect(
          archive
            .prepare(
              'SELECT count(*) AS count FROM orchestration_event_content',
            )
            .get()?.count,
        ).toBe(0);
      } finally {
        archive.close();
      }
    } finally {
      db.close();
      store.close();
    }
  });

  test('a process killed before hot commit leaves a complete hot or archived transcript per session', async () => {
    const { path, store, db } = fixture();
    try {
      const sessions = ['a-before-crash', 'b-crashed'].map((id) => ({
        id,
        ...seed(store, id, { large: true }),
      }));
      const expectTranscripts = () => {
        for (const { id, title, output } of sessions) {
          expect(store.resolveEventContent(store.listEvents(id))).toMatchObject(
            [
              { payload: { method: 'session.started' } },
              { payload: { method: 'turn.started', prompt: title } },
              { payload: { method: 'turn.completed', outputText: output } },
            ],
          );
        }
      };
      const source = new URL('../event-store.ts', import.meta.url).href;
      const result = await node([
        '--input-type=module',
        '--eval',
        `
        import { writeSync } from 'node:fs';
        import { DatabaseSync } from 'node:sqlite';
        import { EventStore } from ${JSON.stringify(source)};
        const [path, now] = process.argv.slice(1);
        const store = new EventStore(path);
        const exec = DatabaseSync.prototype.exec;
        DatabaseSync.prototype.exec = function(sql) {
          if (this.location()?.endsWith('orchestration.sqlite') && sql === 'COMMIT' && this.prepare(
            "SELECT 1 FROM orchestration_retention WHERE thread_id = 'b-crashed' AND archived_at IS NOT NULL"
          ).get()) {
            writeSync(2, 'cold copy committed; killing before hot commit\\n');
            process.once('exit', () => writeSync(2, 'unexpected orderly exit\\n'));
            process.kill(process.pid, 'SIGKILL');
          }
          return exec.call(this, sql);
        };
        store.runConversationRetention({ days: 30, now: Number(now), runtimeBlocked: () => false });
      `,
        path,
        String(future()),
      ]);
      expect(result.output).toContain(
        'cold copy committed; killing before hot commit',
      );
      expect(result.output).not.toContain('unexpected orderly exit');
      // A Windows self-kill uses TerminateProcess(handle, 1). Only a kill
      // issued by the parent sets the signal on its libuv process handle.
      expect(result, result.output).toMatchObject(
        process.platform === 'win32'
          ? { code: 1, signal: null }
          : { code: null, signal: 'SIGKILL' },
      );
      expect(hotCount(db, 'a-before-crash')).toBe(0);
      expect(hotCount(db, 'b-crashed')).toBe(3);
      expectTranscripts();
      expect(
        run(store).moved.map(({ conversationId }) => conversationId),
      ).toEqual(['b-crashed']);
      expect(hotCount(db, 'b-crashed')).toBe(0);
      expectTranscripts();
    } finally {
      db.close();
      store.close();
    }
  });
});
