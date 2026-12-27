import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, test } from 'vitest';
import { awakeCommand } from '../awake-hold.js';

/**
 * The real system program on whichever system runs this: it takes the request
 * while it is held, and a Station that is killed outright leaves none behind.
 */

const MODULE = fileURLToPath(new URL('../awake-hold.ts', import.meta.url));

/** A stand-in Station: holds, says so with the program's own process ID. */
const HOLDER = `
import { spawn } from 'node:child_process';
const { awakeCommand, holdAwake } = await import(${JSON.stringify(new URL(`file://${MODULE}`).href)});
holdAwake(awakeCommand(process.platform, process.pid), {
  onHeld: () => console.log('HELD'),
  onEnd: (detail) => { console.log('END ' + detail); process.exit(1); },
});
setInterval(() => {}, 1000);
`;

const canHold =
  process.platform === 'darwin' ||
  process.platform === 'win32' ||
  (process.platform === 'linux' &&
    spawnSync('systemd-inhibit', ['--what=idle', 'true'], { windowsHide: true })
      .status === 0);

/** The hold alone: the loader for this file's TypeScript is a child as well. */
function holdsOf(pid: number): number[] {
  const output =
    process.platform === 'win32'
      ? execFileSync(
          'powershell',
          [
            '-NoProfile',
            '-Command',
            `Get-CimInstance Win32_Process -Filter "ParentProcessId=${pid} and Name='powershell.exe'" | ForEach-Object { $_.ProcessId }`,
          ],
          { windowsHide: true },
        )
      : spawnSync(
          'pgrep',
          [
            '-P',
            String(pid),
            basename(awakeCommand(process.platform, pid)!.file),
          ],
          { windowsHide: true },
        ).stdout;
  return String(output).split(/\s+/).filter(Boolean).map(Number);
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function systemSays(pid: number): boolean | undefined {
  if (process.platform === 'darwin')
    return execFileSync('pmset', ['-g', 'assertions'], {
      encoding: 'utf8',
      windowsHide: true,
    })
      .split('\n')
      .some(
        (line) =>
          line.includes(`pid ${pid}(caffeinate)`) &&
          line.includes('PreventUserIdleSystemSleep'),
      );
  if (process.platform === 'linux')
    return execFileSync('systemd-inhibit', ['--list', '--no-pager'], {
      windowsHide: true,
      encoding: 'utf8',
    })
      .split('\n')
      .some((line) => /^Station\s/.test(line) && line.includes(String(pid)));
  // Listing requests on Windows needs an administrator.
  return undefined;
}

test('only sleep from idling is held off, never the screen or a chosen sleep', () => {
  expect(awakeCommand('darwin', 42)?.args).toEqual(['-i', '-w', '42']);
  const linux = awakeCommand('linux', 42)?.args.join(' ');
  expect(linux).toContain('--what=idle ');
  expect(linux).not.toMatch(/sleep|lid/);
  expect(awakeCommand('freebsd', 42)).toBeUndefined();
});

describe.skipIf(!canHold)('the system’s own program', () => {
  test('holds while Station runs and is gone once Station is killed', async () => {
    const station = spawn(
      process.execPath,
      ['--import', 'tsx', '--input-type=module', '-e', HOLDER],
      { stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true },
    );
    try {
      const [line] = await once(station.stdout, 'data');
      expect(String(line).trim()).toBe('HELD');
      const [helper] = holdsOf(station.pid!);
      expect(helper).toBeGreaterThan(0);
      await expect
        .poll(() => systemSays(helper!) ?? true, { timeout: 5_000 })
        .toBe(true);

      station.kill('SIGKILL');
      await expect.poll(() => alive(helper!), { timeout: 10_000 }).toBe(false);
      expect(systemSays(helper!) ?? false).toBe(false);
    } finally {
      station.kill('SIGKILL');
    }
  }, 60_000);
});
