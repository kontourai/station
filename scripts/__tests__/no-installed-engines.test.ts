/**
 * No test starts a real engine program because one is installed. The common
 * start of a run hides them; this checks that it does, that a real one is used
 * only when a setting names it, and that no test looks for one another way.
 */
import {
  existsSync,
  readdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, test } from 'vitest';
import {
  REAL_ENGINE_SETTINGS,
  realCodex,
  realOpenCode1,
  realOpenCode2,
} from '../../src-server/__test-utils__/real-engine-program.js';
import { trackTempDirs } from '../../src-server/__test-utils__/temp-dirs.js';
import { hideInstalledEngines } from '../../vitest.global-setup.js';
import { execFileSyncBounded } from '../lib/bounded-capture.mjs';
import { HOST_ENGINE_PROGRAMS } from '../lib/e2e-host-engines.mjs';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const HELPER = 'src-server/__test-utils__/real-engine-program.ts';
const makeTempDir = trackTempDirs();

/** These look by an engine's name, in folders and shells they make up. */
const MADE_UP_PROGRAMS = [
  'src-server/providers/auth/__tests__/cli-auth-find-binary.test.ts',
  'src-server/providers/auth/__tests__/cli-auth-login-path.test.ts',
  'src-server/runtime/bootstrap/__tests__/native-engine-adoption.path-resolution.process.test.ts',
];

/** Run by hand with a real program, which their setting names. */
const BY_HAND = new Map([
  [
    'src-server/providers/__tests__/fixtures/capture-claude-task-fixtures.mjs',
    'process.env.STATION_TEST_CLAUDE_BINARY',
  ],
  [
    'tests/portable-receiver-live-proof.spec.ts',
    'process.env.STATION_TEST_MUSE_BINARY',
  ],
]);

