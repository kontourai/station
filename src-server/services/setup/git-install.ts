/**
 * How Git gets onto the computer Station runs on, from that system's own
 * source. Station never takes an administrator password: the system's own
 * window asks for it, or a person runs the command there themselves.
 *
 * Which git to start is `gitProgram`'s answer (`@kontourai/station-shared/git`),
 * the one place that knows about Apple's stand-in.
 */
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { delimiter, dirname, join } from 'node:path';
import type {
  GitInstallPlan,
  GitReadiness,
} from '@kontourai/station-contracts/acp';
import { gitProgram } from '@kontourai/station-shared/git';
import {
  findCliBinaryAsync,
  recaptureLoginShellPath,
} from '../../providers/auth/cli-auth.js';
import { allowedEnvironment } from '../engines/installer-environment.js';

/**
 * The git to start, by its full path. Windows searches its own way, and there
 * an installer writes the search path for programs that start later.
 */
export async function findGit(): Promise<string | undefined> {
  if (process.platform !== 'win32') return gitProgram();
  let found = await findCliBinaryAsync('git');
  if (!found) {
    // This Station runs already. Read again at most every ten seconds.
    await recaptureLoginShellPath();
    found = await findCliBinaryAsync('git');
  }
  if (!found) return undefined;
  // What starts `git` by name has to find the same one.
  lookAlsoIn(dirname(found));
  return found;
}

/**
 * Whether Git works here. It is started once: its file can be there while
 * Apple's tools are broken (after a system update) or their licence isn't
 * accepted, and then every git command fails. It is the git Station's other
 * calls start, with only what it needs to answer in its environment.
 */
async function readGitState(): Promise<'ready' | 'missing' | 'apple-licence'> {
  const program = await findGit();
  if (!program) return 'missing';
  const env: NodeJS.ProcessEnv = {
    ...allowedEnvironment(process.platform, process.env),
    PATH: process.env.PATH,
    ...(process.env.DEVELOPER_DIR
      ? { DEVELOPER_DIR: process.env.DEVELOPER_DIR }
      : {}),
  };
  return new Promise((resolve) => {
    execFile(
      program,
      ['--version'],
      {
        cwd: dirname(program),
        encoding: 'utf8',
        env,
        timeout: 5_000,
        windowsHide: true,
      },
      (error, stdout, stderr) =>
        resolve(
          !error
            ? 'ready'
            : isAppleLicence(`${stdout}\n${stderr}`)
              ? 'apple-licence'
              : 'missing',
        ),
    );
  });
}

function lookAlsoIn(folder: string): void {
  const name =
    Object.keys(process.env).find((key) => key.toUpperCase() === 'PATH') ??
    'PATH';
  const folders = (process.env[name] ?? '').split(delimiter);
  if (!folders.some((known) => known.toLowerCase() === folder.toLowerCase()))
    process.env[name] = [...folders.filter(Boolean), folder].join(delimiter);
}

/** Whether Git works on this computer; never opens a window to find out. */
export async function gitIsReady(): Promise<boolean> {
  return (await readGitState()) === 'ready';
}

/** The same, and how to get Git when it is missing. */
export async function readGitReadiness(): Promise<GitReadiness> {
  return (await gitIsReady())
    ? { ready: true }
    : { ready: false, install: await planGitInstall(readGitInstallHost()) };
}

/** `You have not agreed to the Xcode license agreements.` and its variants. */
export function isAppleLicence(output: string): boolean {
  return /\bagree(?:d|ing)? to the Xcode[^\n]{0,20} license/i.test(output);
}

/** What the plan depends on, read from the computer by `readGitInstallHost`. */
export interface GitInstallHost {
  platform: NodeJS.Platform;
  /** Git is there, but Apple's licence isn't accepted. */
  licence: () => Promise<boolean>;
  /** Whether the system has a program; on Linux only one of its own. */
  has: (program: string) => Promise<boolean>;
  root: boolean;
  /** `sudo` would run a command now without asking for a password. */
  sudoWithoutPassword: () => Promise<boolean>;
  /** The person at the computer has a graphical session Station is part of. */
  desktop: boolean;
  /** Station runs in a container. */
  container: boolean;
}

/**
 * Where a Mac and Linux keep their own programs. What installs Git may run as
 * root or open the system's window, so nothing from a folder a person or an
 * engine can write to has a part in it.
 */
