/**
 * An update brings its own service launcher (`replaceServiceLauncher`), and
 * the file that the service's unit names picks among them. The picks are real
 * processes, run the way the service manager runs them.
 */
import { spawnSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  installServiceLauncher,
  proveServiceLauncher,
  replaceServiceLauncher,
} from '../../packages/cli/src/commands/service-launcher-link.js';
import { trackTempDirs } from '../../src-server/__test-utils__/temp-dirs.js';

const makeTempDir = trackTempDirs();
const SELECT = resolve(
  import.meta.dirname,
  '../../packaging/portable-server/bin/station-launcher-select.mjs',
);
let root = '';
let runtime = '';

/** A launcher in the shape of ours: it runs only as the program called. */
const launcher = (says: string, code = 0) => `
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
export function recordServiceActiveVersion() { return ${JSON.stringify(says)}; }
if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  console.log(${JSON.stringify(says)}, process.argv.slice(2).join(' '), process.env.STATION_SERVICE_LAUNCHER_FILE ?? 'none');
  process.exitCode = ${code};
}
`;
function version(name: string, text: string): string {
  const dir = join(root, 'versions', name);
  mkdirSync(join(dir, 'bin'), { recursive: true });
  copyFileSync(SELECT, join(dir, 'bin', 'station-launcher-select.mjs'));
  writeFileSync(join(dir, 'bin', 'station-launcher.mjs'), text);
  return dir;
}
/** As the unit runs it. */
function start(...args: string[]) {
  const { stdout, stderr, status } = spawnSync(
    process.execPath,
    [
      join(runtime, 'station-launcher.mjs'),
      ...(args.length ? args : ['service', 'run']),
    ],
    { encoding: 'utf8', windowsHide: true },
  );
  return { said: stdout.trim(), stderr, status };
}
const choice = () =>
  JSON.parse(readFileSync(join(runtime, 'station-launcher.json'), 'utf8'));
/** What `service run` does once Station serves under the launcher that ran. */
const serve = () =>
  proveServiceLauncher(root, {
    STATION_SERVICE_LAUNCHER_FILE: start().said.split(' ').at(-1),
  });

beforeEach(() => {
  root = makeTempDir('service-launcher-select-');
  runtime = join(root, 'runtime');
  mkdirSync(runtime);
  // Any launcher from before: it is the entry itself.
  writeFileSync(join(runtime, 'station-launcher.mjs'), launcher('first'));
});

describe('the launcher an update brings', () => {
  it('runs from the next start, with the arguments and in the place of the one before', () => {
    expect(start().said).toBe('first service run none');
    replaceServiceLauncher(root, version('2', launcher('second')));
    expect(start().said).toMatch(
      /^second service run station-launcher-[0-9a-f]{16}\.mjs$/,
    );
  });

  it('stays once a Station has served under it, and the next one follows it', () => {
    replaceServiceLauncher(root, version('2', launcher('second')));
    serve();
    for (let i = 0; i < 4; i += 1) expect(start().said).toMatch(/^second /);
    replaceServiceLauncher(root, version('3', launcher('third', 1)));
    expect(start()).toMatchObject({ status: 1 });
    expect(start()).toMatchObject({ status: 1 });
    // Back to the last one that worked, and only these two are kept.
    expect(start().said).toMatch(/^second /);
    expect(
      readdirSync(runtime).filter((name) => /-[0-9a-f]{16}\.mjs$/.test(name)),
    ).toHaveLength(2);
  });

  it('gives way to the one before at once when it cannot be loaded', () => {
    replaceServiceLauncher(root, version('2', 'this is no JavaScript'));
    const { said, stderr, status } = start();
    expect(said).toMatch(/^first service run /);
    expect(stderr).toContain('running the launcher before it');
    expect(status).toBe(0);
  });

  it('is not trusted because of a Station that served under another one', () => {
    replaceServiceLauncher(root, version('2', launcher('second', 1)));
    proveServiceLauncher(root, {});
    expect(choice().proven).toBe(false);
  });

  it('skips one that never worked when the next update comes', () => {
    replaceServiceLauncher(root, version('2', launcher('second', 1)));
    replaceServiceLauncher(root, version('3', launcher('third', 1)));
    start();
    start();
    expect(start().said).toMatch(/^first /);
  });

  it('changes nothing for the same launcher', () => {
    replaceServiceLauncher(root, version('2', launcher('first')));
    expect(existsSync(join(runtime, 'station-launcher.json'))).toBe(false);
    expect(start().said).toBe('first service run none');
  });

  it('is complete after a power cut at any step', () => {
    const next = version('2', launcher('second'));
    replaceServiceLauncher(root, next);
    // Cut before the entry was switched: the first launcher still is it.
    writeFileSync(join(runtime, 'station-launcher.mjs'), launcher('first'));
    expect(start().said).toBe('first service run none');
    writeFileSync(join(runtime, 'station-launcher.json.77.tmp'), '{"sch');
    replaceServiceLauncher(root, next);
    expect(start().said).toMatch(/^second /);
  });

  it('answers the installer, which loads the entry to record a version', () => {
    replaceServiceLauncher(root, version('2', launcher('second')));
    const ask = () =>
      spawnSync(
        process.execPath,
        [
          '--input-type=module',
          '-e',
          `import { pathToFileURL } from 'node:url';
           const { recordServiceActiveVersion } = await import(pathToFileURL(process.env.ENTRY).href);
           console.log(recordServiceActiveVersion());`,
        ],
        {
          encoding: 'utf8',
          env: { ...process.env, ENTRY: join(runtime, 'station-launcher.mjs') },
          windowsHide: true,
        },
      ).stdout.trim();
    expect(ask()).toBe('first');
    serve();
    expect(ask()).toBe('second');
  });

  it('leaves the first launcher its own calls while it still runs', () => {
    replaceServiceLauncher(root, version('2', launcher('second')));
    expect(start('--wait-for-command', '5').said).toMatch(
      /^first --wait-for-command 5 /,
    );
  });

  it('is put in place anew by service install, without a choice', () => {
    replaceServiceLauncher(root, version('2', launcher('second')));
    const fs = { existsSync, mkdirSync, readFileSync, writeFileSync };
    installServiceLauncher(
      {
        ...fs,
        renameSync: (from, to) => copyFileSync(from as string, to as string),
      } as never,
      root,
      version('3', launcher('third')),
      'linux',
    );
    expect(start().said).toBe('third service run none');
  });
});
