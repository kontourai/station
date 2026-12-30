import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { describe, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { setPersistedPathReaderForTest } from '../../../providers/auth/cli-auth.js';
import {
  type GitInstallHost,
  gitIsReady,
  isAppleLicence,
  planGitInstall,
  readGitInstallHost,
  SYSTEM_PATH,
  sudoWithoutPassword,
} from '../git-install.js';

const trackedTemp = trackTempDirs();

function host(
  platform: NodeJS.Platform,
  programs: string[] = [],
  facts: Partial<GitInstallHost> = {},
): GitInstallHost {
  return {
    platform,
    licence: async () => false,
    has: async (program) => programs.includes(program),
    root: false,
    sudoWithoutPassword: async () => false,
    desktop: false,
    container: false,
    ...facts,
  };
}

describe('how Git gets onto a computer', () => {
  test('a Mac: Apple’s own window, without Homebrew', async () => {
    expect(await planGitInstall(host('darwin', ['brew']))).toEqual({
      how: 'run',
      command: 'xcode-select --install',
      asks: 'apple',
    });
  });

  test('a Mac with Apple’s tools and an unaccepted licence needs only that', async () => {
    expect(
      await planGitInstall(host('darwin', [], { licence: async () => true })),
    ).toEqual({
      how: 'copy',
      command: 'sudo xcodebuild -license accept',
      why: 'apple-licence',
    });
    for (const text of [
      'You have not agreed to the Xcode license agreements. Please run',
      'You have not agreed to the Xcode and Apple SDKs license. You must agree to the license below',
      'Agreeing to the Xcode/iOS license requires admin privileges, please run “sudo xcodebuild -license” and then retry this command.',
    ])
      expect(isAppleLicence(text)).toBe(true);
    for (const text of [
      '',
      'xcrun: error: invalid active developer path',
      'fatal: not a git repository',
    ])
      expect(isAppleLicence(text)).toBe(false);
  });

  test('Windows: winget, for this account, with its terms accepted by setting', async () => {
    const plan = await planGitInstall(host('win32', ['winget']));
    expect(plan).toMatchObject({ how: 'run', asks: 'windows' });
    const { command } = plan as { command: string };
    for (const flag of [
      '--id Git.Git --exact',
      '--source winget',
      '--scope user',
      '--accept-source-agreements',
      '--disable-interactivity',
    ])
      expect(command).toContain(flag);
    expect(await planGitInstall(host('win32'))).toEqual({ how: 'guide' });
  });

  test('Linux with a desktop: the system’s window asks, once for both steps', async () => {
    expect(
      await planGitInstall(
        host('linux', ['apt-get', 'sudo', 'pkexec'], { desktop: true }),
      ),
    ).toEqual({
      how: 'run',
      command:
        "pkexec --disable-internal-agent /bin/sh -c 'apt-get update && apt-get install -y git'",
      asks: 'linux',
      byHand: 'sudo apt-get update && sudo apt-get install -y git',
    });
  });

  test('Linux without a desktop: the command to copy, never run by Station', async () => {
    for (const programs of [
      ['apt-get', 'sudo'],
      ['apt-get', 'sudo', 'pkexec'],
    ])
      expect(await planGitInstall(host('linux', programs))).toEqual({
        how: 'copy',
        command: 'sudo apt-get update && sudo apt-get install -y git',
      });
  });

  test('no password needed: it just runs, and cannot come to ask', async () => {
    const asked = vi.fn(async () => true);
    expect(
      await planGitInstall(
        host('linux', ['apk'], { root: true, sudoWithoutPassword: asked }),
      ),
    ).toEqual({ how: 'run', command: 'apk add git' });
    // In a container the card says that its image needs Git too.
    expect(
      await planGitInstall(
        host('linux', ['apk'], { root: true, container: true }),
      ),
    ).toEqual({ how: 'run', command: 'apk add git', container: true });
    expect(asked).not.toHaveBeenCalled();
    expect(
      await planGitInstall(
        host('linux', ['dnf', 'sudo'], { sudoWithoutPassword: asked }),
      ),
    ).toEqual({ how: 'run', command: 'sudo -n dnf install -y git' });
  });

  test.each([
    ['dnf', 'sudo dnf install -y git'],
    ['zypper', 'sudo zypper --non-interactive install git'],
    ['pacman', 'sudo pacman -S --noconfirm git'],
  ])('each distribution uses its own program: %s', async (program, command) => {
    expect(await planGitInstall(host('linux', [program, 'sudo']))).toEqual({
      how: 'copy',
      command,
    });
  });

  test('without sudo the command to copy doesn’t name it', async () => {
    expect(await planGitInstall(host('linux', ['apt-get']))).toEqual({
      how: 'copy',
      command: "su -c 'apt-get update && apt-get install -y git'",
    });
  });

  test('what may run as root comes only from the system’s own folders', async () => {
    for (const folder of SYSTEM_PATH.split(':'))
      expect(folder).toMatch(/^\/(?:usr\/)?s?bin$/);
    if (process.platform !== 'linux') return;
    // A program of that name earlier on the search path decides nothing.
    const mine = trackedTemp('own-programs-');
    for (const program of ['zypper', 'station-fixture-manager']) {
      writeFileSync(join(mine, program), '#!/bin/sh\n');
      chmodSync(join(mine, program), 0o755);
    }
    vi.stubEnv('PATH', `${mine}:${process.env.PATH}`);
    try {
      const { has } = readGitInstallHost();
      expect(await has('station-fixture-manager')).toBe(false);
      expect(await has('sh')).toBe(true);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  test('a system Station does not know gets Git’s own page', async () => {
    expect(await planGitInstall(host('linux'))).toEqual({ how: 'guide' });
    expect(await planGitInstall(host('freebsd'))).toEqual({ how: 'guide' });
  });
});

test.skipIf(process.platform === 'win32')(
  'the check starts the git everything else starts, with a small environment',
  async () => {
    const mine = trackedTemp('git-check-');
    const seen = join(mine, 'seen');
    writeFileSync(
      join(mine, 'git'),
      `#!/bin/sh\n/usr/bin/env > '${seen}'\necho 'git version 9.9.9'\n`,
      { mode: 0o755 },
    );
    vi.stubEnv('PATH', `${mine}:${process.env.PATH}`);
    vi.stubEnv('STATION_FIXTURE_TOKEN', 'fixture-secret');
    vi.stubEnv('GIT_DIR', '/elsewhere');
    try {
      expect(await gitIsReady()).toBe(true);
      const names = readFileSync(seen, 'utf8')
        .split('\n')
        .map((line) => line.split('=')[0]);
      expect(names).toContain('PATH');
      expect(names).not.toContain('STATION_FIXTURE_TOKEN');
      expect(names).not.toContain('GIT_DIR');
    } finally {
      vi.unstubAllEnvs();
    }
  },
);

test.skipIf(process.platform === 'win32')(
  'the question whether sudo wants a password: fixed programs, a small environment',
  async () => {
    const mine = trackedTemp('sudo-check-');
    const seen = join(mine, 'seen');
    const sudo = join(mine, 'sudo');
    writeFileSync(
      sudo,
      `#!/bin/sh\n{ printf '%s\\n' "$*"; /usr/bin/env; } > '${seen}'\n`,
      { mode: 0o755 },
    );
    vi.stubEnv('STATION_FIXTURE_TOKEN', 'fixture-secret');
    try {
      expect(await sudoWithoutPassword(sudo)).toBe(true);
      const [asked, ...env] = readFileSync(seen, 'utf8').split('\n');
      expect(asked).toMatch(/^-n \/(?:usr\/)?bin\/true$/);
      expect(env).toContain(`PATH=${SYSTEM_PATH}`);
      expect(env.join('\n')).not.toContain('fixture-secret');
    } finally {
      vi.unstubAllEnvs();
    }
  },
);

test.runIf(process.platform === 'linux')(
  'which sudo is asked doesn’t depend on the search path',
  async () => {
    const mine = trackedTemp('own-sudo-');
    const seen = join(mine, 'seen');
    writeFileSync(join(mine, 'sudo'), `#!/bin/sh\necho asked > '${seen}'\n`, {
      mode: 0o755,
    });
    vi.stubEnv('PATH', `${mine}${delimiter}${process.env.PATH}`);
    try {
      await readGitInstallHost().sudoWithoutPassword();
      expect(existsSync(seen)).toBe(false);
    } finally {
      vi.unstubAllEnvs();
    }
  },
);

test.runIf(process.platform === 'win32')(
  'Windows: Git from an installer is found by the Station that already runs',
  async () => {
    // What winget leaves: git.exe in a folder that only the saved Path names.
    const key =
      Object.keys(process.env).find((name) => name.toUpperCase() === 'PATH') ??
      'PATH';
    const folders = (process.env[key] ?? '').split(delimiter);
    const holdsGit = (folder: string) => existsSync(join(folder, 'git.exe'));
    const installed = folders.find(holdsGit);
    if (!installed) throw new Error('this test needs Git for Windows');
    vi.stubEnv(
      key,
      folders.filter((folder) => !holdsGit(folder)).join(delimiter),
    );
    let saved = '';
    const restore = setPersistedPathReaderForTest(async () => saved);
    try {
      expect(await gitIsReady()).toBe(false);
      saved = installed;
      // The saved Path is read again only after a while.
      const later = Date.now() + 60_000;
      vi.spyOn(Date, 'now').mockReturnValue(later);
      expect(await gitIsReady()).toBe(true);
      // And by everything that starts `git` by name.
      expect((process.env[key] ?? '').split(delimiter)).toContain(installed);
    } finally {
      restore();
      vi.restoreAllMocks();
      vi.unstubAllEnvs();
    }
  },
);
