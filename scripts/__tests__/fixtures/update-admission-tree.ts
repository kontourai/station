/**
 * The process tree of a trialled update, for service-update-admission.test.ts:
 * launcher -> `service run` -> process supervisor -> server, as a shipped
 * archive runs it, or without the supervisor. Launcher and `service run` are
 * stand-ins that only start the next process; the supervisor, the way the
 * server joins it and the admission check are Station's own.
 *
 *   node <bundle> launcher <spec.json>
 */
import { type SpawnOptions, spawn } from 'node:child_process';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolveOwnProcessIdentity } from '../../../packages/shared/src/process-identity.mjs';
import { assertStationHomeUpdateSettled } from '../../../packages/shared/src/station-home-update-hold.js';
import { parkUnderSupervisor } from '../../../src-server/runtime/bootstrap/supervisor-link.js';

export interface AdmissionTreeSpec {
  home: string;
  lock: string;
  results: string;
  /** `node` arguments of the supervisor, or null for a direct server. */
  supervisor: string[] | null;
  context: string;
  /** The admitted server then opens a shell that starts another one. */
  shell: boolean;
}

const self = fileURLToPath(import.meta.url);
const SPEC = 'STATION_TEST_ADMISSION_SPEC';
const specPath = process.argv[3] ?? process.env[SPEC] ?? '';
const spec: AdmissionTreeSpec = JSON.parse(readFileSync(specPath, 'utf8'));

function start(args: string[], options: SpawnOptions = {}) {
  const child = spawn(process.execPath, args, {
    stdio: ['ignore', 'inherit', 'inherit'],
    windowsHide: true,
    env: { ...process.env, [SPEC]: specPath },
    ...options,
  });
  child.once('exit', (code) => process.exit(code ?? 1));
  process.once('SIGTERM', () => child.kill('SIGTERM'));
}

async function server(label: string): Promise<void> {
  const link = label === 'server' ? await parkUnderSupervisor() : null;
  let result = 'admitted';
  try {
    assertStationHomeUpdateSettled(spec.home, { supervised: link !== null });
  } catch (error) {
    result = (error as { code?: string }).code ?? String(error);
  }
  appendFileSync(spec.results, `${label}: ${result}\n`);
  if (label === 'server' && spec.shell) {
    // `exec` leaves no shell in between: the shortest tree a person can make.
    spawn('sh', ['-c', `exec "${process.execPath}" "${self}" from-shell`], {
      stdio: ['ignore', 'inherit', 'inherit'],
      windowsHide: true,
      env: { ...process.env, [SPEC]: specPath },
    });
  }
  if (label === 'server') setInterval(() => undefined, 60_000);
}

const role = process.argv[2];
if (role === 'launcher') {
  const own = resolveOwnProcessIdentity(process.pid);
  if (own.state !== 'exact') throw new Error('its own start time is unknown');
  writeFileSync(
    spec.lock,
    JSON.stringify({
      pid: process.pid,
      birth: own.identity.start,
      token: 'test',
    }),
  );
  start([self, 'service-run', specPath]);
} else if (role === 'service-run') {
  start(spec.supervisor ?? [self, 'server'], {
    env: {
      ...process.env,
      [SPEC]: specPath,
      STATION_SERVICE_LAUNCHER: spec.context,
    },
  });
} else await server(role === 'from-shell' ? 'from-shell' : 'server');
