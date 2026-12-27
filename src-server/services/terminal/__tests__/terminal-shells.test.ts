import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { NodePtyAdapter } from '../../../adapters/node-pty-adapter.js';
import { InProcessShellHost, shellCandidates } from '../shell-host.js';
import {
  defaultTerminalShell,
  resolveTerminalShellCandidates,
} from '../terminal-shells.js';

describe('resolveTerminalShellCandidates', () => {
  test('prefers configured and env shells before posix fallbacks', () => {
    expect(
      resolveTerminalShellCandidates({
        configuredShell: '/custom/shell',
        platform: 'linux',
        env: { SHELL: '/env/shell' },
      }),
    ).toEqual([
      { shell: '/custom/shell' },
      { shell: '/env/shell' },
      { shell: '/bin/zsh', args: ['-o', 'nopromptsp'] },
      { shell: '/bin/bash' },
      { shell: '/bin/sh' },
    ]);
  });

  test('adds windows fallbacks after configured shells', () => {
    expect(
      resolveTerminalShellCandidates({
        configuredShell: 'configured.exe',
        platform: 'win32',
        env: {
          SHELL: 'shell.exe',
          COMSPEC: 'comspec.exe',
        },
      }),
    ).toEqual([
      { shell: 'configured.exe' },
      { shell: 'shell.exe' },
      { shell: 'comspec.exe' },
      { shell: 'C:\\Program Files\\Git\\bin\\bash.exe' },
      { shell: 'C:\\Program Files (x86)\\Git\\bin\\bash.exe' },
      { shell: 'C:\\cygwin64\\bin\\bash.exe' },
      { shell: 'C:\\cygwin\\bin\\bash.exe' },
      { shell: 'powershell.exe' },
      { shell: 'cmd.exe' },
    ]);
  });
});

/**
 * #1582 D9: the Settings "Terminal shell" input rendered blank with no hint.
 * The hint has to be derived from the resolver a spawn actually walks — a
 * hard-coded `/bin/zsh` is wrong on any host whose `SHELL` differs and on
 * every Windows one — and it must not claim the environment supplied a value
 * the environment did not.
 */
describe('defaultTerminalShell', () => {
  test('reports the environment shell, attributed to the environment', () => {
    expect(
      defaultTerminalShell({
        platform: 'darwin',
        env: { SHELL: '/opt/homebrew/bin/fish' },
      }),
    ).toEqual({ shell: '/opt/homebrew/bin/fish', source: 'env' });
  });

  test('falls back to the platform default and does not call it environment-set', () => {
    expect(defaultTerminalShell({ platform: 'darwin', env: {} })).toEqual({
      shell: '/bin/zsh',
      source: 'platform-fallback',
    });
    expect(defaultTerminalShell({ platform: 'linux', env: {} })).toEqual({
      shell: '/bin/zsh',
      source: 'platform-fallback',
    });
  });

  test('reports COMSPEC on Windows, attributed to the environment', () => {
    expect(
      defaultTerminalShell({
        platform: 'win32',
        env: { COMSPEC: 'C:\\Windows\\system32\\cmd.exe' },
      }),
    ).toEqual({
      shell: 'C:\\Windows\\system32\\cmd.exe',
      source: 'env',
    });
  });

  test('ignores a configured shell — this is the default, not the current value', () => {
    // The setting's own value is what the input renders; the placeholder must
    // answer "what happens if I leave this empty", so the configured shell
    // must not leak into it.
    const configured = resolveTerminalShellCandidates({
      configuredShell: '/usr/bin/nu',
      platform: 'darwin',
      env: { SHELL: '/bin/bash' },
    });
    expect(configured[0]).toEqual({ shell: '/usr/bin/nu' });
    expect(
      defaultTerminalShell({ platform: 'darwin', env: { SHELL: '/bin/bash' } }),
    ).toEqual({ shell: '/bin/bash', source: 'env' });
  });
});

const makeTempDir = trackTempDirs();

describe.skipIf(process.platform === 'win32')('a missing shell', () => {
  afterEach(() => vi.unstubAllEnvs());

  test('is passed over, configured or from the environment', async () => {
    vi.stubEnv('SHELL', '/no/such/env-shell');
    const shells = await shellCandidates(
      undefined,
      () => 'no-such-configured-shell',
      (shell) => shell === '/bin/bash' || shell === '/bin/sh',
    );
    expect(shells).toEqual([{ shell: '/bin/bash' }, { shell: '/bin/sh' }]);
  });

  test('a configured name is looked for on the PATH', async () => {
    vi.stubEnv('PATH', '/bin');
    const [first] = await shellCandidates(undefined, () => 'sh');
    expect(first).toEqual({ shell: 'sh' });
  });

  test('says so when this computer has none of them', async () => {
    vi.stubEnv('SHELL', '/bin/zsh');
    await expect(
      shellCandidates(
        undefined,
        () => undefined,
        () => false,
      ),
    ).rejects.toMatchObject({
      code: 'PTY_UNAVAILABLE',
      message:
        'No shell found on this computer. Station looked for /bin/zsh, /bin/bash, /bin/sh. Install one of them, or name another in Settings under "Terminal shell".',
    });
  });

  test('is not the default the Settings page names', () => {
    expect(
      defaultTerminalShell({
        platform: 'linux',
        env: {},
        installed: (shell) => shell !== '/bin/zsh',
      }),
    ).toEqual({ shell: '/bin/bash', source: 'platform-fallback' });
  });

  // On Linux a real terminal with a missing program "starts" and ends at once.
  test('a real terminal opens in the next shell', async () => {
    vi.stubEnv('SHELL', '/no/such/env-shell');
    const directory = makeTempDir('station-missing-shell-');
    // In a home without start files, zsh shows its menu for new users first,
    // and that takes the command below for an answer. So does the question a
    // computer's own zsh files can ask, so zsh skips those.
    const home = makeTempDir('station-shell-home-');
    writeFileSync(join(home, '.zshrc'), '');
    writeFileSync(join(home, '.zshenv'), 'unsetopt GLOBAL_RCS\n');
    vi.stubEnv('HOME', home);
    vi.stubEnv('ZDOTDIR', home);
    const terminal = await new InProcessShellHost(
      new NodePtyAdapter(),
      () => '/no/such/configured-shell',
    ).spawn({
      terminalId: 'missing-shell',
      cwd: directory,
      cols: 80,
      rows: 24,
      journal: { directory, options: {} },
    });
    let output = '';
    let ended = false;
    terminal.onData((data) => {
      output += data;
    });
    terminal.onExit(() => {
      ended = true;
    });
    try {
      terminal.write("printf 'shell-%s\\n' works\n");
      await expect
        .poll(() => output, { timeout: 10_000 })
        .toContain('shell-works');
      expect(ended).toBe(false);
    } finally {
      await terminal.terminate?.();
    }
  });
});
