/**
 * The real engine program a process test may run: the one a setting names, by
 * its full path, and never one that is only installed on the computer. Those
 * belong to a person, with their settings and their sign-in. The common start
 * of every test run hides them (`hideInstalledEngines`), and a scan keeps tests
 * from looking for them another way (`no-installed-engines.test.ts`).
 *
 * Without the setting a test skips loudly, with the reason in its title. A
 * setting that names something unusable is an error: nothing was tested.
 *
 * The program gets an empty home, from the question for its version on, until
 * the test file ends.
 */
import { execFile } from 'node:child_process';
import { isAbsolute, join } from 'node:path';
import { promisify } from 'node:util';
import { afterAll } from 'vitest';
import {
  openCodeServesNatively,
  parseOpenCodeVersion,
} from '../providers/adapters/opencode-version-probe.js';
import { trackTempDirs } from './temp-dirs.js';

export const REAL_ENGINE_SETTINGS = {
  codex: 'STATION_TEST_CODEX_BINARY',
  /** OpenCode 1.x (npm `opencode-ai`) and 2.x are different engines here. */
  openCode1: 'STATION_TEST_OPENCODE_1_BINARY',
  openCode2: 'STATION_TEST_OPENCODE_2_BINARY',
} as const;

export type RealEngineProgram =
  | { readonly binary: string; readonly version: string; readonly skip?: never }
  | {
      readonly skip: string;
      readonly binary?: never;
      readonly version?: never;
    };

const HOME_VARIABLES = [
  'HOME',
  'USERPROFILE',
  'XDG_CONFIG_HOME',
  'XDG_DATA_HOME',
  'XDG_STATE_HOME',
  'XDG_CACHE_HOME',
  'APPDATA',
  'LOCALAPPDATA',
  'CODEX_HOME',
  'CODEX_API_KEY',
  'OPENAI_API_KEY',
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'OPENCODE_CONFIG',
  'OPENCODE_CONFIG_DIR',
  'OPENCODE_CONFIG_CONTENT',
  'OPENCODE_AUTH_CONTENT',
  'USER',
  'LOGNAME',
];

/** An empty home for this test file and everything it starts. */
function giveEmptyHome(): string {
  const before = HOME_VARIABLES.map(
    (name) => [name, process.env[name]] as const,
  );
  const home = trackTempDirs({ lifetime: 'file' })('real-engine-home-');
  for (const name of HOME_VARIABLES) delete process.env[name];
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  process.env.USER = 'station-test';
  process.env.LOGNAME = 'station-test';
  if (process.platform === 'win32') {
    process.env.APPDATA = join(home, 'Roaming');
    process.env.LOCALAPPDATA = join(home, 'Local');
  }
  afterAll(() => {
    for (const [name, value] of before)
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
  });
  return home;
}

async function realEngineProgram(
  engine: keyof typeof REAL_ENGINE_SETTINGS,
  accepts: (firstLine: string) => string | undefined,
): Promise<RealEngineProgram> {
  const setting = REAL_ENGINE_SETTINGS[engine];
  const binary = process.env[setting];
  if (!binary) return { skip: `${setting} names no program` };
  if (!isAbsolute(binary))
    throw new Error(`${setting} needs the program's full path, not ${binary}`);
  const home = giveEmptyHome();
  const { stdout } = await promisify(execFile)(binary, ['--version'], {
    cwd: home,
    env: {
      PATH: process.env.PATH,
      SystemRoot: process.env.SystemRoot,
      HOME: home,
      USERPROFILE: home,
      USER: process.env.USER,
      LOGNAME: process.env.LOGNAME,
      APPDATA: process.env.APPDATA,
      LOCALAPPDATA: process.env.LOCALAPPDATA,
      OPENCODE_DISABLE_AUTOUPDATE: '1',
    },
    encoding: 'utf8',
    timeout: 10_000,
    killSignal: 'SIGKILL',
    windowsHide: true,
  });
  const version = accepts(stdout);
  if (!version)
    throw new Error(
      `${setting} names a program this test is not for: ${stdout.trim().slice(0, 200)}`,
    );
  return { binary, version };
}

export const realCodex = () =>
  realEngineProgram(
    'codex',
    (output) => /^codex(?:-cli)?\s+(\S+)/.exec(output.trim())?.[1],
  );

const openCode = (native: boolean) => (output: string) => {
  const version = parseOpenCodeVersion(output);
  return version && openCodeServesNatively(version) === native
    ? version.text
    : undefined;
};

export const realOpenCode1 = () =>
  realEngineProgram('openCode1', openCode(false));

export const realOpenCode2 = () =>
  realEngineProgram('openCode2', openCode(true));

/** Say loudly, once per file, that a probe did not run. */
export function warnSkipped(probe: string, found: RealEngineProgram): void {
  if (found.skip)
    console.warn(`ENFORCEMENT UNVERIFIED (${probe}): ${found.skip}.`);
}
