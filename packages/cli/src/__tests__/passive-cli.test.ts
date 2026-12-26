import { join } from 'node:path';
import { ensureStationHomeSchemaSync } from '@kontourai/station-shared/station-home-schema';
import { beforeAll, describe, expect, it } from 'vitest';
import { spawnSyncBounded } from '../../../../scripts/lib/bounded-capture.mjs';
import { trackTempDirs } from '../../../../src-server/__test-utils__/temp-dirs.js';
import { EnvironmentSecurityService } from '../../../../src-server/services/ssh/environment-security-service.js';

const makeTempDir = trackTempDirs({ lifetime: 'file' });
const scratch = makeTempDir('station-passive-cli-');
const passiveHome = join(scratch, 'instances', 'passive');
const rejectCommands = `data:text/javascript,${encodeURIComponent(`
  import { registerHooks } from 'node:module';
  registerHooks({ load(url, context, next) {
    if (url.endsWith('/packages/cli/src/cli.ts') || url.includes('/src-server/')) {
      throw Error('PASSIVE_COMMAND_GRAPH_LOADED');
    }
    return next(url, context);
  } });
`)}`;

function run(entry: string, args: string[], hook = rejectCommands) {
  return spawnSyncBounded(
    process.execPath,
    [
      ...(entry.endsWith('.ts') ? ['--import', 'tsx/esm'] : []),
      '--import',
      hook,
      entry,
      ...args,
    ],
    {
      windowsHide: true,
      encoding: 'utf8',
      timeout: 30_000,
      env: {
        ...process.env,
        STATION_ROOT: scratch,
        STATION_HOME: passiveHome,
        STATION_INSTANCE_ID: 'perf-passive',
        STATION_SERVER_PORT: '38141',
        STATION_UI_PORT: '38000',
      },
    },
  );
}

describe.each(['packages/cli/src/bin.ts', 'scripts/station-cli.ts'])(
  '%s passive startup',
  (entry) => {
    it.each([
      ['--version'],
      ['--help'],
      ['environment', 'access', '--help'],
      ['help', 'stations'],
    ])('answers %j without loading command or server modules', (...args) => {
      const result = run(entry, args);
      expect(result.error).toBeUndefined();
      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout).toContain('station');
      expect(result.stderr).not.toContain('PASSIVE_COMMAND_GRAPH_LOADED');
    });

    it('retains unknown-help failure without loading commands', () => {
      const result = run(entry, ['help', 'unknown-command-sentinel']);
      expect(result.error).toBeUndefined();
      expect(result.status).toBe(1);
      expect(result.stderr).toContain(
        'Unknown command: unknown-command-sentinel',
      );
      expect(result.stderr).not.toContain('PASSIVE_COMMAND_GRAPH_LOADED');
    });

    it('lists Stations without initializing the pairing QR encoder, server stores, SDK client barrel, or unrelated commands', () => {
      const rejectUnused = `data:text/javascript,${encodeURIComponent(`
        import { registerHooks } from 'node:module';
        registerHooks({ load(url, context, next) {
          if (url.includes('/qrcode/')) throw Error('QR_ENCODER_LOADED');
          if (url.includes('/src-server/')) throw Error('SRC_SERVER_LOADED');
          if (url.includes('/packages/sdk/src/client/')) throw Error('SDK_CLIENT_LOADED');
          if (url.includes('/dev/server.ts')) throw Error('DEV_SERVER_LOADED');
          if (url.includes('/commands/lifecycle.ts')) throw Error('LIFECYCLE_LOADED');
          return next(url, context);
        } });
      `)}`;
      const result = run(entry, ['stations', 'list'], rejectUnused);
      expect(result.error).toBeUndefined();
      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout).toContain('No Stations saved.');
      expect(result.stderr).not.toContain('QR_ENCODER_LOADED');
      expect(result.stderr).not.toContain('SRC_SERVER_LOADED');
      expect(result.stderr).not.toContain('SDK_CLIENT_LOADED');
      expect(result.stderr).not.toContain('DEV_SERVER_LOADED');
      expect(result.stderr).not.toContain('LIFECYCLE_LOADED');
    });

    it('still rejects invalid STATION_REQUEST_TIMEOUT_MS on deferred local commands', () => {
      const result = spawnSyncBounded(
        process.execPath,
        [
          ...(entry.endsWith('.ts') ? ['--import', 'tsx/esm'] : []),
          entry,
          'stations',
          'list',
        ],
        {
          windowsHide: true,
          encoding: 'utf8',
          timeout: 30_000,
          env: {
            ...process.env,
            STATION_ROOT: scratch,
            STATION_HOME: passiveHome,
            STATION_REQUEST_TIMEOUT_MS: 'not-a-number',
          },
        },
      );
      expect(result.status).toBe(1);
      expect(result.stderr).toContain('STATION_REQUEST_TIMEOUT_MS');
    });

    it('actually reaches the command graph for a non-passive invocation', () => {
      const result = run(entry, ['stations', '--json']);
      expect(result.error).toBeUndefined();
      expect(result.status).toBe(1);
      expect(result.stderr).toContain('PASSIVE_COMMAND_GRAPH_LOADED');
    });
  },
);

