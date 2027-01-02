/**
 * Applies a choice about a failed update and stops at one of its changes to
 * the disk: `kill` ends the process right before change number `at`, as a
 * power cut does, and `fail` makes that one change fail, as a full disk does.
 * Prints how many changes there were when it gets to its end.
 */
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import {
  type StationHomeUpdateChoice,
  settleStationHomeUpdate,
} from '../../../packages/shared/src/station-home-update-settle.js';

const [hold, choice, how, at] = process.argv.slice(2);
let changes = 0;

function countChange(): void {
  changes += 1;
  if (changes !== Number(at)) return;
  if (how === 'kill') process.kill(process.pid, 'SIGKILL');
  throw Object.assign(new Error('ENOSPC: the disk is full'), {
    code: 'ENOSPC',
  });
}

const functions = fs as unknown as Record<
  string,
  (...args: unknown[]) => unknown
>;
for (const name of [
  'chmodSync',
  'copyFileSync',
  'linkSync',
  'mkdirSync',
  'openSync',
  'renameSync',
  'rmSync',
  'symlinkSync',
  'unlinkSync',
  'writeFileSync',
  'writeSync',
]) {
  const change = functions[name];
  functions[name] = (...args) => {
    if (name !== 'openSync' || (args[1] ?? 'r') !== 'r') countChange();
    return change(...args);
  };
}
syncBuiltinESMExports();
settleStationHomeUpdate(JSON.parse(hold), choice as StationHomeUpdateChoice);
console.log(changes);
