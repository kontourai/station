import { join } from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { awaitSessionAttachmentSettled } from '../../../__test-utils__/session-runtime-barriers.js';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { EventBus } from '../../../services/orchestration/event-bus.js';
import { EventStore } from '../../../services/orchestration/event-store.js';
import { OrchestrationService } from '../../../services/orchestration/orchestration-service.js';
import { createOrchestrationRoutes } from '../orchestration.js';

const temp = trackTempDirs();
const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const MEMBER = 'human:tailscale-serve:member@example.test';
const FOLDER = '/Users/mara/work/pier';

/** One chat of a member's in the owner's folder, read over the real routes. */
async function setup(held: () => boolean | Promise<boolean>) {
  const store = new EventStore(join(temp('chat-folder-'), 'events.sqlite'));
  const bus = new EventBus();
  const at = '2026-12-24T00:00:00.000Z';
  const event = (method: string, more: object) =>
    store.appendEvent({
      eventId: `event-${method}`,
      provider: 'codex',
      threadId: 'chat',
      sessionId: 'chat',
      createdAt: at,
      method,
      ...more,
    } as never);
  store.upsertSession({
    provider: 'codex',
    threadId: 'chat',
    status: 'ready',
    cwd: FOLDER,
    createdAt: at,
    updatedAt: at,
  } as never);
  event('session.started', {
    metadata: {
      userId: MEMBER,
      projectSlug: 'pier',
      worktree: { path: FOLDER, branch: 'station/heron' },
    },
  });
  event('session.configured', { cwd: FOLDER, metadata: { userId: MEMBER } });
  event('turn.started', { turnId: 'turn', prompt: 'Paint it' });
  const service = new OrchestrationService({
    adapterRegistry: { register() {}, get: () => undefined, list: () => [] },
    eventBus: bus,
    eventStore: store,
    logger: { debug() {}, warn() {} },
  });
  cleanups.push(async () => {
    await service.shutdown();
    store.close();
  });
  service.initialize();
  await awaitSessionAttachmentSettled(service);
  const app = createOrchestrationRoutes(service, {
    eventBus: bus,
    getUserId: () => MEMBER,
    logger: { debug() {} },
    heldToProjects: held,
  } as Parameters<typeof createOrchestrationRoutes>[1]);
  /** What the stream has sent once it says that it caught up. */
  const stream = async (headers: Record<string, string> = {}) => {
    const abort = new AbortController();
    const response = await app.request('/events', {
      headers,
      signal: abort.signal,
    });
    const reader = response.body!.getReader();
    let text = '';
    while (!text.includes('orchestration:caughtUp')) {
      const { done, value } = await reader.read();
      if (done) break;
      text += new TextDecoder().decode(value);
    }
    abort.abort();
    await reader.cancel().catch(() => {});
    return text;
  };
  const read = async (path: string) => {
    const response = await app.request(path);
    const text = await response.text();
    expect(response.status, `${path}: ${text}`).toBe(200);
    return text;
  };
  return { read, stream };
}

// `/sessions` lists only chats whose engine runs here, so it has none.
const ADDRESSES = [
  '/sessions/read-model',
  '/sessions/chat',
  '/sessions/chat/events',
  '/sessions/chat/event-page',
  '/sessions/chat/event-window?direction=newest',
  '/conversations/chat/event-window?direction=newest',
];

test('a member reads their chat without the folder it runs in, at every address and in the stream', async () => {
  const f = await setup(() => true);
  for (const path of ADDRESSES) {
    const text = await f.read(path);
    // The chat is there; otherwise the next line would prove nothing.
    expect(text, path).toContain('chat');
    expect(text, path).not.toContain('mara');
  }
  const snapshot = await f.stream();
  expect(snapshot).toContain('orchestration:snapshot');
  expect(snapshot).toContain('"threadId":"chat"');
  expect(snapshot).not.toContain('mara');
  const replay = await f.stream({ 'Last-Event-ID': '0' });
  expect(replay).toContain('station/heron');
  expect(replay).not.toContain('mara');
});

test('the owner still sees the folder', async () => {
  const f = await setup(() => false);
  for (const path of ['/sessions/read-model', '/sessions/chat'])
    expect(await f.read(path), path).toContain(FOLDER);
  expect(await f.stream()).toContain(FOLDER);
  expect(await f.stream({ 'Last-Event-ID': '0' })).toContain(FOLDER);
});

test('a reader Station cannot place gets no folder either', async () => {
  const f = await setup(() => Promise.reject(new Error('cannot tell')));
  expect(await f.read('/sessions/read-model')).not.toContain('mara');
  expect(await f.stream()).not.toContain('mara');
});