// Use the published build owner, not a second esbuild configuration.
describe('built CLI passive startup', () => {
  const entry = 'packages/cli/dist/station.mjs';
  beforeAll(() => {
    const built = spawnSyncBounded(
      process.execPath,
      ['packages/cli/esbuild.config.mjs'],
      {
        windowsHide: true,
        encoding: 'utf8',
        timeout: 120_000,
      },
    );
    expect(built.error).toBeUndefined();
    expect(built.status, built.stderr).toBe(0);
  }, 120_000);

  it.each([
    ['--version'],
    ['--help'],
    ['environment', 'access', '--help'],
    ['help', 'stations'],
  ])('answers %j as a Node bundle without tsx', (...args) => {
    const result = run(entry, args);
    expect(result.error).toBeUndefined();
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain('station');
  });
  it('preserves unknown-help failure in the built CLI', () => {
    const result = run(entry, ['help', 'unknown-command-sentinel']);
    expect(result.error).toBeUndefined();
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      'Unknown command: unknown-command-sentinel',
    );
  });
});

describe('published entry error reporting', () => {
  it.each(['versionText', 'usageText'])(
    'reports a thrown %s error through reportCliError',
    (name) => {
      const hook = `data:text/javascript,${encodeURIComponent(`
      import { registerHooks } from 'node:module';
      registerHooks({ load(url, context, next) {
        const result = next(url, context);
        if (url.endsWith('/commands/version.ts') || url.endsWith('/help.ts')) {
          return { ...result, source: String(result.source).replace(/(function ${name}\\([^)]*\\)[^{]*\\{)/, '$1 throw new Error("PASSIVE_FAILURE_SENTINEL");') };
        }
        return result;
      } });
    `)}`;
      const result = run(
        'packages/cli/src/bin.ts',
        [name === 'versionText' ? '--version' : '--help'],
        hook,
      );
      expect(result.error).toBeUndefined();
      expect(result.status).toBe(1);
      expect(result.stderr.trim()).toBe('Error: PASSIVE_FAILURE_SENTINEL');
    },
  );
});

describe('deferred command modules', () => {
  const allow = 'data:text/javascript,';

  // The verb loads its module on demand, so a helper left unimported there
  // fails only when the verb runs.
  it('parses a spaced environment flag', async () => {
    // A local address is only tried by a Station that has started once.
    ensureStationHomeSchemaSync(passiveHome);
    await new EnvironmentSecurityService({ homeDir: passiveHome }).initialize();
    const listed = run(
      'scripts/station-cli.ts',
      ['environment', 'access', 'list', '--api-base', 'http://127.0.0.1:9'],
      allow,
    );
    expect(listed.stderr).toContain('http://127.0.0.1:9');
    expect(listed.stderr).not.toMatch(/is not defined|is not a function/);
  });

  it.skipIf(process.platform === 'win32')(
    "puts the project's tools on PATH for commands the launcher starts",
    () => {
      const node = join(process.execPath, '..');
      const result = spawnSyncBounded('./station', ['doctor', '--json'], {
        encoding: 'utf8',
        timeout: 60_000,
        env: {
          ...process.env,
          PATH: `${node}:/usr/bin:/bin`,
          HOME: scratch,
          STATION_HOME: join(scratch, 'doctor'),
        },
      });
      expect(result.error).toBeUndefined();
      expect(result.stderr).not.toContain('tsx: command not found');
      const { checks } = JSON.parse(result.stdout).report;
      expect(
        checks.find(({ label }: { label: string }) => label === 'tsx'),
      ).toMatchObject({ status: 'pass' });
    },
  );
});
