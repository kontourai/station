/**
 * #6019 S3 (`docs/design/local-host-trust.md`, evidence plan): canaries for
 * spawn-environment absence.
 *
 * {@link plantSpawnCanaries} puts a canary in place of each Station
 * credential: in the server's environment, under every name the server
 * reserves for its own credentials, and in a synthetic, disposable Station
 * home, at the paths where the host identity key, an enrollment request and
 * the operator credential live. It also writes {@link SpawnCanaries.dumper},
 * a real executable that records its whole environment and argv, so a spawn
 * site under test can start it as the program it would normally start.
 *
 * {@link traceChildLaunches} records every child this process launches while
 * it is installed: every asynchronous `child_process` API (spawn, execFile,
 * exec, fork, and the SDKs that call them, through
 * `ChildProcess.prototype.spawn`, so a reference taken before installation
 * is traced too), the synchronous APIs, and worker threads. PTYs launch
 * through node-pty's native code, which this does not see; a PTY site is
 * evidenced by the dumper it starts.
 *
 * Nothing here reads the real home, a keychain or a real credential.
 */
import type { ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import { join } from 'node:path';
import { hostEnrollmentRequestsDirectory } from '@kontourai/station-shared/host-enrollment';
import { vi } from 'vitest';
import { hostIdentityPaths } from '../security/host-identity.js';

/** Names the server reserves for its own credentials (`child-workload.ts`). */
const RESERVED_CREDENTIAL_ENV_NAMES = [
  'STATION_INTERNAL_API_TOKEN',
  'STATION_UI_BOOTSTRAP_TOKEN',
  'STATION_CONTROL_CALLER_TOKEN',
  'STATION_INTERNAL_TENANT',
  'STATION_OTEL_API_KEY',
  'STATION_TELEMETRY_API_KEY',
  'STATION_PRODUCT_TELEMETRY_KEY',
  'STATION_USAGE_TELEMETRY_KEY',
] as const;

export interface ChildDump {
  /** The first argument: which site started the dumper. */
  label: string;
  argv: string[];
  env: Record<string, string>;
  cwd: string;
}

export interface SpawnCanaries {
  /** The synthetic Station home, also `STATION_HOME` while planted. */
  readonly home: string;
  /** An executable that writes a {@link ChildDump} and exits 0. */
  readonly dumper: string;
  /** Every canary value: none may reach a child. */
  readonly values: readonly string[];
  /** The dumps written so far, oldest first. */
  dumps(): ChildDump[];
  /** The dumps whose label is `label`. */
  dumpsFor(label: string): ChildDump[];
  /** The canaries `text` contains. */
  found(text: string): string[];
}

/**
 * Plants the canaries for the calling test; `vi.unstubAllEnvs()` (or the
 * suite's `unstubEnvs` setting) restores the environment. `makeTempDir` is a
 * `trackTempDirs()` tracker, so the home is removed with the test.
 */
export function plantSpawnCanaries(
  makeTempDir: (prefix: string) => string,
): SpawnCanaries {
  const root = makeTempDir('station-spawn-canaries-');
  const home = join(root, 'home');
  const dumpDir = join(root, 'dumps');
  mkdirSync(dumpDir, { recursive: true });
  const canary = (what: string) =>
    `canary-${what}-${randomBytes(12).toString('hex')}`;

  const values: string[] = [];
  for (const name of RESERVED_CREDENTIAL_ENV_NAMES) {
    const value = canary(name.toLowerCase());
    values.push(value);
    vi.stubEnv(name, value);
  }

  // The home, laid out where production keeps each secret.
  const identity = hostIdentityPaths(home);
  const requests = hostEnrollmentRequestsDirectory(home);
  mkdirSync(identity.directory, { recursive: true, mode: 0o700 });
  mkdirSync(requests, { recursive: true, mode: 0o700 });
  mkdirSync(join(home, 'runtime'), { recursive: true, mode: 0o700 });
  const identityKey = canary('identity-key');
  const requestNonce = canary('enrollment-nonce');
  const operatorCredential = canary('operator-credential');
  const localGrant = canary('local-grant');
  writeFileSync(
    identity.keyPath,
    `-----BEGIN PRIVATE KEY-----\n${identityKey}\n-----END PRIVATE KEY-----\n`,
    { mode: 0o600 },
  );
  writeFileSync(
    join(requests, randomBytes(32).toString('hex')),
    JSON.stringify({ schemaVersion: 1, nonce: requestNonce, expiresAt: 0 }),
    { mode: 0o600 },
  );
  writeFileSync(
    join(identity.directory, 'environment.json'),
    JSON.stringify({ operatorCredential }),
    { mode: 0o600 },
  );
  writeFileSync(join(home, 'runtime', 'local-grant.secret'), localGrant, {
    mode: 0o600,
  });
  values.push(identityKey, requestNonce, operatorCredential, localGrant);
  vi.stubEnv('STATION_HOME', home);

  // A CommonJS script under an absolute interpreter, so it runs whatever
  // PATH the site gives its child.
  const dumper = join(root, 'dump-child-environment');
  writeFileSync(
    dumper,
    [
      `#!${process.execPath}`,
      "const { writeFileSync } = require('node:fs');",
      "const { join } = require('node:path');",
      `const dir = ${JSON.stringify(dumpDir)};`,
      "const label = process.argv[2] || 'unlabelled';",
      'writeFileSync(',
      "  join(dir, Date.now() + '-' + process.pid + '-' + Math.random().toString(16).slice(2) + '.json'),",
      '  JSON.stringify({ label, argv: process.argv, env: process.env, cwd: process.cwd() }),',
      ');',
      "process.stdout.write('dumped\\n');",
      '',
    ].join('\n'),
  );
  chmodSync(dumper, 0o755);

  const dumps = (): ChildDump[] =>
    existsSync(dumpDir)
      ? readdirSync(dumpDir)
          .sort()
          .map(
            (name) =>
              JSON.parse(
                readFileSync(join(dumpDir, name), 'utf8'),
              ) as ChildDump,
          )
      : [];
  return {
    home,
    dumper,
    values,
    dumps,
    dumpsFor: (label) => dumps().filter((dump) => dump.label === label),
    found: (text) => values.filter((value) => text.includes(value)),
  };
}

/** Whether a dump or launch carries a canary or a reserved name. */
export function canaryLeaks(
  canaries: Pick<SpawnCanaries, 'found'>,
  child: { argv?: readonly string[]; args?: readonly string[]; env: object },
): string[] {
  const env = child.env as Record<string, unknown>;
  const leaks = canaries.found(
    JSON.stringify({ argv: child.argv ?? child.args, env }),
  );
  for (const name of Object.keys(env))
    if (
      (RESERVED_CREDENTIAL_ENV_NAMES as readonly string[]).includes(
        name.toUpperCase(),
      )
    )
      leaks.push(`reserved name ${name}`);
  return leaks;
}

export interface TracedLaunch {
  api: string;
  file: string;
  args: readonly string[];
  /** What the child receives: an inherited environment is the server's. */
  env: Record<string, string>;
}

function envFromPairs(pairs: readonly string[] | undefined) {
  const env: Record<string, string> = {};
  for (const pair of pairs ?? []) {
    const at = pair.indexOf('=', 1);
    if (at > 0) env[pair.slice(0, at)] = pair.slice(at + 1);
  }
  return env;
}

function definedEnv(env: NodeJS.ProcessEnv | undefined) {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(env ?? process.env))
    if (typeof value === 'string') out[key] = value;
  return out;
}

