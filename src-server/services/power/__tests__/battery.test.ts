import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { parsePmset, parseWindowsPower, readLinuxBattery } from '../battery.js';

const tempDir = trackTempDirs();

async function supplies(all: Record<string, Record<string, string>>) {
  const root = tempDir('station-power-');
  for (const [name, files] of Object.entries(all)) {
    await mkdir(join(root, name));
    for (const [file, text] of Object.entries(files))
      await writeFile(join(root, name, file), `${text}\n`);
  }
  return root;
}

describe('the computer’s own battery', () => {
  test('macOS says the source in use and the charge', () => {
    expect(
      parsePmset(
        "Now drawing from 'Battery Power'\n -InternalBattery-0 (id=6750307)\t64%; discharging; 3:10 remaining present: true\n",
      ),
    ).toEqual({ discharging: true, percent: 64 });
    expect(
      parsePmset(
        "Now drawing from 'AC Power'\n -InternalBattery-0 (id=6750307)\t100%; charged; 0:00 remaining present: true\n",
      ),
    ).toEqual({ discharging: false, percent: 100 });
    expect(parsePmset("Now drawing from 'AC Power'\n")).toBeUndefined();
  });

  test('Windows says no battery, unplugged and an unknown charge', () => {
    expect(parseWindowsPower('0|0|35\r\n')).toEqual({
      discharging: true,
      percent: 35,
    });
    expect(parseWindowsPower('1|8|80\r\n')).toEqual({
      discharging: false,
      percent: 80,
    });
    expect(parseWindowsPower('1|128|100\r\n')).toBeUndefined();
    expect(parseWindowsPower('1|0|255\r\n')).toBeUndefined();
  });

  test('Linux leaves out a wireless mouse and joins two laptop batteries', async () => {
    const mouse = {
      type: 'Battery',
      scope: 'Device',
      status: 'Discharging',
      capacity: '5',
    };
    expect(
      await readLinuxBattery(await supplies({ hidpp_battery_0: mouse })),
    ).toBeUndefined();
    expect(
      await readLinuxBattery(
        await supplies({
          hidpp_battery_0: mouse,
          AC: { type: 'Mains', online: '0' },
          BAT0: { type: 'Battery', status: 'Discharging', capacity: '30' },
          BAT1: { type: 'Battery', status: 'Unknown', capacity: '50' },
        }),
      ),
    ).toEqual({ discharging: true, percent: 40 });
    expect(await readLinuxBattery(join(tempDir('none-'), 'x'))).toBeUndefined();
  });
});