const ENGINE = `(?:${HOST_ENGINE_PROGRAMS.join('|')})(?:\\.(?:exe|cmd|bat|ps1|com))?`;
const LOOKS_FOR_ONE = [
  // Station's own search.
  new RegExp(`\\bfindCliBinary(?:Async)?\\(\\s*['"\`]${ENGINE}['"\`]`, 'i'),
  // A bare name or a literal path to an installed program.
  new RegExp(
    `\\b(?:spawn|spawnSync|exec|execSync|execFile|execFileSync|runCliCommand|promisify\\(exec(?:File)?\\))(?:Bounded)?\\(\\s*['"\`](?:[^'"\`\\n]*[/\\\\])?${ENGINE}['"\`\\s]`,
    'i',
  ),
  // Asked of a shell, as a command and not as an English sentence.
  new RegExp(`(?:command -v|['"\`](?:which|where(?:\\.exe)?)) +${ENGINE}\\b`),
  new RegExp(
    `['"\`](?:which|where(?:\\.exe)?)['"\`],\\s*\\[\\s*['"\`]${ENGINE}\\b`,
  ),
  // The setting, past the helper that gives the program an empty home.
  /process\.env(?:\.|\[['"`])STATION_TEST_\w+_BINARY/,
];

function looksForInstalledEngine(source: string): string[] {
  return LOOKS_FOR_ONE.flatMap((pattern) => pattern.exec(source)?.[0] ?? []);
}

const IS_TEST =
  /\.(?:test|spec|e2e)\.[cm]?[jt]sx?$|\/(?:__tests__|__test-utils__|__fixtures__)\/|^tests\//;

describe('a test run on a computer with engines', () => {
  test('sees none of them, and Station looks nowhere else', () => {
    const seen = (process.env.PATH ?? '')
      .split(delimiter)
      .filter((folder) => folder && existsSync(folder))
      .flatMap((folder) =>
        readdirSync(folder)
          .filter((name) =>
            HOST_ENGINE_PROGRAMS.includes(
              name.toLowerCase().replace(/\.(exe|cmd|bat|ps1|com)$/, ''),
            ),
          )
          .map((name) => join(folder, name)),
      );
    expect(seen).toEqual([]);
    expect(process.env.STATION_DISABLE_LOGIN_PATH_RESOLVE).toBe('1');
  });

  test('keeps a PATH without engines exactly as it is', () => {
    const plain = [makeTempDir('a-'), makeTempDir('b-')].join(delimiter);
    const env: NodeJS.ProcessEnv = { PATH: plain };
    hideInstalledEngines(makeTempDir('run-'), env);
    expect(env.PATH).toBe(plain);
  });
});

// Node stands in for a program: it answers `--version` with `v24.…`, which
// reads as an OpenCode after 1.x and as no Codex.
const before = { ...process.env };
const personsHome = homedir();
for (const setting of Object.values(REAL_ENGINE_SETTINGS))
  delete process.env[setting];
const unset = await realCodex();
process.env[REAL_ENGINE_SETTINGS.openCode2] = 'opencode';
const byName = await realOpenCode2().catch((error: Error) => error.message);
for (const setting of Object.values(REAL_ENGINE_SETTINGS))
  process.env[setting] = process.execPath;
const homeWithoutOne = homedir();
const named = await realOpenCode2();
const homeForIt = homedir();
const wrongVersion = await realOpenCode1().catch(
  (error: Error) => error.message,
);
const wrongProgram = await realCodex().catch((error: Error) => error.message);
if (process.platform !== 'win32') {
  const probe = join(
    trackTempDirs({ lifetime: 'file' })('probe-'),
    'fake codex',
  );
  writeFileSync(
    probe,
    [
      '#!/bin/sh',
      'test "$1" = --version && test -z "$CODEX_HOME$OPENCODE_CONFIG$OPENAI_API_KEY" || exit 1',
      'test "$USER" = station-test && test "$HOME" = "$USERPROFILE" || exit 2',
      'pwd -P > "$HOME/probe-cwd"',
      'echo codex-cli 1.2.3',
    ].join('\n'),
    { mode: 0o755 },
  );
  process.env[REAL_ENGINE_SETTINGS.codex] = probe;
  process.env.CODEX_HOME = 'fixture';
  process.env.OPENCODE_CONFIG = 'fixture';
  process.env.OPENAI_API_KEY = 'fixture';
  const result = await realCodex();
  const home = homedir();
  test('the version process starts inside its own home without inherited configuration', () => {
    expect(result).toEqual({ binary: probe, version: '1.2.3' });
    expect(home).not.toBe(personsHome);
    expect(readFileSync(join(home, 'probe-cwd'), 'utf8').trim()).toBe(
      realpathSync(home),
    );
  });
}
for (const setting of Object.values(REAL_ENGINE_SETTINGS))
  if (before[setting] === undefined) delete process.env[setting];
  else process.env[setting] = before[setting];

describe('a real engine program', () => {
  test('is skipped without its setting, with the reason', () => {
    expect(unset).toEqual({
      skip: 'STATION_TEST_CODEX_BINARY names no program',
    });
    expect(homeWithoutOne).toBe(personsHome);
  });

  test('is the one the setting names, and gets an empty home', () => {
    expect(named).toEqual({
      binary: process.execPath,
      version: process.version.slice(1),
    });
    expect(homeForIt).not.toBe(personsHome);
    expect(readdirSync(homeForIt)).toEqual([]);
  });

  test('is an error, not a skip, when the setting names no usable one', () => {
    expect(byName).toMatch(/needs the program's full path, not opencode/);
    expect(wrongVersion).toMatch(/OPENCODE_1_BINARY names a program/);
    expect(wrongProgram).toMatch(/CODEX_BINARY names a program/);
  });
});

describe('tests and their helpers', () => {
  const files = execFileSyncBounded(
    'git',
    ['ls-files', '-z', '--cached', '--others', '--exclude-standard'],
    {
      cwd: ROOT,
      encoding: 'utf8',
      windowsHide: true,
    },
  )
    .split('\0')
    .filter((file) => /\.[cm]?[jt]sx?$/.test(file) && IS_TEST.test(file))
    .filter((file) => existsSync(join(ROOT, file)));

  test('look for no installed engine', () => {
    expect(files.length).toBeGreaterThan(1_000);
    const found = files
      .filter(
        (file) =>
          file !== HELPER &&
          file !== 'scripts/__tests__/no-installed-engines.test.ts' &&
          !MADE_UP_PROGRAMS.includes(file),
      )
      .flatMap((file) => {
        const source = readFileSync(join(ROOT, file), 'utf8');
        const allowed = BY_HAND.get(file);
        return looksForInstalledEngine(
          allowed ? source.replace(allowed, '') : source,
        ).map((use) => `${file}: ${use}`);
      });
    expect(
      found,
      `A test that means a real engine asks ${HELPER} for it; one with a made-up program is named in MADE_UP_PROGRAMS.`,
    ).toEqual([]);
    // It reads every test there is, which takes a slow Windows disk longer.
  }, 120_000);

  test('that make up their programs still do so by these names', () => {
    for (const file of MADE_UP_PROGRAMS)
      expect(
        looksForInstalledEngine(readFileSync(join(ROOT, file), 'utf8')),
        file,
      ).not.toEqual([]);
  });

  test.each([
    `await findCliBinaryAsync('codex')`,
    `findCliBinary("claude")`,
    `spawnSync('opencode', ['--version'])`,
    `execFileSyncBounded('/usr/local/bin/claude', ['--version'])`,
    `execFile('Codex.EXE', ['--version'])`,
    'execSync(`kiro-cli --version`)',
    `promisify(execFile)('goose', [])`,
    `spawnSync('sh', ['-c', 'command -v gemini'])`,
    `execFileSync('which', ['cursor-agent'])`,
    'const binary = process.env.STATION_TEST_CODEX_BINARY;',
  ])('are caught: %s', (source) => {
    expect(looksForInstalledEngine(source)).not.toEqual([]);
  });

  test.each([
    `findCliBinary('missing-tool')`,
    `spawnSync(process.execPath, ['codex'])`,
    '// the folder which codex reads',
    `spawn('git', ['clone'])`,
  ])('are left alone: %s', (source) => {
    expect(looksForInstalledEngine(source)).toEqual([]);
  });
});
