/**
 * One data folder, one running Station (`home-lock.ts`). Under a supervisor,
 * that one holds the lock. Without one (Desktop, a direct start) this process
 * does, from here on: the entry imports this before anything that opens the
 * home, telemetry included. A second Station ends here and touched nothing.
 */
import { mkdirSync } from 'node:fs';
import {
  type HomeLock,
  homeInUse,
  lockHome,
} from '@kontourai/station-supervisor/home-lock';
import {
  CORE_STARTUP_REFUSED_EXIT_CODE,
  SUPERVISOR_ENV,
} from '@kontourai/station-supervisor/protocol';
import { resolveHomeDir } from '../../utils/paths.js';
import { assertHostedPersistenceBeforeSchemaSync } from './hosted-persistence-boundary.js';

const LOOK_AGAIN_MS = 5_000;

function hold(): (() => void) | undefined {
  if (process.env[SUPERVISOR_ENV.ipc] === '1') return undefined;
  const home = resolveHomeDir();
  try {
    assertHostedPersistenceBeforeSchemaSync(home, process.env);
  } catch {
    // A home that Station must not open. The start says so itself.
    return undefined;
  }
  let lock: HomeLock | null = null;
  const look = () => {
    if (lock?.intact()) return;
    lock?.release();
    lock = lockHome(home);
    if (lock) return;
    console.error(homeInUse(home));
    process.exit(CORE_STARTUP_REFUSED_EXIT_CODE);
  };
  mkdirSync(home, { recursive: true, mode: 0o700 });
  look();
  setInterval(look, LOOK_AGAIN_MS).unref();
  return look;
}

/** Looks whether the locked file is still the home's, and locks it if not. */
export const homeAtBoot = hold();
