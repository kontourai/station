/**
 * A Station looks for AWS credentials only where somebody added Amazon
 * Bedrock. The search ends at an address only Amazon's machines have and waits
 * there for two seconds, which every opening of Station once paid.
 *
 * Every other test Station sets `AWS_EC2_METADATA_DISABLED`, which hides that.
 * This one leaves it unset and points the address at a stand-in that notes who
 * asks. The same Station then gets a Bedrock connection and does ask, so the
 * silence before is not the stand-in's. It asks once and remembers the answer.
 */
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { chmodSync, mkdirSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join, resolve } from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { localLabEnvironment } from '../../scripts/lib/local-collaboration-process.mjs';
import {
  captureOwnedProcessOutput,
  executeOwnedCommand,
  terminateSuiteExecution,
  waitForSuiteSettlement,
} from '../../scripts/lib/owned-process.mjs';
import { trackTempDirs } from '../__test-utils__/temp-dirs.js';

const repoRoot = resolve(import.meta.dirname, '../..');
const readyPrefix = '{"event":"listening",';
const makeTempDir = trackTempDirs();
const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()?.();
});

async function until<T>(read: () => Promise<T | undefined>, label: string) {
  const deadline = Date.now() + 60_000;
  for (;;) {
    const found = await read();
    if (found !== undefined) return found;
    if (Date.now() > deadline) throw new Error(`${label} took too long`);
    await new Promise((done) => setTimeout(done, 200));
  }
}

