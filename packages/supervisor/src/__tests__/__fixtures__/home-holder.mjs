// @ts-check
/**
 * Holds a home as a running Station does. argv: <home> [child]. With `child`
 * it first starts a process that outlives it, as an agent or a helper can.
 * Prints `held <child's pid or 0>`, or `refused`.
 */
import { spawn } from 'node:child_process';
import { lockHome } from '../../home-lock.ts';

const lock = lockHome(process.argv[2]);
let survivor = 0;
if (process.argv[3]) {
  const helper = spawn(
    process.execPath,
    ['-e', 'setInterval(() => {}, 1000)'],
    { detached: true, stdio: 'ignore', windowsHide: true },
  );
  survivor = helper.pid ?? 0;
}
process.stdout.write(lock ? `held ${survivor}\n` : 'refused\n');
setInterval(() => lock?.intact(), 1_000);
