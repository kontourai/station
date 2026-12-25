import { execFile } from 'node:child_process';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { KeepAwakeStatus } from '@kontourai/station-contracts/system-status';
import {
  windowsPowerShellProgram,
  windowsSystemUtilityPath,
} from '@kontourai/station-shared/windows-system-utility';

export type Battery = NonNullable<KeepAwakeStatus['battery']>;

const READ_TIMEOUT_MS = 10_000;

const WINDOWS_PROGRAM = [
  'Add-Type -AssemblyName System.Windows.Forms',
  '$p = [System.Windows.Forms.SystemInformation]::PowerStatus',
  "Write-Output ('{0}|{1}|{2}' -f [int]$p.PowerLineStatus, [int]$p.BatteryChargeStatus, [int]($p.BatteryLifePercent * 100))",
].join('; ');

function run(file: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) =>
    execFile(
      file,
      args,
      { timeout: READ_TIMEOUT_MS, windowsHide: true },
      (error, stdout) => (error ? reject(error) : resolve(stdout)),
    ),
  );
}

/** `pmset -g batt`: the source in use, then a line for each battery. */
export function parsePmset(output: string): Battery | undefined {
  const percent = /InternalBattery[^\n]*?(\d+)%/.exec(output)?.[1];
  if (percent === undefined) return undefined;
  return {
    discharging: /drawing from 'Battery Power'/.test(output),
    percent: Number(percent),
  };
}

/** Line status 0 is unplugged; charge status 128 is no battery, 255 unknown. */
export function parseWindowsPower(output: string): Battery | undefined {
  const match = /^(\d+)\|(\d+)\|(\d+)\s*$/m.exec(output);
  if (!match) return undefined;
  const [line, charge, percent] = match.slice(1).map(Number);
  if (charge === undefined || percent === undefined) return undefined;
  if ((charge & 128) !== 0 || percent > 100) return undefined;
  return { discharging: line === 0, percent };
}

/**
 * Linux lists every battery it knows, a wireless mouse's included; those say
 * `scope` Device. Several batteries in one laptop count together.
 */
export async function readLinuxBattery(
  root = '/sys/class/power_supply',
): Promise<Battery | undefined> {
  const names = await readdir(root).catch(() => []);
  const levels: number[] = [];
  let discharging = false;
  for (const name of names) {
    const read = (file: string) =>
      readFile(join(root, name, file), 'utf8').then(
        (text) => text.trim(),
        () => undefined,
      );
    if (
      (await read('type')) !== 'Battery' ||
      (await read('scope')) === 'Device'
    )
      continue;
    const percent = Number(await read('capacity'));
    if (!Number.isFinite(percent)) continue;
    levels.push(percent);
    if ((await read('status')) === 'Discharging') discharging = true;
  }
  if (levels.length === 0) return undefined;
  return {
    discharging,
    percent: Math.round(
      levels.reduce((sum, one) => sum + one, 0) / levels.length,
    ),
  };
}

/** The computer's own battery, or undefined when it has none or cannot say. */
export async function readBattery(
  platform: NodeJS.Platform = process.platform,
): Promise<Battery | undefined> {
  try {
    if (platform === 'darwin')
      return parsePmset(await run('/usr/bin/pmset', ['-g', 'batt']));
    if (platform === 'linux') return await readLinuxBattery();
    if (platform === 'win32')
      return parseWindowsPower(
        await run(windowsSystemUtilityPath('powershell'), [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          windowsPowerShellProgram(WINDOWS_PROGRAM),
        ]),
      );
  } catch {
    // A computer that cannot say is treated as plugged in.
  }
  return undefined;
}
