/**
 * One data folder, one running Station (`home-lock.ts`). Under a supervisor,
 * that one holds the lock. Without one (Desktop, a direct start) this process
 * does, from here on: the entry imports this before anything that opens the
 * home, telemetry included. A second Station ends here and touched nothing.
 * The home is closed to other accounts here as well, before the first write.
 */
import {
  DATA_FOLDER_WAIT,
  onDataFolderWait,
} from '@kontourai/station-shared/data-folder-wait';
import {
  askWhoseDataFolder,
  refuseDriveWithoutRights,
} from '@kontourai/station-shared/station-home-folder';
import { closeMarkedStationHomeSync } from '@kontourai/station-shared/station-home-schema';
import { assertStationHomeUpdateSettled } from '@kontourai/station-shared/station-home-update-hold';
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

/** No unfinished update keeps this start out; when unsure, `main` decides. */
function updateSettled(home: string): boolean {
  try {
    assertStationHomeUpdateSettled(home, { supervised: false });
    return true;
  } catch {
    return false;
  }
}

function hold(): (() => void) | undefined {
  // For the log, also when the folder is closed later (`main`).
  onDataFolderWait((state) => {
    if (state === 'long') console.log(DATA_FOLDER_WAIT);
  });
  const home = resolveHomeDir();
  try {
    assertHostedPersistenceBeforeSchemaSync(home, process.env);
  } catch {
    // A home that Station must not open. The start says so itself.
    return undefined;
  }
  try {
    // Before the first change, and the lock below is one already.
    askWhoseDataFolder(home);
    refuseDriveWithoutRights(home);
  } catch (error) {
    console.error((error as Error).message);
    process.exit(CORE_STARTUP_REFUSED_EXIT_CODE);
  }
  if (process.env[SUPERVISOR_ENV.ipc] === '1') {
    // The Station before this one may still be at work here, with agents that
    // use a right from the folder. The rest follows once it has ended (`main`).
    closeMarkedStationHomeSync(home, { running: true });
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
  look();
  // This Station has the home to itself now, and has written nothing yet. A
  // folder without Station's mark is judged by the schema gate, and closed then.
  // While an update is unfinished, `main` refuses this start before anything
  // is written, closing included: that is left to the start that may open it.
  if (updateSettled(home)) closeMarkedStationHomeSync(home);
  setInterval(look, LOOK_AGAIN_MS).unref();
  return look;
}

/** Looks whether the locked file is still the home's, and locks it if not. */
export const homeAtBoot = hold();
