/**
 * archive#1863 — SIGKILL-test fixture.
 *
 * This is the "owner" process that the test SIGKILLs. It spawns a detached
 * engine child (which itself spawns a grandchild, mirroring `kiro-cli` →
 * `kiro-cli-chat`), writes the grandchild pid to a file, and then idles until
 * it is killed. It does NOT run any cleanup: the whole point is that the
 * engine + grandchild survive this process being SIGKILLed.
 *
 * Plain `.mjs` on purpose: the test needs a real, independently-killable
 * process, and importing the TS source here would require tsx in a subprocess.
 * The test records the registry entry itself (using the real
 * `recordOwnedProcess`) once this fixture reports the engine pid, so the
 * registry format is never duplicated here.
 *
 * Args: <grandchildFilePath> [--detach-grandchild]
 * Env: none required.
 */
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

const gcFile = process.argv[2];
if (!gcFile) {
  process.stderr.write('orphan-engine-owner: missing grandchildFilePath arg\n');
  process.exit(2);
}

// The engine: spawns a long-lived grandchild and reports its pid via stdout,
// then idles forever. It deliberately ignores SIGTERM so the sweep's SIGKILL
// is what actually reaps it (mirroring a realistic engine that may install
// signal handlers).
// Windows has no process-group cleanup. Let the fixtures expire when
// finally removes their private directory, even if the assertion failed.
const idle =
  process.platform === 'win32'
    ? `setInterval(() => { if (!require('node:fs').existsSync(${JSON.stringify(dirname(gcFile))})) process.exit(); }, 100); setTimeout(() => process.exit(1), 120000);`
    : 'setInterval(() => {}, 86400000);';
// A failed direct stop must leave the grandchild observable. Otherwise
// libuv's Windows job ends it as soon as the engine exits.
const detachGrandchild =
  process.platform === 'win32' && process.argv[3] === '--detach-grandchild';
const engineScript = `
const { spawn } = require('node:child_process');
process.on('SIGTERM', () => {});
const gc = spawn(process.execPath, ['-e', ${JSON.stringify(idle)}], { stdio: 'ignore', windowsHide: true, detached: ${detachGrandchild} });
process.stdout.write(String(gc.pid));
${idle}
`;

const engine = spawn(process.execPath, ['-e', engineScript], {
  stdio: ['ignore', 'pipe', 'inherit'],
  detached: true,
  windowsHide: true,
});

engine.stdout.once('data', (chunk) => {
  const grandchildPid = Number(chunk.toString().trim());
  try {
    writeFileSync(gcFile, String(grandchildPid), { mode: 0o600 });
  } catch (error) {
    process.stderr.write(
      `orphan-engine-owner: failed to write gc file: ${error}\n`,
    );
  }
  // Report engine pid (this fixture's detached child) + ready signal. The
  // grandchild pid is read back from the gc file by the test.
  process.stdout.write(`ENGINE_PID=${engine.pid}\nREADY\n`);
});

// Keep this owner process alive until it is SIGKILLed by the test.
setInterval(() => {}, 86400000);
