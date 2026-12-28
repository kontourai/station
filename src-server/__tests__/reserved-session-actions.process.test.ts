/**
 * "Start fresh" and an agent change both reserve the chat's next Session before
 * its engine starts. Until then the chat is still the person's own: everything
 * they could do a moment earlier must still answer the same.
 */
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterEach, expect, onTestFinished, test, vi } from 'vitest';
import { startRealStation } from '../__test-utils__/real-station.js';
import { trackTempDirs } from '../__test-utils__/temp-dirs.js';

const repo = resolve(import.meta.dirname, '../..');
const tempDir = trackTempDirs();
const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()?.();
});

const workMap = '/api/pull-request-feedback/work-map';

/** How long each step took, printed with the result: a busy computer is slow. */
function stopwatch() {
  const steps: string[] = [];
  let last = performance.now();
  onTestFinished(({ task }) => {
    const open = `then ${Math.round(performance.now() - last)} ms`;
    console.info(`${task.name}: ${[...steps, open].join(', ')}`);
  });
  return (name: string) => {
    const now = performance.now();
    steps.push(`${name} ${Math.round(now - last)} ms`);
    last = now;
  };
}

type Station = Awaited<ReturnType<typeof startRealStation>>;

/** One Station with two agents and a chat that has had one answer. */
async function chatWithAnAnswer() {
  const root = tempDir('reserved-session-');
  const done = stopwatch();
  const station = await startRealStation(root, cleanups);
  done('Station started');
  const dirs = { first: join(root, 'first'), second: join(root, 'second') };
  for (const [slug, dir] of Object.entries(dirs)) {
    mkdirSync(dir);
    await station.api('/acp/connections', {
      id: `${slug}-helper`,
      name: `${slug}-helper`,
      command: process.execPath,
      args: [join(repo, 'src-server/__test-utils__/waiting-acp.mjs'), dir],
      enabled: true,
    });
  }
  await vi.waitFor(
    async () =>
      expect(
        (await station.api<{ slug: string }[]>('/api/agents')).map(
          ({ slug }) => slug,
        ),
      ).toEqual(expect.arrayContaining(['first-helper', 'second-helper'])),
    { timeout: 30_000, interval: 300 },
  );
  done('both agents listed');
  const { conversationId } = await station.api<{ conversationId: string }>(
    '/api/orchestration/chat',
    {
      target: {
        agent: 'first-helper',
        workspace: { kind: 'directory', cwd: join(root, 'user') },
      },
      message: 'Print the harbor timetable',
      clientTurnId: randomUUID(),
    },
  );
  const chat = `/api/orchestration/conversations/${encodeURIComponent(conversationId)}`;
  await vi.waitFor(
    async () =>
      expect(
        JSON.stringify(
          await station.api(`${chat}/event-window?direction=newest`),
        ),
      ).toContain('turn.completed'),
    { timeout: 20_000, interval: 250 },
  );
  done('first answer');
  for (const preview of [
    'conversation-resolution',
    'work-follow-up',
    'staged-agent-changes',
  ])
    await station.api(
      `/api/feature-previews/${preview}`,
      { enabled: true },
      'PUT',
    );
  const opened = await station.api<{ currentSessionId: string }>(
    `/api/conversations/${encodeURIComponent(conversationId)}/open`,
  );
  // Puts the chat on the Work map.
  await station.api(workMap, {
    kind: 'create',
    id: randomUUID(),
    source: { sessionId: opened.currentSessionId },
    fields: { next: 'Check the tide', owner: 'Me', resume: 'Tomorrow' },
  });
  done('previews, open, Work map');
  return { station, dirs, conversationId, chat, opened, done };
}

/** What the owner does with a chat, and how Station answered. */
async function ownerActions(
  station: Station,
  conversationId: string,
  chat: string,
) {
  const id = encodeURIComponent(conversationId);
  const answers: Record<string, string> = {};
  const ask = async (
    name: string,
    path: string,
    body?: unknown,
    method?: string,
  ) => {
    const response = await station.request(path, body, method);
    const text = await response.text();
    answers[name] = response.ok
      ? 'ok'
      : `${response.status} ${text.slice(0, 200)}`;
  };
  await ask('read the history', `${chat}/event-window?direction=newest`);
  await ask(
    'rename',
    `/agents/first-helper/conversations/${id}`,
    { title: `Harbor ${randomUUID().slice(0, 4)}` },
    'PATCH',
  );
  for (const settled of [true, false])
    await ask(
      settled ? 'archive' : 'take out of the archive',
      `/api/conversations/${id}/work-state`,
      { settled },
      'PUT',
    );
  await ask('see its automations', `/api/orchestration/agent-schedule/${id}`);
  await ask('add an automation', '/scheduler/jobs', {
    name: `harbor-${randomUUID().slice(0, 8)}`,
    cron: '0 9 * * 1',
    prompt: 'Print the harbor timetable',
    enabled: false,
    target: { kind: 'conversation', conversationId },
  });
  await ask('see its pull requests', `/api/conversation-pull-requests/${id}`);
  await ask('see its usage', `${chat}/usage-tree`);
  await ask('see what waits', `${chat}/inbox`);
  const { items } = await station.api<{
    items: { chats: { id: string; state: string }[] }[];
  }>(workMap);
  answers['the Work map says'] =
    items
      .flatMap((item) => item.chats)
      .find((entry) => entry.id === conversationId)?.state ?? 'not there';
  return answers;
}

