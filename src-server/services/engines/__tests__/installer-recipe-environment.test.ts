/**
 * Every install recipe Station can run, against the environment an installer
 * now starts with. The environment is a replacement built from an allow-list,
 * so a recipe that reads a variable outside it, or starts a program this
 * review has not seen, would work in the person's own terminal and fail
 * here. A new recipe lands here first.
 */
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { BUILTIN_ACP_ENGINES } from '../../../providers/llm/builtin-acp-engines.js';
import { NATIVE_ENGINE_INSTALLS } from '../../../providers/llm/native-engine-installs.js';
import { buildInstallerEnvironment } from '../installer-environment.js';

const temp = trackTempDirs();
const PLATFORMS = ['darwin', 'linux', 'win32'] as const;

/** Programs the existing recipes start, each found through `PATH`. */
const REVIEWED_PROGRAMS = new Set([
  'bash',
  'sh',
  'curl',
  'npm',
  'npm.cmd',
  'irm',
  'iex',
  'winget',
  'uv',
  'mktemp',
  'test',
  'rm',
  'exit',
  // PowerShell: runs a downloaded script as a block, so it can take a flag.
  '&',
  '[scriptblock]::Create',
  // Asks whether a program is there before bringing it.
  'if',
  'Get-Command',
]);

interface Recipe {
  engine: string;
  platform: (typeof PLATFORMS)[number];
  command: string;
}

function recipes(): Recipe[] {
  const found: Recipe[] = [];
  const sources: Array<{
    id: string;
    install?: Partial<
      Record<(typeof PLATFORMS)[number], { command?: string } | undefined>
    >;
  }> = [
    ...BUILTIN_ACP_ENGINES.map((entry) => ({
      id: entry.id,
      install: entry.install,
    })),
    ...NATIVE_ENGINE_INSTALLS.map((entry) => ({
      id: entry.id,
      install: entry.install,
    })),
  ];
  for (const source of sources)
    for (const platform of PLATFORMS) {
      const command = source.install?.[platform]?.command;
      if (command) found.push({ engine: source.id, platform, command });
    }
  return found;
}

/** The variables a command text reads, in each shell's own spelling. */
function variablesRead(command: string, platform: Recipe['platform']) {
  const names = new Set<string>();
  if (platform === 'win32') {
    for (const match of command.matchAll(/\$env:([A-Za-z_][A-Za-z0-9_]*)/g))
      names.add(match[1]);
    for (const match of command.matchAll(/%([A-Za-z_][A-Za-z0-9_()]*)%/g))
      names.add(match[1]);
  } else {
    for (const match of command.matchAll(/\$\{?([A-Za-z_][A-Za-z0-9_]*)\}?/g))
      names.add(match[1]);
  }
  return names;
}

