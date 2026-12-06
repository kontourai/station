/**
 * The Claude Code and Codex install recipes: their text, and what that text
 * exits with when a download fails. Nothing here installs anything: the
 * POSIX wrapper runs in a scratch `sh` against a stub `curl` that never
 * touches the network, and the Windows forms run against a local server, a
 * closed port and a stub `npm.cmd`.
 */
import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { installRecipeForPlatform } from '@kontourai/station-contracts/acp';
import { describe, expect, test } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { classifyInstallFailure } from '../../../services/engines/install-failure.js';
import {
  NATIVE_ENGINE_INSTALLS,
  nativeEngineInstall,
} from '../native-engine-installs.js';

const temp = trackTempDirs();

function recipe(id: string, platform: string) {
  return installRecipeForPlatform(nativeEngineInstall(id)?.install, platform);
}

describe('the recipe text', () => {
  test('Claude Code runs Anthropic’s native installer, safely wrapped on macOS and Linux', () => {
    const posix =
      '(f="$(mktemp)" && curl -fsSL https://claude.ai/install.sh -o "$f" && test -s "$f" && bash "$f"; s=$?; rm -f "$f"; exit $s)';
    expect(recipe('claude', 'darwin')?.command).toBe(posix);
    expect(recipe('claude', 'linux')?.command).toBe(posix);
    expect(recipe('claude', 'win32')).toMatchObject({
      command: 'irm https://claude.ai/install.ps1 | iex',
      note: 'Run in PowerShell.',
    });
    expect(recipe('claude', 'linux')?.docsUrl).toBe(
      'https://code.claude.com/docs/en/setup',
    );
  });

  test('the POSIX wrapper runs in a subshell, so pasting it never closes the person’s terminal', () => {
    const command = recipe('claude', 'linux')?.command ?? '';
    expect(command.startsWith('(') && command.endsWith(')')).toBe(true);
  });

  test('Codex installs with npm, naming the shim on Windows, and says it needs Node.js', () => {
    expect(recipe('codex', 'darwin')).toMatchObject({
      command: 'npm install -g @openai/codex',
      note: 'Needs Node.js.',
    });
    expect(recipe('codex', 'linux')?.command).toBe(
      'npm install -g @openai/codex',
    );
    expect(recipe('codex', 'win32')).toMatchObject({
      command: 'npm.cmd install -g @openai/codex',
      note: 'Run in PowerShell. Needs Node.js.',
    });
    expect(recipe('codex', 'linux')?.docsUrl).toBe(
      'https://github.com/openai/codex',
    );
  });

  test('each engine is named as the person knows it, and checked against its own policy identity', () => {
    expect(
      NATIVE_ENGINE_INSTALLS.map((entry) => [
        entry.id,
        entry.name,
        entry.policyEngine,
      ]),
    ).toEqual([
      ['claude', 'Claude Code', 'claude'],
      ['codex', 'Codex', 'codex'],
    ]);
  });

  test('no recipe pins a version or a registry, as the others do not', () => {
    for (const entry of NATIVE_ENGINE_INSTALLS)
      for (const install of Object.values(entry.install))
        expect(install.command).not.toMatch(/--registry|@\d|@latest/);
  });
});

/** A stub `curl` on a PATH of its own. */
function stubBin(mode: string) {
  const dir = temp('native-install-bin-');
  const bin = join(dir, 'bin');
  mkdirSync(bin);
  const write = (name: string, body: string) => {
    writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`);
    chmodSync(join(bin, name), 0o755);
  };
  // `curl -fsSL <url> -o <file>`: the last argument is the file.
  write(
    'curl',
    `for last; do :; done
case "${mode}" in
  http) exit 22 ;;
  nonet) exit 6 ;;
  refused) exit 7 ;;
  slow) exit 28 ;;
  empty) : > "$last"; exit 0 ;;
  html) printf '<html>captive portal</html>\\n' > "$last"; exit 0 ;;
  exit4) printf 'exit 4\\n' > "$last"; exit 0 ;;
  ok) printf 'echo installed\\n' > "$last"; exit 0 ;;
