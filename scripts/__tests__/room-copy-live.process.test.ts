import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { resolve } from 'node:path';
import { expect, onTestFinished, test } from 'vitest';
import {
  captureOwnedProcessOutput,
  executeOwnedCommand,
  terminateSuiteExecution,
  waitForSuiteSettlement,
} from '../lib/owned-process.mjs';

const root = resolve(import.meta.dirname, '../..');
const script = resolve(root, 'scripts/room-copy-live.mts');

async function freePort() {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  server.close();
  await once(server, 'close');
  if (!address || typeof address === 'string' || address.port < 10000)
    throw new Error('no high loopback port available');
  return address.port;
}

// Each role is an independent Node process, exactly as on two hosts.
function launch(role: string, env: Record<string, string>) {
  const execution = executeOwnedCommand(
    process.execPath,
    ['--import', 'tsx', script, role],
    spawn,
    `room copy live ${role}`,
    {
      cwd: root,
      env: { ...process.env, ...env },
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  const capture = captureOwnedProcessOutput(execution, { maxBytes: 64 * 1024 });
  // One termination per child, awaited by result() and by test teardown, so
  // an assertion failing before result() still settles the process.
  let stopped: ReturnType<typeof terminateSuiteExecution> | undefined;
  const stop = () =>
    (stopped ??= terminateSuiteExecution(execution, {
      waitForSuiteSettlement,
      terminationGraceMs: 2000,
      terminationForceMs: 3000,
      processLabel: `room copy live ${role}`,
    }));
  onTestFinished(async () => {
    expect(await stop()).toMatchObject({ settled: true, errors: [] });
  });
  return {
    async result(ms: number) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const { status } = await Promise.race([
          execution.completion,
          new Promise<never>((_, reject) => {
            timer = setTimeout(
              () => reject(new Error(`${role} did not exit within ${ms}ms`)),
              ms,
            );
          }),
        ]);
        const output = capture.finish();
        return { status, text: output.stdout.text + output.stderr.text };
      } finally {
        clearTimeout(timer);
        await stop();
      }
    },
  };
}

const key = () => randomBytes(32).toString('hex');

test('two processes set up, copy through an outage, move and reopen a room over loopback HTTP', async () => {
  const env = {
    STATION_ROOM_LIVE_PORT: String(await freePort()),
    STATION_ROOM_LIVE_KEY: key(),
    STATION_ROOM_LIVE_LIFETIME_MS: '90000',
  };
  const target = launch('target', env);
  // A source without the shared key is refused before any pairing.
  const intruder = await launch('source', {
    ...env,
    STATION_ROOM_LIVE_KEY: key(),
  }).result(60_000);
  expect(intruder.status, intruder.text).toBe(1);
  expect(intruder.text).toContain('target refused enroll: HTTP 403');
  const [sent, received] = await Promise.all([
    launch('source', env).result(100_000),
    target.result(100_000),
  ]);
  expect(sent.status, sent.text).toBe(0);
  expect(received.status, received.text).toBe(0);
  for (const step of [
    'ok copied to a read-only standby',
    'ok kept writing while the target was unreachable',
    'ok recovered after the outage',
    'ok moved and fenced the source',
    'ok target refused unsigned data and accepts writes in order',
    'ok reopened both homes with the move intact',
    'PASS room-copy-live',
  ])
    expect(sent.text).toContain(step);
  expect(received.text.match(/target enroll/g)).toHaveLength(1);
  expect(received.text).toContain('target listening again');
  expect(received.text).toContain('PASS target');
  for (const { text } of [intruder, sent, received]) {
    expect(text).not.toContain(env.STATION_ROOM_LIVE_KEY);
    expect(text).not.toMatch(/Bearer|credential/i);
  }
}, 180_000);

test('a target whose source never finishes exits nonzero at its lifetime', async () => {
  const { status, text } = await launch('target', {
    STATION_ROOM_LIVE_PORT: String(await freePort()),
    STATION_ROOM_LIVE_KEY: key(),
    STATION_ROOM_LIVE_LIFETIME_MS: '1000',
  }).result(30_000);
  expect(status, text).toBe(1);
  expect(text).toContain('target lifetime expired');
}, 40_000);

test.each([
  ['target', { STATION_ROOM_LIVE_PORT: '3141' }, 'STATION_ROOM_LIVE_PORT'],
  ['source', { STATION_ROOM_LIVE_KEY: 'short' }, 'STATION_ROOM_LIVE_KEY'],
  ['', {}, 'Usage'],
])(
  '%s refuses unsafe configuration %o',
  async (role, override, message) => {
    const { status, text } = await launch(role, {
      STATION_ROOM_LIVE_PORT: '47999',
      STATION_ROOM_LIVE_KEY: key(),
      ...override,
    }).result(30_000);
    expect(status, text).toBe(1);
    expect(text).toContain(message);
  },
  40_000,
);