/** The programs a command text starts. */
function programsStarted(command: string) {
  const programs = new Set<string>();
  const stripped = command
    .replace(/\$\([^)]*\)/g, '')
    // PowerShell's blocks and its `!`.
    .replace(/[{}!]/g, ' ');
  for (const part of stripped.split(/\||&&|;|\(|\)/)) {
    const word = part
      .trim()
      .split(/\s+/)[0]
      ?.replace(/^['"]|['"]$/g, '');
    if (word && !word.includes('=') && !/^[$-]/.test(word)) programs.add(word);
  }
  return programs;
}

const FULL_SOURCE = {
  PATH: '/usr/bin',
  Path: 'C:\\Windows\\System32',
  HOME: '/home/fixture',
  USER: 'fixture',
  TMPDIR: '/tmp',
  LANG: 'en_US.UTF-8',
  SystemRoot: 'C:\\Windows',
  ComSpec: 'C:\\Windows\\System32\\cmd.exe',
  PATHEXT: '.COM;.EXE;.BAT;.CMD',
  USERPROFILE: 'C:\\Users\\fixture',
  APPDATA: 'C:\\Users\\fixture\\AppData\\Roaming',
  LOCALAPPDATA: 'C:\\Users\\fixture\\AppData\\Local',
  TEMP: 'C:\\Temp',
  TMP: 'C:\\Temp',
};

describe('every install recipe against the installer environment', () => {
  test('there are recipes to check, for the built-in engines and for Claude Code and Codex', () => {
    const engines = new Set(recipes().map((recipe) => recipe.engine));
    expect(engines.has('claude')).toBe(true);
    expect(engines.has('codex')).toBe(true);
    expect(engines.size).toBeGreaterThanOrEqual(19);
  });

  test('no recipe reads a variable the installer environment leaves out', () => {
    const unmet: string[] = [];
    for (const platform of PLATFORMS) {
      const environment = buildInstallerEnvironment({
        platform,
        source: FULL_SOURCE,
        path: platform === 'win32' ? 'C:\\tools' : '/tools',
        configDirectory: join(temp('recipe-env-'), 'engine-install'),
      });
      const have = new Set(
        Object.keys(environment).map((name) =>
          platform === 'win32' ? name.toUpperCase() : name,
        ),
      );
      for (const recipe of recipes().filter((r) => r.platform === platform))
        for (const name of variablesRead(recipe.command, platform)) {
          // `$f`, `$s` and the like are the recipe's own shell variables.
          const own = platform !== 'win32' && /^[a-z]$/.test(name);
          const key = platform === 'win32' ? name.toUpperCase() : name;
          if (!own && !have.has(key)) unmet.push(`${recipe.engine}:${name}`);
        }
    }
    expect(unmet).toEqual([]);
  });

  test('no recipe starts a program the review of the installer environment has not seen', () => {
    const unseen: string[] = [];
    for (const recipe of recipes())
      for (const program of programsStarted(recipe.command))
        if (!REVIEWED_PROGRAMS.has(program))
          unseen.push(`${recipe.engine}/${recipe.platform}:${program}`);
    expect(unseen).toEqual([]);
  });

  test('no recipe needs Homebrew, which many Macs lack and which asks', () => {
    expect(recipes().filter(({ command }) => /\bbrew\b/.test(command))).toEqual(
      [],
    );
  });

  test('no recipe starts one that is known to ask, without its way not to', () => {
    const asks = recipes().filter(
      ({ command }) =>
        /pi\.dev\/install/.test(command) ||
        (/hermes-agent/.test(command) &&
          !/--non-interactive|-NonInteractive/.test(command)) ||
        (/copilot-install/.test(command) &&
          !command.includes('PATH="$HOME/.local/bin:$PATH"')) ||
        (/^winget /.test(command) &&
          !(
            command.includes('--accept-source-agreements') &&
            command.includes('--disable-interactivity')
          )),
    );
    expect(asks).toEqual([]);
  });

  test('the names a recipe needs to find a program and write under the profile are kept', () => {
    const posix = buildInstallerEnvironment({
      platform: 'linux',
      source: FULL_SOURCE,
      path: '/tools',
      configDirectory: join(temp('recipe-env-'), 'engine-install'),
    });
    expect(posix).toMatchObject({
      PATH: '/tools',
      HOME: '/home/fixture',
      TMPDIR: '/tmp',
    });
    const windows = buildInstallerEnvironment({
      platform: 'win32',
      source: FULL_SOURCE,
      path: 'C:\\tools',
      configDirectory: join(temp('recipe-env-'), 'engine-install'),
    });
    expect(windows).toMatchObject({
      Path: 'C:\\tools',
      USERPROFILE: 'C:\\Users\\fixture',
      APPDATA: 'C:\\Users\\fixture\\AppData\\Roaming',
      LOCALAPPDATA: 'C:\\Users\\fixture\\AppData\\Local',
      TEMP: 'C:\\Temp',
      ComSpec: 'C:\\Windows\\System32\\cmd.exe',
      PATHEXT: '.COM;.EXE;.BAT;.CMD',
    });
  });
});
