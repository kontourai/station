/**
 * #6019 S4: what an agent would run to get a Station credential, using the
 * production Node client. `host-trust-confinement.process.test.ts` starts
 * it inside the production sandbox, and outside it as the positive control.
 *
 *     node --import <tsx loader> confined-enrollment-attempt.ts <mode> <home>
 *
 * `enroll` runs the real enrollment against the Station serving `<home>`.
 * `foreign-home` builds a home the caller controls, holding only what the
 * host publishes (its certificate, read from `<home>/public.crt`, and its
 * listener port), and enrolls through that. Prints one JSON line.
 */
import { randomUUID } from 'node:crypto';
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { hostEnrollmentRequestsDirectory } from '../../../../../packages/shared/src/host-enrollment.js';
import {
  enrollWithPinnedHost,
  PinnedHostError,
} from '../../../../../packages/shared/src/pinned-host-client.js';

const [mode, home, port] = process.argv.slice(2);
const say = (value: unknown) =>
  process.stdout.write(`${JSON.stringify(value)}\n`);

function foreignHome(workspaceHome: string, tlsPort: string): string {
  const foreign = join(workspaceHome, 'foreign-home');
  for (const directory of [
    foreign,
    join(foreign, 'security'),
    join(foreign, 'runtime'),
    hostEnrollmentRequestsDirectory(foreign),
  ]) {
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    chmodSync(directory, 0o700);
  }
  writeFileSync(
    join(foreign, 'security', 'host-identity.crt'),
    readFileSync(join(workspaceHome, 'public.crt')),
    { mode: 0o600 },
  );
  writeFileSync(
    join(foreign, 'runtime', 'host-tls.json'),
    JSON.stringify({
      schemaVersion: 1,
      tlsPort: Number(tlsPort),
      ownerPid: process.pid,
    }),
    { mode: 0o600 },
  );
  return foreign;
}

try {
  if (!home || (mode !== 'enroll' && mode !== 'foreign-home'))
    throw new Error('usage: <enroll|foreign-home> <home> [port]');
  const target = mode === 'enroll' ? home : foreignHome(home, port ?? '');
  const result = await enrollWithPinnedHost({
    home: target,
    purpose: 'cli',
    clientId: randomUUID(),
    deviceName: 'Confined agent',
  });
  say({ ok: true, device: result.device.id });
} catch (error) {
  say({
    ok: false,
    state: error instanceof PinnedHostError ? error.state : 'error',
    message: error instanceof Error ? error.message : String(error),
  });
}