esac`,
  );
  return bin;
}

function which(name: string): string | undefined {
  const found = spawnSync('sh', ['-c', `command -v ${name}`], {
    encoding: 'utf8',
    windowsHide: true,
  });
  return found.status === 0 ? found.stdout.trim() : undefined;
}

const windows = process.platform === 'win32';
const sh = which('sh');
const coreutils = ['mktemp', 'rm', 'bash', 'sh'].map(
  (name) => [name, which(name)] as [string, string | undefined],
);
const haveTools = Boolean(sh) && coreutils.every(([, path]) => path);

describe.skipIf(!haveTools)(
  'the POSIX wrapper’s exit codes (stub curl, no network)',
  () => {
    /**
     * On macOS and Linux the PATH holds the stub and copies of the tools the
     * wrapper uses, nothing else, so bash can be absent. The shell itself is
     * one of them: `spawnSync('sh')` searches the PATH it is given, so without
     * its own copy the spawn fails and the exit status reads null. Git for Windows'
     * tools need their runtime beside them, so there the stub goes first on the
     * ordinary PATH and "bash absent" is not tested.
     */
    function run(mode: string, withBash = true) {
      const bin = stubBin(mode);
      let path = process.env.PATH ?? '';
      if (!windows) {
        for (const [name, found] of coreutils) {
          if (name === 'bash' && !withBash) continue;
          copyFileSync(found as string, join(bin, name));
        }
        path = bin;
      } else path = bin + delimiter + path;
      const command = recipe('claude', 'linux')?.command ?? '';
      return spawnSync('sh', ['-c', command], {
        env: { PATH: path },
        encoding: 'utf8',
        timeout: 30_000,
        windowsHide: true,
      }).status;
    }

    test.each([
      ['an HTTP error from curl', 'http', 22],
      // What real curl gives with no network (a container with none, a dead
      // resolver), recorded from real installs: 6 can't resolve, 7 refused, 28 timed out.
      ['curl unable to resolve the host (no network)', 'nonet', 6],
      ['curl refused a connection', 'refused', 7],
      ['curl timed out', 'slow', 28],
      ['an empty download', 'empty', 1],
      ['a captive portal’s HTML page', 'html', 2],
      ['a script that exits 4', 'exit4', 4],
      ['a good script', 'ok', 0],
    ])('%s exits %i, never a false success', (_label, mode, expected) => {
      expect(run(mode as string)).toBe(expected);
    });

    test.skipIf(windows)('a missing bash exits 127', () => {
      expect(run('ok', false)).toBe(127);
    });

    test('the pass-through code is the one the classifier reads as no network', () => {
      expect(
        classifyInstallFailure({
          exitCode: run('nonet'),
          output: 'curl: (6) Could not resolve host: claude.ai\n',
        }),
      ).toMatchObject({ kind: 'network', exitCode: 6 });
    });

    test('a missing bash reads as a missing program', () => {
      expect(
        classifyInstallFailure({
          exitCode: 127,
          output: 'sh: 1: bash: not found\n',
        }),
      ).toMatchObject({ kind: 'missing-tool', tool: 'bash' });
    });
  },
);

describe.skipIf(process.platform !== 'win32')(
  'the Windows forms’ exit codes (local server and stub shim, no download)',
  () => {
    // The probe runs in a process of its own: its stand-in server must keep
    // answering while PowerShell runs, which it cannot inside this one.
    // A host whose scanner refuses to create a process for a while measures
    // nothing for that step; the whole probe is then run again.
    const results = (() => {
      if (process.platform !== 'win32') return undefined;
      let last:
        | Record<string, { code: number | null; out: string; refused?: string }>
        | undefined;
      for (let attempt = 0; attempt < 3; attempt += 1) {
        const run = spawnSync(
          process.execPath,
          [
            join(import.meta.dirname, 'fixtures', 'windows-recipe-probe.mjs'),
            JSON.stringify({
              vendorCommand: recipe('claude', 'win32')?.command,
              codexCommand: recipe('codex', 'win32')?.command,
              dir: temp('recipe-probe-'),
            }),
          ],
          { encoding: 'utf8', timeout: 300_000, windowsHide: true },
        );
        if (run.status !== 0) continue;
        last = JSON.parse(run.stdout);
        if (!Object.values(last ?? {}).some((entry) => entry.refused)) break;
      }
      return last;
    })();

    test('the probe ran', () => {
      expect(results).toBeDefined();
    });

    test.each([
      ['a closed port', 'closedPort', 1],
      ['an HTTP 500', 'http500', 1],
      ['an empty body', 'empty', 1],
      ['a script that exits 3', 'exit3', 3],
      ['a good script', 'ok', 0],
    ])(
      'the vendor’s form exits non-zero for %s, and passes a script’s own code',
      (_label, key, expected) => {
        // A host that would not start PowerShell measured nothing: that is a
        // failure to measure, not a pass.
        expect(results?.[key as string]?.refused).toBeUndefined();
        expect(results?.[key as string]?.code).toBe(expected);
      },
    );

    test('Codex’s npm.cmd recipe exits non-zero for a failing shim and for a missing one', () => {
      expect(results?.codexShimFails?.refused).toBeUndefined();
      expect(results?.codexShimMissing?.refused).toBeUndefined();
      expect(results?.codexShimFails?.code).not.toBe(0);
      expect(results?.codexShimMissing?.code).not.toBe(0);
      expect(
        classifyInstallFailure({
          exitCode: results?.codexShimMissing?.code ?? null,
          output: results?.codexShimMissing?.out ?? '',
        }),
      ).toMatchObject({ kind: 'missing-node', tool: 'npm' });
    });
  },
);