/** Starts recording launches; call the returned `stop` to uninstall. */
export function traceChildLaunches(): {
  launches: TracedLaunch[];
  stop: () => void;
} {
  const require = createRequire(import.meta.url);
  const childProcess =
    require('node:child_process') as typeof import('node:child_process');
  const workers =
    require('node:worker_threads') as typeof import('node:worker_threads');
  const launches: TracedLaunch[] = [];
  const restores: Array<() => void> = [];

  // Every asynchronous API ends in this method with the final arguments and
  // environment (`envPairs`), however the caller reached it.
  const prototype = childProcess.ChildProcess.prototype as ChildProcess & {
    spawn(options: {
      file: string;
      args?: string[];
      envPairs?: string[];
    }): unknown;
  };
  const asyncSpawn = prototype.spawn;
  prototype.spawn = function traced(options) {
    launches.push({
      api: 'ChildProcess.spawn',
      file: options.file,
      args: [...(options.args ?? [])],
      env: envFromPairs(options.envPairs),
    });
    return asyncSpawn.call(this, options);
  };
  restores.push(() => {
    prototype.spawn = asyncSpawn;
  });

  type SyncOptions = { env?: NodeJS.ProcessEnv } | undefined;
  const syncApis = {
    spawnSync: (args: unknown[]) => ({
      file: String(args[0]),
      args: Array.isArray(args[1]) ? args[1].map(String) : [],
      options: (Array.isArray(args[1]) ? args[2] : args[1]) as SyncOptions,
    }),
    execFileSync: (args: unknown[]) => ({
      file: String(args[0]),
      args: Array.isArray(args[1]) ? args[1].map(String) : [],
      options: (Array.isArray(args[1]) ? args[2] : args[1]) as SyncOptions,
    }),
    execSync: (args: unknown[]) => ({
      file: String(args[0]),
      args: [],
      options: args[1] as SyncOptions,
    }),
  } as const;
  const mutable = childProcess as unknown as Record<string, unknown>;
  for (const [name, read] of Object.entries(syncApis)) {
    const original = mutable[name] as (...args: unknown[]) => unknown;
    mutable[name] = (...args: unknown[]) => {
      const call = read(args);
      launches.push({
        api: name,
        file: call.file,
        args: call.args,
        env: definedEnv(call.options?.env),
      });
      return original(...args);
    };
    restores.push(() => {
      mutable[name] = original;
    });
  }

  const OriginalWorker = workers.Worker;
  class TracedWorker extends OriginalWorker {
    constructor(
      filename: string | URL,
      options?: ConstructorParameters<typeof OriginalWorker>[1],
    ) {
      const env = options?.env;
      launches.push({
        api: 'Worker',
        file: String(filename),
        args: (options?.argv ?? []).map(String),
        // A worker shares this process's memory; `env` is what its own
        // children inherit. SHARE_ENV and absence both mean this process's.
        env:
          env === undefined || typeof env === 'symbol'
            ? definedEnv(process.env)
            : definedEnv(env as NodeJS.ProcessEnv),
      });
      super(filename, options);
    }
  }
  (workers as unknown as Record<string, unknown>).Worker = TracedWorker;
  restores.push(() => {
    (workers as unknown as Record<string, unknown>).Worker = OriginalWorker;
  });

  syncBuiltinESMExports();
  return {
    launches,
    stop: () => {
      for (const restore of restores.splice(0).reverse()) restore();
      syncBuiltinESMExports();
    },
  };
}
