import { chmod, mkdir, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  EXTERNAL_SESSION_HISTORY_PREVIEW,
  type ExternalSessionHistoryImport,
  type ExternalSessionHistoryPage,
} from '@kontourai/station-contracts/orchestration';
import { Hono } from 'hono';
import { afterEach, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../__test-utils__/temp-dirs.js';
import { ClaudeTranscriptSessionSource } from '../../providers/sessions/claude-transcript-session-source.js';
import { bindRuntimeLocalOperator } from '../../security/runtime-request-security.js';
import { FeaturePreviewRegistry } from '../../services/feature-previews/feature-preview-registry.js';
import { AttachedSessionFollowService } from '../../services/orchestration/attached-session-follow-service.js';
import { EventBus } from '../../services/orchestration/event-bus.js';
import { EventStore } from '../../services/orchestration/event-store.js';
import { createLogger } from '../../utils/logger.js';
import { createExternalSessionHistoryRoutes } from '../external-session-history.js';

// Fixture provider stores only: every source reads a temp Claude config dir,
// never the real home directory.
const temp = trackTempDirs();
const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((complete) => {
    resolve = complete;
  });
  return { promise, resolve };
}

const operation = (n: number) => n.toString(16).padStart(32, '0');

async function fixture({
  turns = 3,
  maxEvents = 64,
}: {
  turns?: number;
  maxEvents?: number;
} = {}) {
  const home = temp('station-external-history-lifecycle-');
  const cwd = join(home, 'work');
  const transcripts = join(home, 'projects', 'work');
  await mkdir(cwd);
  await mkdir(transcripts, { recursive: true });
  const rows: string[] = [];
  for (let turn = 0; turn < turns; turn++) {
    rows.push(
      JSON.stringify({
        sessionId: 'older-session',
        cwd,
        timestamp: `2026-04-01T00:0${turn}:00.000Z`,
        type: 'user',
        uuid: `u${turn}`,
        message: { role: 'user', content: `Question ${turn}` },
      }),
      JSON.stringify({
        sessionId: 'older-session',
        cwd,
        timestamp: `2026-04-01T00:0${turn}:30.000Z`,
        type: 'assistant',
        uuid: `a${turn}`,
        message: { content: [{ type: 'text', text: `Answer ${turn}` }] },
      }),
    );
  }
  const file = join(transcripts, 'older-session.jsonl');
  await writeFile(file, `${rows.join('\n')}\n`);
  const early = new Date('2026-04-01T00:10:00.000Z');
  await utimes(file, early, early);

  const logger = createLogger({
    name: 'external-history-test',
    level: 'error',
  });
  const registry = new FeaturePreviewRegistry(home, logger);
  const preview = registry.bind({
    id: EXTERNAL_SESSION_HISTORY_PREVIEW,
    label: 'Third-party history',
    description: 'Browse older third-party conversations.',
  });
  const store = new EventStore(join(home, 'orchestration.sqlite'));
  cleanups.push(async () => store.close());

  const owner = { current: true };
  const mount = () => {
    const source = new ClaudeTranscriptSessionSource({
      configDir: home,
      maxEvents,
    });
    const follow = new AttachedSessionFollowService({
      sources: [source],
      eventStore: store,
      eventBus: new EventBus(),
      listProjects: () => [],
    });
    cleanups.push(() => follow.stop());
    const app = new Hono();
    app.use('*', async (c, next) => {
      bindRuntimeLocalOperator(c.req.raw, {
        credential: 'device',
        authority: 'device-credential',
        source: 'session',
        standing: 'owner-device',
      });
      await next();
    });
    app.route(
      '/external-history',
      createExternalSessionHistoryRoutes({
        follow,
        preview,
        isOwnerCurrent: () => owner.current,
      }),
    );
    return { app, source, follow };
  };

  const list = async (app: Hono) => {
    const response = await app.request('/external-history?provider=claude');
    expect(response.status).toBe(200);
    const { data } = (await response.json()) as {
      data: ExternalSessionHistoryPage;
    };
    expect(data.sessions).toHaveLength(1);
    return data.sessions[0].id;
  };

  /** Imports until the server reports no more pages, as the SDK does. */
  const importAll = async (app: Hono, id: string, first: number) => {
    let n = first;
    let result: ExternalSessionHistoryImport;
    do {
      const response = await app.request(
        `/external-history/${id}/import?operationId=${operation(n++)}`,
        { method: 'POST' },
      );
      expect(response.status).toBe(200);
      ({ data: result } = (await response.json()) as {
        data: ExternalSessionHistoryImport;
      });
    } while (result.more);
    return result;
  };

  const transcriptEvents = () =>
    store
      .listEvents()
      .filter(({ payload }) => payload.method === 'content.text-delta');

  return {
    home,
    file,
    registry,
    store,
    owner,
    mount,
    list,
    importAll,
    transcriptEvents,
  };
}

