/**
 * Whether the server inside a packaged macOS app starts, and with what.
 *
 * A debug build takes `node` from the login shell's PATH, as a development app
 * does; a release brings its own. On a computer whose login shell finds
 * another version the app opens and its server does not, which says nothing
 * about a release. So the server is started here on its own first, with the
 * login shell's Node and with the one this check runs on.
 *
 * What this writes is public: names of the computer and its user, home folders
 * and anything that looks like a key are taken out (`forPublic`).
 */
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, hostname, tmpdir, userInfo } from 'node:os';
import { dirname, join } from 'node:path';

const STARTS_WITHIN_MS = 60_000;

export interface ServerStart {
  with: string;
  node: string;
  version: string;
  started: boolean;
  afterMs: number;
  exitCode: number | null;
  signal: string | null;
  lastWords: string;
}

export function forPublic(text: string): string {
  const names = [
    [homedir(), '~'],
    [hostname(), '<computer>'],
    [hostname().split('.')[0]!, '<computer>'],
  ] as const;
  let clean = text;
  for (const [name, stand] of names)
    if (name.length > 2) clean = clean.replaceAll(name, stand);
  const user = userInfo().username;
  if (user && user !== 'runner')
    clean = clean.replaceAll(new RegExp(`\\b${user}\\b`, 'gu'), '<user>');
  // A commit is public and says which version ran.
  return clean.replaceAll(/[A-Za-z0-9_-]{40,}/gu, (word) =>
    /^[0-9a-f]{40}$/u.test(word) ? word : '<key>',
  );
}

function versionOf(node: string): string {
  try {
    return execFileSync(node, ['--version'], {
      encoding: 'utf8',
      windowsHide: true,
    }).trim();
  } catch (error) {
    return `none (${error instanceof Error ? error.message.split('\n')[0] : 'unknown'})`;
  }
}

/** The `node` a debug app takes: the login shell's (`login_shell.rs`). */
export function loginShellNode(): string {
  const shell = process.env.SHELL ?? '/bin/zsh';
  try {
    const path = execFileSync(shell, ['-ilc', 'command -v node'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 15_000,
      windowsHide: true,
    });
    return path.trim().split('\n').at(-1) || 'node';
  } catch {
    return 'node';
  }
}

/** A login shell that finds this check's own Node, as a person's would. */
export function shellThatFindsNode(): Record<string, string> {
  const folder = mkdtempSync(join(tmpdir(), 'station-shell-'));
  writeFileSync(
    join(folder, '.zshrc'),
    `export PATH=${JSON.stringify(dirname(process.execPath))}:"$PATH"\n`,
  );
  return { SHELL: '/bin/zsh', ZDOTDIR: folder };
}

/** The app's own command for its server (`build_sidecar_command`), alone. */
export async function startServerAlone(
  binary: string,
  node: string,
  how: string,
): Promise<ServerStart> {
  const resources = join(dirname(binary), '..', 'Resources');
  const root = mkdtempSync(join(tmpdir(), 'station-packaged-server-'));
  const home = join(root, 'instances', 'alone');
  mkdirSync(home, { recursive: true, mode: 0o700 });
  const began = Date.now();
  const child = spawn(
    node,
    [
      '--max-semi-space-size=16',
      join(resources, 'dist-server', 'command-station.js'),
    ],
    {
      cwd: resources,
      env: {
        PATH: `${dirname(node)}:/usr/bin:/bin:/usr/sbin:/sbin`,
        HOME: homedir(),
        TMPDIR: tmpdir(),
        STATION_HOME: home,
        STATION_ROOT: root,
        STATION_HOST: '127.0.0.1',
        STATION_STDOUT_HANDSHAKE: '1',
        STATION_STDOUT_LOGS: '0',
        STATION_INSTANCE_ID: 'alone',
        STATION_BOOT_ID: randomUUID(),
        PORT: '0',
        STATION_PORT_MODE: 'auto',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    },
  );
  let out = '';
  let errors = '';
  child.stdout.on('data', (data) => {
    out += data;
  });
  child.stderr.on('data', (data) => {
    errors = (errors + data).slice(-6_000);
  });
  const ended = new Promise<{ code: number | null; signal: string | null }>(
    (resolve) => {
      child.on('error', (error) => {
        errors += String(error);
        resolve({ code: null, signal: null });
      });
      child.on('close', (code, signal) => resolve({ code, signal }));
    },
  );
  const started = await Promise.race([
    ended.then(() => false),
    new Promise<boolean>((resolve) => {
      const look = setInterval(() => {
        const listens = /"port":\s*\d+/u.test(out);
        if (!listens && Date.now() - began < STARTS_WITHIN_MS) return;
        clearInterval(look);
        resolve(listens);
      }, 100);
      void ended.then(() => clearInterval(look));
    }),
  ]);
  const afterMs = Date.now() - began;
  if (child.exitCode === null && child.signalCode === null) child.kill();
  const last = await Promise.race([
    ended,
    new Promise<{ code: null; signal: string }>((resolve) =>
      setTimeout(() => {
        child.kill('SIGKILL');
        resolve({ code: null, signal: 'SIGKILL, after ten seconds' });
      }, 10_000),
    ),
  ]);
  rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  return {
    with: how,
    node: forPublic(node),
    version: versionOf(node),
    started,
    afterMs,
    // After a start this is how it ended when asked to.
    exitCode: last.code,
    signal: last.signal,
    lastWords: forPublic(errors.slice(-3_000)),
  };
}

/** The app's children and the ports they listen on, without their arguments. */
export function processesAndPorts(): string {
  const run = (file: string, args: string[]) => {
    try {
      return execFileSync(file, args, { encoding: 'utf8', windowsHide: true });
    } catch (error) {
      return String(error);
    }
  };
  const processes = run('/bin/ps', ['-axo', 'pid=,ppid=,etime=,comm='])
    .split('\n')
    .filter((line) => /station|node|supervisor/iu.test(line));
  const ports = run('/usr/sbin/lsof', ['-nP', '-iTCP', '-sTCP:LISTEN'])
    .split('\n')
    .filter((line, index) => index === 0 || /^(?:node|station)/iu.test(line))
    .map((line) => line.replaceAll(/\s+/gu, ' '));
  return forPublic([...processes, '', ...ports].join('\n'));
}
