/**
 * A disposable host owner for the desktop lifetime hand-over's process-level
 * regression (`src-desktop/src/host_lifecycle.rs`). It never touches an OS
 * service manager: it only claims a temporary Station home through the
 * production `claimHostOwner`, exactly as a sidecar or a service does.
 *
 *   host-owner-child.ts <home> sidecar|service <id>   claim, print one JSON
 *                                                       line, hold until stdin
 *                                                       closes, then release
 *   host-owner-child.ts <home> release <id>            remove a record left by
 *                                                       an owner that was killed
 *
 * SIGKILL leaves the record behind with a dead PID, as a crashed owner would.
 */
import {
  claimHostOwner,
  removeInstance,
} from '@kontourai/station-shared/instance-registry';
import { lookupProcessBirthFingerprint } from '@kontourai/station-shared/process-identity';
import { ensureStationHomeSchemaSync } from '@kontourai/station-shared/station-home-schema';

const [home, mode, id] = process.argv.slice(2);
if (!home || !id || !['sidecar', 'service', 'release'].includes(mode ?? '')) {
  process.stderr.write('usage: host-owner-child <home> <mode> <id>\n');
  process.exit(2);
}
ensureStationHomeSchemaSync(home);

if (mode === 'release') {
  removeInstance(id, home);
  process.exit(0);
}

const type = mode as 'sidecar' | 'service';
const result = claimHostOwner(id, {
  home,
  type,
  ownerPids: [process.pid],
  publish: () => ({
    port: 1,
    type,
    status: 'running',
    pid: process.pid,
    birth: lookupProcessBirthFingerprint(process.pid) ?? undefined,
  }),
});
process.stdout.write(
  `${JSON.stringify({ won: result.won, pid: process.pid })}\n`,
);
if (!result.won) process.exit(0);
process.stdin.resume();
process.stdin.on('end', () => {
  removeInstance(id, home);
  process.exit(0);
});
