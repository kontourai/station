import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  existsSync,
  readdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { execGitSync } from '../../../utils/git-exec.js';
import { RepositoryAcquisitionService } from '../repository-acquisition-service.js';

const temp = trackTempDirs();
afterEach(() => vi.unstubAllEnvs());

/** Every process now, by its number, with the one that started it. */
function processes(): Map<number, number> {
  const rows =
    process.platform === 'win32'
      ? execFileSync(
          'powershell.exe',
          [
            '-NoProfile',
            '-NonInteractive',
            '-Command',
            'Get-CimInstance Win32_Process | ForEach-Object { "$($_.ProcessId) $($_.ParentProcessId)" }',
          ],
          { encoding: 'utf8', windowsHide: true },
        )
      : execFileSync('ps', ['-axo', 'pid=,ppid='], {
          encoding: 'utf8',
          windowsHide: true,
        });
  return new Map(
    rows
      .split(/\r?\n/)
      .map((row) => row.trim().split(/\s+/).map(Number))
      .filter((row) => row.length === 2)
      .map(([pid, parent]) => [pid!, parent!]),
  );
}

/** `pid`, what started it up to this test, and everything they started. */
function gitTree(pid: number): number[] {
  const all = processes();
  let top = pid;
  while (all.has(all.get(top)!) && all.get(top) !== process.pid)
    top = all.get(top)!;
  const tree = [top];
  for (const member of tree)
    for (const [child, parent] of all)
      if (parent === member && !tree.includes(child)) tree.push(child);
  return tree;
}

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

test('cancel in the middle of a clone ends its Git and all it started, leaves nothing, and the same address works at once', async () => {
  const home = temp('acquisition-cancel-');
  const parentDirectory = realpathSync(temp('acquisition-cancel-place-'));
  const source = join(realpathSync(temp('acquisition-cancel-source-')), 'map');
  execGitSync(['init', '--initial-branch=main', source]);
  writeFileSync(join(source, 'README.md'), 'chart');
  execGitSync(['add', '.'], { cwd: source });
  execGitSync(
    [
      '-c',
      'user.name=Fixture',
      '-c',
      'user.email=fixture@example.test',
      'commit',
      '-m',
      'seed',
    ],
    { cwd: source },
  );
  // Real Git, whose sending side stops in the middle: it notes itself, and
  // sends nothing until it is ended.
  const middle = realpathSync(temp('acquisition-cancel-middle-'));
  const hang = join(home, 'hang.mjs');
  writeFileSync(
    hang,
    `import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
writeFileSync(join(${JSON.stringify(middle)}, String(process.pid)), '');
setTimeout(() => process.exit(1), 60_000);
`,
  );
  const slow = join(home, 'slow.gitconfig');
  const command = [process.execPath, hang]
    .map((path) => `"${path.replaceAll('\\', '/')}"`)
    .join(' ');
  execGitSync([
    'config',
    '--file',
    slow,
    'uploadpack.packObjectsHook',
    command,
  ]);
  vi.stubEnv('GIT_CONFIG_GLOBAL', slow);

  const service = new RepositoryAcquisitionService(home);
  const seen = new Set<number>();
  const start = async () => {
    const before = readdirSync(middle).length;
    const requestId = randomUUID();
    const promise = service.acquire({
      requestId,
      sourceUrl: source,
      projectName: 'Harbor map',
      parentDirectory,
    });
    await expect
      .poll(() => readdirSync(middle).length, { timeout: 15_000 })
      .toBe(before + 1);
    const newest = readdirSync(middle)
      .map(Number)
      .filter((pid) => !seen.has(pid))[0]!;
    seen.add(newest);
    return {
      requestId,
      promise,
      tree: gitTree(newest),
      checkout: join(parentDirectory, `.station-clone-${requestId}-1`),
    };
  };
  const started: Awaited<ReturnType<typeof start>>[] = [];
  try {
    const a = await start();
    started.push(a);
    const b = await start();
    started.push(b);
    // Git, its sending side and the one that hangs, at least.
    expect(a.tree.length).toBeGreaterThanOrEqual(3);
    expect(a.tree.every(alive)).toBe(true);
    expect(existsSync(a.checkout)).toBe(true);

    await expect(
      service.cancel(a.requestId, () => {
        throw new Error('Authority ended');
      }),
    ).rejects.toThrow('Authority ended');
    expect(a.tree.every(alive)).toBe(true);
    expect(existsSync(a.checkout)).toBe(true);

    const cancelled = await service.cancel(a.requestId);
    expect(cancelled).toMatchObject({ phase: 'cancelled' });
    // Nothing is left for later.
    expect(cancelled).not.toHaveProperty('cleanup');
    expect(existsSync(a.checkout)).toBe(false);
    await expect.poll(() => a.tree.filter(alive)).toEqual([]);
    expect((await a.promise).phase).toBe('cancelled');

    // The other clone goes on.
    expect(b.tree.every(alive)).toBe(true);
    expect(existsSync(b.checkout)).toBe(true);

    vi.stubEnv('GIT_CONFIG_GLOBAL', join(home, 'plain.gitconfig'));
    const again = await service.acquire({
      requestId: randomUUID(),
      sourceUrl: source,
      projectName: 'Harbor map',
      parentDirectory,
    });
    expect(again).toMatchObject({
      phase: 'ready',
      checkoutPath: join(parentDirectory, 'harbor-map'),
    });
    expect(readFileSync(join(again.checkoutPath, 'README.md'), 'utf8')).toBe(
      'chart',
    );
  } finally {
    await Promise.allSettled(
      started.map(({ requestId }) => service.cancel(requestId)),
    );
    await Promise.allSettled(started.map(({ promise }) => promise));
  }
  expect(readdirSync(parentDirectory)).toEqual(['harbor-map']);
}, 60_000);
