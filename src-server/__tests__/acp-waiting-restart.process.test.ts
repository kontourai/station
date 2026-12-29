import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import type { ConversationInboxEntry } from '@kontourai/station-contracts/orchestration';
import { afterEach, expect, test, vi } from 'vitest';
import { localLabEnvironment } from '../../scripts/lib/local-collaboration-process.mjs';
import {
  captureOwnedProcessOutput,
  executeOwnedCommand,
  terminateSuiteExecution,
  waitForSuiteSettlement,
} from '../../scripts/lib/owned-process.mjs';
import { trackTempDirs } from '../__test-utils__/temp-dirs.js';

const repo = resolve(import.meta.dirname, '../..');
const tempDir = trackTempDirs();
const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()?.();
});

async function boot(root: string) {
  const home = join(root, 'station');
  const user = join(root, 'user');
  const tmp = join(root, 'tmp');
  const claude = join(user, 'claude');
  const codex = join(user, 'codex');
  for (const dir of [tmp, claude, codex]) mkdirSync(dir, { recursive: true });
  const server = executeOwnedCommand(
    process.execPath,
    ['--import', import.meta.resolve('tsx'), join(repo, 'src-server/index.ts')],
    spawn,
    'ACP inbox Station',
    {
      cwd: repo,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        ...localLabEnvironment(),
        PATH:
          process.platform === 'win32'
            ? join(process.env.SystemRoot!, 'System32')
            : '/usr/bin:/bin:/usr/sbin:/sbin',
        HOME: user,
        USERPROFILE: user,
        USER: 'station-test',
        LOGNAME: 'station-test',
        TMP: tmp,
        TEMP: tmp,
        TMPDIR: tmp,
        CLAUDE_CONFIG_DIR: claude,
        CODEX_HOME: codex,
        STATION_DISABLE_LOGIN_PATH_RESOLVE: '1',
        TSX_TSCONFIG_PATH: join(repo, 'tsconfig.json'),
        DOTENV_CONFIG_PATH: join(root, 'missing.env'),
        STATION_HOME: home,
        STATION_ROOT: join(root, 'root'),
        STATION_HOST: '127.0.0.1',
        PORT: '0',
        STATION_INSTANCE: 'waiting-acp',
        STATION_INSTANCE_ID: 'waiting-acp',
        STATION_STDOUT_HANDSHAKE: '1',
        STATION_LOG_LEVEL: 'error',
        OTEL_SDK_DISABLED: 'true',
        AWS_EC2_METADATA_DISABLED: 'true',
      },
    },
  );
  const output = captureOwnedProcessOutput(server, { maxBytes: 512 * 1024 });
  const stop = async () => {
    const result = await terminateSuiteExecution(server, {
      waitForSuiteSettlement,
      terminationGraceMs: 15000,
      terminationForceMs: 5000,
      processLabel: 'ACP inbox Station',
    });
    output.finish();
    expect(result.errors).toEqual([]);
  };
  cleanups.push(stop);
  const child = server.child;
  if (!('stdout' in child) || !child.stdout)
    throw new Error('No Station stdout');
  let pending = '';
  let port: number | undefined;
  child.stdout.on('data', (chunk: Buffer) => {
    const lines = (pending + chunk.toString()).split('\n');
    pending = lines.pop() ?? '';
    for (const line of lines)
      if (line.startsWith('{"event":"listening",'))
        port = JSON.parse(line).port;
  });
  let exited = false;
  void server.completion.then(() => {
    exited = true;
  });
  await vi.waitFor(() => expect(port || exited).toBeTruthy(), {
    timeout: 120000,
  });
  if (!port) throw new Error(output.finish().stderr.text.slice(-2000));
  const base = `http://127.0.0.1:${port}`;
  const grant = await fetch(
    `${base}/.well-known/station/v1/pairing/local-grant`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        secret: readFileSync(
          join(home, 'runtime/local-grant.secret'),
          'utf8',
        ).trim(),
        deviceName: 'waiting-acp',
        clientInstanceId: randomUUID(),
      }),
    },
  );
  expect(grant.status).toBe(200);
  const { credential } = (await grant.json()) as { credential: string };
  async function api<T = unknown>(
    path: string,
    body?: unknown,
    method = body ? 'POST' : 'GET',
    signal?: AbortSignal,
  ): Promise<T> {
    const res = await fetch(base + path, {
      method,
      signal,
      headers: {
        Authorization: `Bearer ${credential}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    });
    const text = await res.text();
    expect(res.ok, `${path} ${res.status} ${text.slice(0, 500)}`).toBe(true);
    return JSON.parse(text).data;
  }
  return {
    api,
    stop: async () => {
      await stop();
      cleanups.pop();
    },
  };
}

type Inbox = { entries: ConversationInboxEntry[] };
type Station = Awaited<ReturnType<typeof boot>>;

async function seed(station: Station, root: string, agent: string) {
  const dir = join(root, agent);
  mkdirSync(dir);
  await station.api('/acp/connections', {
    id: agent,
    name: agent,
    command: process.execPath,
    args: [join(repo, 'src-server/__test-utils__/waiting-acp.mjs'), dir],
    enabled: true,
  });
  await vi.waitFor(
    async () =>
      expect(
        await station.api<{ slug: string }[]>('/api/agents'),
      ).toContainEqual(expect.objectContaining({ slug: agent })),
    { timeout: 30000, interval: 300 },
  );
  const target = {
    agent,
    workspace: { kind: 'directory', cwd: join(root, 'user') },
  };
  const { conversationId } = await station.api<{ conversationId: string }>(
    '/api/orchestration/chat',
    { target, message: 'hold-this-turn', clientTurnId: randomUUID() },
  );
  const prompts = () =>
    readFileSync(join(dir, 'prompts'), 'utf8').trim().split('\n');
  await vi.waitFor(() => expect(prompts()[0]).toContain('hold-this-turn'), {
    timeout: 20000,
  });
  const path =
    '/api/orchestration/conversations/' +
    encodeURIComponent(conversationId) +
    '/inbox';
  const entries = async (server: Station) =>
    (await server.api<Inbox>(path)).entries;
  const messages = ['Check the delivery date', 'Confirm the address'].map(
    (message) => ({ clientTurnId: randomUUID(), message }),
  );
  for (const item of messages)
    await station.api('/api/orchestration/chat', {
      target,
      conversationId,
      ...item,
      whenBusy: 'queue',
    });
  const queued = messages.map((item, index) => ({
    ...item,
    state: 'queued',
    position: index + 1,
  }));
  expect(await entries(station)).toMatchObject(queued);
  return {
    agent,
    dir,
    entries,
    transcript: async (server: Station, signal?: AbortSignal) => {
      const { events } = await server.api<{
        events: { event: { method: string } }[];
      }>(
        path.replace(/inbox$/, 'event-window?direction=newest'),
        undefined,
        'GET',
        signal,
      );
      return events
        .map((row) => row.event)
        .filter((event) =>
          [
            'turn.started',
            'runtime.error',
            'runtime.warning',
            'message.sent',
          ].includes(event.method),
        );
    },
    queued,
    prompts,
    gate: join(dir, 'hold-initialize'),
    messages,
  };
}

test('a restart sends follow-ups once, in order, as each ACP engine connects', async () => {
  const root = tempDir('waiting-acp-');
  const first = await boot(root);
  const chats: Awaited<ReturnType<typeof seed>>[] = [];
  for (const agent of [
    'notes-helper',
    'map-helper',
    'print-helper',
    'offline-helper',
    'signed-out-helper',
    'disabled-helper',
    'exiting-helper',
  ]) {
    chats.push(await seed(first, root, agent));
  }
  await first.stop();
  for (const chat of chats) writeFileSync(chat.gate, '');
  const second = await boot(root);
  await vi.waitFor(
    () => {
      for (const { dir } of chats)
        expect(existsSync(join(dir, 'checking'))).toBe(true);
    },
    { timeout: 15000 },
  );
  // Station already serves reads while all engines are blocked in
  // initialize. Releasing one engine must not wait for the slowest one.
  const removed = chats[3]!;
  const signedOut = chats[4]!;
  const disabled = chats[5]!;
  const exiting = chats[6]!;
  const originalLines = await exiting.transcript(second);
  expect(originalLines.some((line) => line.method === 'turn.started')).toBe(
    true,
  );
  writeFileSync(join(exiting.dir, 'fail-after-probe'), '');
  const hold = join(exiting.dir, 'hold-first-start');
  writeFileSync(hold, '');
  const exits = join(exiting.dir, 'exit-on-start');
  const starts = () =>
    readFileSync(exits, 'utf8').trim().split('\n').filter(Boolean).map(Number);
  const start = performance.now();
  try {
    rmSync(exiting.gate);
    await vi.waitFor(
      () =>
        expect(existsSync(join(exiting.dir, 'first-start-held'))).toBe(true),
      { timeout: 15000 },
    );
    // Reading the reserved tail asks all adapters for their sessions.
    const heldLines = await exiting.transcript(
      second,
      AbortSignal.timeout(5000),
    );
    expect(heldLines).toEqual(originalLines);
    expect(exiting.prompts()).toHaveLength(1);
  } finally {
    rmSync(hold, { force: true });
  }
  for (const [index, ms] of [500, 5000, 30000].entries()) {
    if (index === 2) {
      for (const chat of [removed, signedOut, disabled])
        expect(await chat.entries(second)).toMatchObject(chat.queued);
      writeFileSync(join(signedOut.dir, 'signed-out'), '');
      rmSync(signedOut.gate);
      await second.api(
        `/acp/connections/${removed.agent}`,
        undefined,
        'DELETE',
      );
      await second.api(
        `/acp/connections/${disabled.agent}`,
        { enabled: false },
        'PUT',
      );
      for (const [chat, reasonCode] of [
        [removed, 'engine_removed'],
        [signedOut, 'engine-sign-in-required'],
        [disabled, 'engine_disabled'],
      ] as const) {
        await vi.waitFor(
          async () =>
            expect(await chat.entries(second)).toMatchObject(
              chat.messages.map((item) => ({
                ...item,
                state: 'refused',
                reasonCode,
              })),
            ),
          { timeout: 15000, interval: 200 },
        );
      }
    }
    const chat = chats[index]!;
    await delay(Math.max(0, ms - (performance.now() - start)));
    const waiting = await chat.entries(second);
    expect(waiting).toMatchObject(chat.queued);
    expect(waiting[0]).toMatchObject({
      reasonCode: 'engine_starting',
      reason: `Waiting for ${chat.agent} to start`,
    });
    expect(chat.prompts()).toHaveLength(1);
    rmSync(chat.gate);
    await vi.waitFor(
      async () => {
        expect(await chat.entries(second)).toMatchObject(
          chat.messages.map((item) => ({ ...item, state: 'sent' })),
        );
        expect(chat.prompts().slice(1)).toEqual(
          chat.messages.map((item) => expect.stringContaining(item.message)),
        );
      },
      { timeout: 20000, interval: 200 },
    );
  }
  // Only the availability probe connected. Session processes die before
  // answering initialize, so no message could have been delivered.
  // Another engine connecting can wake this chat for a bounded attempt.
  // Wait for that attempt to finish before inspecting the editable queue.
  await vi.waitFor(
    async () => {
      const waiting = await exiting.entries(second);
      expect(waiting).toMatchObject(exiting.queued);
      expect(waiting[0]?.reasonCode).toBe('start_waiting');
    },
    { timeout: 5000, interval: 100 },
  );
  expect(existsSync(join(exiting.dir, 'first-start-released'))).toBe(true);
  const times = starts();
  expect(times.length).toBeGreaterThanOrEqual(2);
  expect(Date.now() - times[0]!).toBeGreaterThanOrEqual(15000);
  expect(
    times.filter((at) => at - times[0]! < 15000).length,
  ).toBeLessThanOrEqual(4);
  expect(exiting.prompts()).toHaveLength(1);
  expect(await exiting.transcript(second)).toEqual(originalLines);
  const readLaunchFailure = async () => {
    const rows =
      await second.api<
        { id: string; lastChatStartFailure?: { detail?: string } }[]
      >('/acp/connections');
    const row = rows.find((row) => row.id === exiting.agent);
    expect(row).toBeDefined();
    return row?.lastChatStartFailure;
  };
  const failure = await readLaunchFailure();
  expect(failure?.detail).toContain('Missing library');
  expect(failure?.detail).not.toContain('fake-launch-secret');
  expect(
    JSON.stringify([
      await exiting.entries(second),
      await exiting.transcript(second),
    ]),
  ).not.toContain('Missing library');
  rmSync(exits);
  await vi.waitFor(
    async () => {
      expect(await exiting.entries(second)).toMatchObject(
        exiting.messages.map((item) => ({ ...item, state: 'sent' })),
      );
      expect(exiting.prompts().slice(1)).toEqual(
        exiting.messages.map((item) => expect.stringContaining(item.message)),
      );
    },
    // An engine change can shorten a pause before the fourth attempt.
    // Recovery with no further event then waits the full two-minute pause.
    { timeout: 140000, interval: 250 },
  );
  expect(await readLaunchFailure()).toBeUndefined();
  await second.stop();
  expect(exiting.prompts()).toHaveLength(3);
  for (const chat of [removed, signedOut, disabled])
    expect(chat.prompts()).toHaveLength(1);
  for (const chat of chats.slice(0, 3)) expect(chat.prompts()).toHaveLength(3);
}, 300000);