/** Stands in for the address that only exists on Amazon's machines. */
async function metadataAddress() {
  const asked: string[] = [];
  const server = createServer((request, response) => {
    asked.push(`${request.method} ${request.url}`);
    request.resume();
    response.writeHead(404).end();
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  cleanups.push(
    () =>
      new Promise<void>((done) => {
        server.closeAllConnections();
        server.close(() => done());
      }),
  );
  const { port } = server.address() as AddressInfo;
  return { url: `http://127.0.0.1:${port}`, asked };
}

test('a Station without a Bedrock connection never looks for AWS credentials', async () => {
  const metadata = await metadataAddress();
  const root = makeTempDir('station-no-aws-');
  chmodSync(root, 0o700);
  const home = join(root, 'home');
  const osHome = join(root, 'os-home');
  const temp = join(root, 'tmp');
  for (const dir of [osHome, temp])
    mkdirSync(dir, { recursive: true, mode: 0o700 });
  const env = {
    ...localLabEnvironment(),
    TSX_TSCONFIG_PATH: join(repoRoot, 'tsconfig.json'),
    DOTENV_CONFIG_PATH: join(root, 'missing.env'),
    HOME: osHome,
    USERPROFILE: osHome,
    TMPDIR: temp,
    TMP: temp,
    TEMP: temp,
    XDG_CONFIG_HOME: join(osHome, 'config'),
    XDG_CACHE_HOME: join(osHome, 'cache'),
    STATION_HOME: home,
    STATION_ROOT: join(root, 'station-root'),
    STATION_HOST: '127.0.0.1',
    PORT: '0',
    STATION_INSTANCE: 'no-aws-fixture',
    STATION_INSTANCE_ID: 'no-aws-fixture',
    STATION_STDOUT_HANDSHAKE: '1',
    STATION_LOG_LEVEL: 'error',
    OTEL_SDK_DISABLED: 'true',
  } as Record<string, string>;
  for (const name of Object.keys(env))
    if (name.startsWith('AWS_')) delete env[name];
  env.AWS_EC2_METADATA_SERVICE_ENDPOINT = metadata.url;

  const owned = executeOwnedCommand(
    process.execPath,
    [
      '--import',
      import.meta.resolve('tsx'),
      join(repoRoot, 'src-server/index.ts'),
    ],
    spawn,
    'no-aws Station',
    {
      cwd: repoRoot,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      env,
    },
  );
  const capture = captureOwnedProcessOutput(owned, { maxBytes: 512 * 1024 });
  cleanups.push(async () => {
    const result = await terminateSuiteExecution(owned, {
      waitForSuiteSettlement,
      terminationGraceMs: 15_000,
      terminationForceMs: 5_000,
      processLabel: 'no-aws Station',
    });
    capture.finish();
    expect(result.errors).toEqual([]);
  });
  const child = owned.child;
  if (!('stdout' in child) || !child.stdout) throw new Error('no stdout');
  let stderrTail = '';
  child.stderr?.on('data', (chunk: Buffer) => {
    stderrTail = (stderrTail + chunk.toString('utf8')).slice(-4000);
  });
  const port = await new Promise<number>((ready, failed) => {
    const limit = setTimeout(
      () => failed(new Error(`Station did not listen: ${stderrTail}`)),
      150_000,
    );
    void owned.completion.finally(() => clearTimeout(limit));
    let pending = '';
    child.stdout?.on('data', (chunk: Buffer) => {
      pending += chunk.toString('utf8');
      const lines = pending.split('\n');
      pending = lines.pop() ?? '';
      for (const line of lines)
        if (line.startsWith(readyPrefix)) {
          clearTimeout(limit);
          ready(JSON.parse(line).port);
        }
    });
    void owned.completion.then((result) =>
      failed(
        new Error(
          `Station exited before listening (${result.status}): ${stderrTail}`,
        ),
      ),
    );
  });
  const apiBase = `http://127.0.0.1:${port}`;
  const grant = await fetch(
    `${apiBase}/.well-known/station/v1/pairing/local-grant`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        secret: readFileSync(
          join(home, 'runtime/local-grant.secret'),
          'utf8',
        ).trim(),
        deviceName: 'no-aws-test',
        clientInstanceId: randomUUID(),
      }),
    },
  );
  expect(grant.status).toBe(200);
  const { credential } = (await grant.json()) as { credential: string };
  const api = async (path: string, body?: unknown) => {
    const response = await fetch(`${apiBase}${path}`, {
      signal: AbortSignal.timeout(30_000),
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        Authorization: `Bearer ${credential}`,
        'Content-Type': 'application/json',
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }).catch((error) => {
      throw new Error(`${path} gave no answer`, { cause: error });
    });
    const text = await response.text();
    expect(response.ok, `${path}: ${response.status} ${text}`).toBe(true);
    return JSON.parse(text);
  };

  // What an opening page asks for, and the look around that answers it.
  const boot = await api('/api/boot');
  expect(Object.keys(boot.sections).sort()).toEqual([
    'agents',
    'auth',
    'branding',
    'capabilities',
    'config',
    'projects',
  ]);
  const notSetUp = { data: [], warning: 'Amazon Bedrock is not set up' };
  expect(await api('/api/models')).toMatchObject(notSetUp);
  expect(await api('/api/models/capabilities')).toMatchObject({
    ...notSetUp,
    complete: false,
  });
  const status = await until(async () => {
    const seen = await api('/api/system/status');
    return seen.prerequisitesState === 'ready' ? seen : undefined;
  }, 'the look around');
  expect(status.providers.detected.bedrock).toBe(false);
  await api('/api/connections');
  expect(metadata.asked).toEqual([]);

  // Somebody adds Bedrock with the default credentials: now Station asks.
  const { data: connection } = await api('/api/connections', {
    kind: 'model',
    type: 'bedrock',
    name: 'Amazon Bedrock',
    enabled: true,
    capabilities: ['llm'],
    config: { region: 'us-east-1' },
  });
  const none = { data: [], warning: 'AWS credentials not configured' };
  expect(await api('/api/models')).toMatchObject(none);
  expect(metadata.asked.length).toBeGreaterThan(0);
  expect(connection.type).toBe('bedrock');

  // Then it knows there are none: opening more pages does not ask again.
  const asked = await until(async () => {
    const before = metadata.asked.length;
    await new Promise((done) => setTimeout(done, 2_000));
    return metadata.asked.length === before ? before : undefined;
  }, 'the questions about the new connection');
  expect(await api('/api/models')).toMatchObject(none);
  expect(await api('/api/models/capabilities')).toMatchObject(none);
  expect(metadata.asked.length).toBe(asked);
}, 300_000);