test('with the preview off, no route reads a provider store or writes a record', async () => {
  const f = await fixture();
  const { app, source } = f.mount();
  const discover = vi.spyOn(source, 'discover');
  const read = vi.spyOn(source, 'read');
  const id = 'f'.repeat(64);
  for (const [path, method] of [
    ['/external-history', 'GET'],
    ['/external-history?provider=claude', 'GET'],
    [`/external-history/${id}/transcript`, 'GET'],
    [`/external-history/${id}/import?operationId=${operation(1)}`, 'POST'],
    [`/external-history/${id}/import/${operation(1)}`, 'DELETE'],
  ] as const) {
    const response = await app.request(path, { method });
    expect(response.status, `${method} ${path}`).toBe(404);
    await expect(response.json()).resolves.toMatchObject({
      code: 'feature_preview_disabled',
    });
  }
  expect(discover).not.toHaveBeenCalled();
  expect(read).not.toHaveBeenCalled();
  expect(f.store.readSessions()).toEqual([]);
  expect(f.store.listEvents()).toEqual([]);
});

test('turning the preview off stops browsing on the next request', async () => {
  const f = await fixture();
  await f.registry.setEnabled(EXTERNAL_SESSION_HISTORY_PREVIEW, true);
  const { app, source } = f.mount();
  const id = await f.list(app);
  const discover = vi.spyOn(source, 'discover');
  const read = vi.spyOn(source, 'read');

  await f.registry.setEnabled(EXTERNAL_SESSION_HISTORY_PREVIEW, false);
  expect((await app.request('/external-history?provider=claude')).status).toBe(
    404,
  );
  expect((await app.request(`/external-history/${id}/transcript`)).status).toBe(
    404,
  );
  expect(
    (
      await app.request(
        `/external-history/${id}/import?operationId=${operation(1)}`,
        { method: 'POST' },
      )
    ).status,
  ).toBe(404);
  expect(discover).not.toHaveBeenCalled();
  expect(read).not.toHaveBeenCalled();
  expect(f.store.readSessions()).toEqual([]);

  // Losing owner standing is refused the same way, before any read.
  await f.registry.setEnabled(EXTERNAL_SESSION_HISTORY_PREVIEW, true);
  f.owner.current = false;
  expect((await app.request(`/external-history/${id}/transcript`)).status).toBe(
    403,
  );
  expect(read).not.toHaveBeenCalled();
});

test('importing the same conversation again, including after a restart, adds no duplicates', async () => {
  const f = await fixture({ turns: 4, maxEvents: 3 });
  await f.registry.setEnabled(EXTERNAL_SESSION_HISTORY_PREVIEW, true);
  const first = f.mount();
  const id = await f.list(first.app);
  const imported = await f.importAll(first.app, id, 1);
  const events = f.store.listEvents(imported.threadId);
  const deltas = f.transcriptEvents();
  // One assistant text delta per turn: every answer arrived exactly once.
  expect(deltas).toHaveLength(4);
  expect(f.store.readSessions()).toHaveLength(1);

  const again = await f.importAll(first.app, id, 100);
  expect(again.threadId).toBe(imported.threadId);
  expect(f.store.listEvents(imported.threadId)).toHaveLength(events.length);

  // A fresh service has no in-memory follow state; persisted event ids alone
  // must keep a third import from duplicating anything.
  await first.follow.stop();
  const restarted = f.mount();
  const sameId = await f.list(restarted.app);
  expect(sameId).toBe(id);
  const third = await f.importAll(restarted.app, sameId, 200);
  expect(third.threadId).toBe(imported.threadId);
  expect(f.store.readSessions()).toHaveLength(1);
  expect(f.store.listEvents(imported.threadId).map((e) => e.id)).toEqual(
    events.map((e) => e.id),
  );
});