const SYSTEM_FOLDERS = ['/usr/sbin', '/usr/bin', '/sbin', '/bin'];
export const SYSTEM_PATH = SYSTEM_FOLDERS.join(':');

const systemProgram = (program: string): string | undefined =>
  SYSTEM_FOLDERS.map((folder) => join(folder, program)).find((path) =>
    existsSync(path),
  );

/** Each distribution's own command; the first program found decides. */
const LINUX_INSTALLS: readonly { program: string; command: string }[] = [
  {
    program: 'apt-get',
    // A fresh system has no package lists yet, and Git is not found without.
    command: 'apt-get update && apt-get install -y git',
  },
  { program: 'dnf', command: 'dnf install -y git' },
  { program: 'yum', command: 'yum install -y git' },
  { program: 'zypper', command: 'zypper --non-interactive install git' },
  { program: 'pacman', command: 'pacman -S --noconfirm git' },
  { program: 'apk', command: 'apk add git' },
];

/** `sudo` before every program of a command joined with `&&`. */
function withSudo(command: string, flag = ''): string {
  return command
    .split(' && ')
    .map((part) => `sudo ${flag}${part}`)
    .join(' && ');
}

async function linuxPlan(host: GitInstallHost): Promise<GitInstallPlan> {
  for (const { program, command } of LINUX_INSTALLS) {
    if (!(await host.has(program))) continue;
    if (host.root)
      return {
        how: 'run',
        command,
        ...(host.container ? { container: true } : {}),
      };
    const sudo = await host.has('sudo');
    if (sudo && (await host.sudoWithoutPassword()))
      // Still `-n`: if a password is wanted after all, it fails and never asks.
      return { how: 'run', command: withSudo(command, '-n ') };
    const byHand = sudo ? withSudo(command) : `su -c '${command}'`;
    if (host.desktop && (await host.has('pkexec')))
      return {
        how: 'run',
        // One shell, so the system's window asks once for both programs. With
        // no window to ask in, pkexec would ask in the terminal: not here.
        command: `pkexec --disable-internal-agent /bin/sh -c '${command}'`,
        asks: 'linux',
        byHand,
      };
    return { how: 'copy', command: byHand };
  }
  return { how: 'guide' };
}

export async function planGitInstall(
  host: GitInstallHost,
): Promise<GitInstallPlan> {
  if (host.platform === 'darwin')
    return (await host.licence())
      ? {
          how: 'copy',
          command: 'sudo xcodebuild -license accept',
          why: 'apple-licence',
        }
      : { how: 'run', command: 'xcode-select --install', asks: 'apple' };
  // Only an offer: the press looks for App Installer's own winget and starts
  // that one, or nothing (`runnableCommand`).
  if (host.platform === 'win32')
    return (await host.has('winget'))
      ? {
          how: 'run',
          command:
            'winget install --id Git.Git --exact --source winget --scope user --accept-source-agreements --disable-interactivity',
          asks: 'windows',
        }
      : { how: 'guide' };
  if (host.platform === 'linux') return linuxPlan(host);
  return { how: 'guide' };
}

/** `sudo -n true`: answers at once, and never asks. */
export function sudoWithoutPassword(
  sudo = systemProgram('sudo'),
): Promise<boolean> {
  const nothing = systemProgram('true');
  if (!sudo || !nothing) return Promise.resolve(false);
  return new Promise((resolve) => {
    execFile(
      sudo,
      ['-n', nothing],
      {
        env: {
          ...allowedEnvironment(process.platform, process.env),
          PATH: SYSTEM_PATH,
        },
        timeout: 2_000,
        windowsHide: true,
      },
      (error) => resolve(!error),
    );
  });
}

export function readGitInstallHost(
  env: NodeJS.ProcessEnv = process.env,
): GitInstallHost {
  return {
    platform: process.platform,
    licence: async () => (await readGitState()) === 'apple-licence',
    has: async (program) =>
      process.platform === 'linux'
        ? systemProgram(program) !== undefined
        : (await findCliBinaryAsync(program)) !== null,
    root: process.getuid?.() === 0,
    sudoWithoutPassword: () => sudoWithoutPassword(),
    desktop: Boolean(env.DISPLAY || env.WAYLAND_DISPLAY),
    container: ['/.dockerenv', '/run/.containerenv'].some((mark) =>
      existsSync(mark),
    ),
  };
}
