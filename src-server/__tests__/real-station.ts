// The source Station as its own process: private home, ephemeral port, no real
// engine in reach. The caller's `cleanups` end it.
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { expect, vi } from 'vitest';
import { localLabEnvironment } from '../../scripts/lib/local-collaboration-process.mjs';
import {
  captureOwnedProcessOutput,
  executeOwnedCommand,
  terminateSuiteExecution,
  waitForSuiteSettlement,
} from '../../scripts/lib/owned-process.mjs';

const repo = resolve(import.meta.dirname, '../..');

export async function startRealStation(
  root: string,
  cleanups: Array<() => Promise<void>>,
) {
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
  await vi
    .waitFor(() => expect(port || exited).toBeTruthy(), { timeout: 120000 })
    .catch(() => {});
  if (!port) {
    const { stdout, stderr } = output.finish();
    throw new Error(
      `Station ${exited ? 'ended' : 'did not answer'} while starting.\n${`${stdout.text}\n${stderr.text}`.slice(-4000)}`,
    );
  }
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
  const request = (
    path: string,
    body?: unknown,
    method = body ? 'POST' : 'GET',
  ) =>
    fetch(base + path, {
      method,
      headers: {
        Authorization: `Bearer ${credential}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    });
  async function api<T = unknown>(
    path: string,
    body?: unknown,
    method = body ? 'POST' : 'GET',
  ): Promise<T> {
    const res = await request(path, body, method);
    const text = await res.text();
    expect(res.ok, `${path} ${res.status} ${text.slice(0, 500)}`).toBe(true);
    return JSON.parse(text).data;
  }
  return {
    api,
    request,
    stop: async () => {
      await stop();
      cleanups.pop();
    },
  };
}