test('a source that becomes unreadable before its transcript is read leaves no conversation', async () => {
  const f = await fixture();
  await f.registry.setEnabled(EXTERNAL_SESSION_HISTORY_PREVIEW, true);
  const { app } = f.mount();
  const id = await f.list(app);
  await chmod(f.file, 0o000);
  try {
    const response = await app.request(
      `/external-history/${id}/import?operationId=${operation(1)}`,
      { method: 'POST' },
    );
    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toMatchObject({
      success: false,
      code: 'external_history_unavailable',
    });
  } finally {
    await chmod(f.file, 0o600);
  }
  expect(f.store.readSessions()).toEqual([]);
  expect(f.store.listEvents()).toEqual([]);
});

test('a source that becomes unreadable between import pages keeps only committed pages and fails cleanly', async () => {
  const f = await fixture({ turns: 4, maxEvents: 1 });
  await f.registry.setEnabled(EXTERNAL_SESSION_HISTORY_PREVIEW, true);
  const { app } = f.mount();
  const id = await f.list(app);
  const first = await app.request(
    `/external-history/${id}/import?operationId=${operation(1)}`,
    { method: 'POST' },
  );
  const { data } = (await first.json()) as {
    data: ExternalSessionHistoryImport;
  };
  expect(data.more).toBe(true);
  const committed = f.store.listEvents(data.threadId).map((e) => e.id);

  await chmod(f.file, 0o000);
  try {
    const failed = await app.request(
      `/external-history/${id}/import?operationId=${operation(2)}`,
      { method: 'POST' },
    );
    expect(failed.status).toBe(409);
  } finally {
    await chmod(f.file, 0o600);
  }
  expect(f.store.listEvents(data.threadId).map((e) => e.id)).toEqual(committed);

  // Readable again: the import resumes from its saved cursor without
  // duplicating what the first page committed.
  const finished = await f.importAll(app, id, 3);
  expect(finished.threadId).toBe(data.threadId);
  expect(f.transcriptEvents()).toHaveLength(4);
});

test('turning the preview off mid-import stops it before anything from that read is saved', async () => {
  const f = await fixture();
  await f.registry.setEnabled(EXTERNAL_SESSION_HISTORY_PREVIEW, true);
  const { app, source } = f.mount();
  const id = await f.list(app);
  const entered = deferred();
  const release = deferred();
  const read = source.read.bind(source);
  vi.spyOn(source, 'read').mockImplementationOnce(async (...args) => {
    entered.resolve();
    await release.promise;
    return read(...args);
  });
  const pending = app.request(
    `/external-history/${id}/import?operationId=${operation(1)}`,
    { method: 'POST' },
  );
  await entered.promise;
  await f.registry.setEnabled(EXTERNAL_SESSION_HISTORY_PREVIEW, false);
  release.resolve();
  const response = await pending;
  expect(response.status).toBe(404);
  await expect(response.json()).resolves.toMatchObject({
    code: 'feature_preview_disabled',
  });
  expect(f.store.readSessions()).toEqual([]);
  expect(f.store.listEvents()).toEqual([]);
});

test('imported conversations stay in Station after the preview is turned off', async () => {
  const f = await fixture();
  await f.registry.setEnabled(EXTERNAL_SESSION_HISTORY_PREVIEW, true);
  const { app, source } = f.mount();
  const id = await f.list(app);
  const { threadId } = await f.importAll(app, id, 1);
  const saved = f.store.listEvents(threadId).map((e) => e.id);

  await f.registry.setEnabled(EXTERNAL_SESSION_HISTORY_PREVIEW, false);
  const read = vi.spyOn(source, 'read');
  expect((await app.request('/external-history')).status).toBe(404);
  expect(read).not.toHaveBeenCalled();
  expect(f.store.readSessionByThread(threadId)?.controlMode).toBe(
    'read-only-attached',
  );
  expect(f.store.listEvents(threadId).map((e) => e.id)).toEqual(saved);
});
