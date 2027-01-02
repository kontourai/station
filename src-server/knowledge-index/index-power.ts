import { execFile } from 'node:child_process';
import { readdir, readFile } from 'node:fs/promises';
import { promisify } from 'node:util';

const run = promisify(execFile);
const options = { timeout: 3000, windowsHide: true };
async function onBattery() {
  if (process.platform === 'darwin') {
    const { stdout } = await run('/usr/bin/pmset', ['-g', 'batt'], options);
    return stdout.includes("'Battery Power'");
  }
  if (process.platform === 'win32') {
    const { stdout } = await run(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        'Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.SystemInformation]::PowerStatus.PowerLineStatus',
      ],
      options,
    );
    return stdout.trim() === 'Offline';
  }
  return (
    process.platform === 'linux' && linuxOnBattery('/sys/class/power_supply')
  );
}

export async function linuxOnBattery(dir: string) {
  for (const device of await readdir(dir).catch(() => [])) {
    const field = async (key: string) =>
      (
        await readFile(dir + '/' + device + '/' + key, 'utf8').catch(() => '')
      ).trim();
    if (
      (await field('type')) === 'Battery' &&
      (await field('scope')) !== 'Device' &&
      (await field('status')) === 'Discharging'
    )
      return true;
  }
  return false;
}

export function batteryCheck() {
  let until = 0;
  let paused = true;
  return async () => {
    if (Date.now() >= until) {
      paused = await onBattery().catch(() => false);
      until = Date.now() + (process.platform === 'win32' ? 120_000 : 30_000);
    }
    return paused;
  };
}