const allowed = {
  'read the history': 'ok',
  rename: 'ok',
  archive: 'ok',
  'take out of the archive': 'ok',
  'see its automations': 'ok',
  'add an automation': 'ok',
  'see its pull requests': 'ok',
  'see its usage': 'ok',
  'see what waits': 'ok',
  'the Work map says': 'idle',
};

test('after Start fresh the owner can do everything as before, without sending a message first', async () => {
  const { station, conversationId, chat, opened, done } =
    await chatWithAnAnswer();
  expect(await ownerActions(station, conversationId, chat)).toEqual(allowed);
  done('everything before');
  await station.api(`${chat}/context-boundary`, {
    policy: 'empty-next-cold-start',
    idempotencyKey: randomUUID(),
    expectedCurrentSessionId: opened.currentSessionId,
  });
  done('Start fresh');
  expect(await ownerActions(station, conversationId, chat)).toEqual(allowed);
}, 300_000);

test('after Start fresh was pressed twice the owner can still do everything', async () => {
  const { station, conversationId, chat, opened, done } =
    await chatWithAnAnswer();
  let expectedCurrentSessionId = opened.currentSessionId;
  for (const press of ['first', 'second']) {
    const { successorSessionId } = await station.api<{
      successorSessionId: string;
    }>(`${chat}/context-boundary`, {
      policy: 'empty-next-cold-start',
      idempotencyKey: randomUUID(),
      expectedCurrentSessionId,
    });
    expectedCurrentSessionId = successorSessionId;
    done(`Start fresh, ${press} press`);
  }
  expect(await ownerActions(station, conversationId, chat)).toEqual(allowed);
}, 300_000);

const changeAgent = (currentSessionId: string) => ({
  message: 'Review the map',
  idempotencyKey: randomUUID(),
  clientTurnId: randomUUID(),
  target: {
    environment: { kind: 'current' },
    agent: 'second-helper',
    expectedEngine: { kind: 'connection', connectionId: 'second-helper' },
  },
  stagedHandoff: {
    expectedCurrentSessionId: currentSessionId,
    contextPolicy: 'continue-from-history',
  },
});

test('after Start fresh a staged agent change waits for a first message, and the chat stays as it is', async () => {
  const { station, conversationId, chat, opened, done } =
    await chatWithAnAnswer();
  const reset = await station.api<{ successorSessionId: string }>(
    `${chat}/context-boundary`,
    {
      policy: 'empty-next-cold-start',
      idempotencyKey: randomUUID(),
      expectedCurrentSessionId: opened.currentSessionId,
    },
  );
  done('Start fresh');
  const response = await station.request(
    `${chat}/staged-handoff`,
    changeAgent(reset.successorSessionId),
  );
  done('agent change answered');
  // One change of context at a time (docs/reference/session-api.md).
  expect(response.status).toBe(409);
  expect(await response.json()).toMatchObject({
    code: 'conversation_handoff_context_change_pending',
  });
  expect(await ownerActions(station, conversationId, chat)).toEqual(allowed);
}, 300_000);

test('while a new agent has not started the owner can do everything as before', async () => {
  const { station, dirs, conversationId, chat, opened, done } =
    await chatWithAnAnswer();
  expect(await ownerActions(station, conversationId, chat)).toEqual(allowed);
  done('everything before');
  const exits = join(dirs.second, 'exit-on-start');
  writeFileSync(exits, '');
  const response = await station.request(
    `${chat}/staged-handoff`,
    changeAgent(opened.currentSessionId),
  );
  done('agent change refused');
  expect(response.ok).toBe(false);
  expect(await response.text()).not.toContain('feature_preview_disabled');
  // The new agent's engine was started and ended before it was a Session.
  expect(existsSync(join(dirs.second, 'prompts'))).toBe(false);
  expect(readFileSync(exits, 'utf8')).not.toBe('');
  expect(await ownerActions(station, conversationId, chat)).toEqual({
    ...allowed,
    // True: Station closed the first agent's Session for the change.
    'the Work map says': 'ended',
  });
}, 300_000);
