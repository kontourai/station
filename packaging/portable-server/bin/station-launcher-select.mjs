// Picks the service launcher that runs (launcher protocol 1).
//
// The service's unit names one file for good, `<install root>/runtime/
// station-launcher.mjs`. The first update that brings a launcher of its own
// puts this file there. Beside it stand the launchers, each named by its
// contents, and `station-launcher.json`, which says which one to run:
//
//   { "schema": 1, "current": <name>, "previous": <name>, "proven": <bool>,
//     "tries": <n> }
//
// `current` belongs to the version that was updated to last. Until a Station
// has served under it once (`proven`), it gets MAX_TRIES starts; after that,
// or when it cannot be loaded, `previous` runs, under which the update to
// that version went through. So a launcher that does not work never keeps
// the service from starting, and one that hangs is ended after an hour. A
// start is one start by the service manager: on Windows a launcher that runs
// on without Station ever serving uses up one each time the task starts, not
// one each time it tries Station again.
//
// Only a launcher whose contents still match its name counts as there. When
// the choice is missing, damaged or of a kind this file does not know, the
// launchers that are there make a new one, the newest first.
//
// This is what never changes now, so it does as little as it can: Node.js
// built-ins only, and the chosen launcher runs in this same process, whose
// number the service manager watches.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  closeSync,
  fsyncSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
  writeSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const MAX_TRIES = 2;
/** What a launcher gets until a Station serves under it, in minutes. */
const PATIENCE = 60;
/** With an update on the way, which the launcher itself ends after four hours. */
const PATIENCE_WITH_UPDATE = 300;
const MINUTE_MS = Number(process.env.STATION_LAUNCHER_TEST_MINUTE_MS) || 60_000;
const runtime = dirname(fileURLToPath(import.meta.url));
const file = join(runtime, 'station-launcher.json');
const NAME = /^station-launcher-[0-9a-f]{16}\.mjs$/;
const log = (message) => console.error(`[station-launcher] ${message}`);

/** Whole: its name is what its contents hash to. */
function isThere(name) {
  try {
    if (!NAME.test(name)) return false;
    const bytes = readFileSync(join(runtime, name));
    const hash = createHash('sha256').update(bytes).digest('hex');
    return name === `station-launcher-${hash.slice(0, 16)}.mjs`;
  } catch {
    return false;
  }
}

function readChoice() {
  let choice;
  try {
    choice = JSON.parse(readFileSync(file, 'utf8'));
  } catch (error) {
    log(`could not read ${file}: ${error.message}`);
  }
  if (choice?.schema === 1) {
    const previous = isThere(choice.previous) ? choice.previous : null;
    if (isThere(choice.current)) return { ...choice, previous };
    log(
      `${choice.current} is missing or damaged; running the launcher before it`,
    );
    if (previous) return { ...choice, current: previous, previous: null };
  }
  const [current, previous = null] = readdirSync(runtime)
    .filter(isThere)
    .map((name) => ({ name, at: statSync(join(runtime, name)).mtimeMs }))
    .sort((a, b) => b.at - a.at)
    .map(({ name }) => name);
  if (!current)
    throw new Error(
      `${runtime} has no service launcher left. Run \`station service install\` to set it up again.`,
    );
  return { schema: 1, current, previous, proven: false, tries: 0 };
}

/** Counted before the start, so that a launcher that ends at once counts. */
function countTry(choice) {
  const temp = `${file}.${process.pid}.tmp`;
  const handle = openSync(temp, 'w', 0o600);
  try {
    writeSync(
      handle,
      JSON.stringify({ ...choice, tries: (choice.tries ?? 0) + 1 }),
    );
    fsyncSync(handle);
  } finally {
    closeSync(handle);
  }
  renameSync(temp, file);
}

/**
 * Whether the launcher still has to show that it works: false once a Station
 * served under it or an update brought another one, null when nobody can say.
 */
function isUnproven(name) {
  try {
    const choice = JSON.parse(readFileSync(file, 'utf8'));
    if (choice.schema !== 1) return null;
    return choice.current === name && choice.proven === false;
  } catch {
    return null;
  }
}

function updateStatus() {
  try {
    return JSON.parse(readFileSync(join(runtime, 'service-state.json'), 'utf8'))
      .update?.status;
  } catch {
    return undefined;
  }
}

/**
 * No service manager notices a launcher that runs on and does nothing. Ended
 * when its patience is over, it has used up one start, and the next one
 * follows. Only what is known to be unproven is ended. A Station that serves is
 * so only when its disk was too full all that time to note it: then it is
 * ended once, and the next start takes the launcher before. Not while a person
 * has to decide what to do with the data: each start is a try of its own then.
 *
 * Counted in minutes that this process saw, as a computer that sleeps gives a
 * launcher no time to work, and anew when the update got any further.
 *
 * Returns what calls it off.
 */
function endWhenItHangs(name, end) {
  let minutes = 0;
  let before = updateStatus();
  const timer = setInterval(() => {
    const status = updateStatus();
    minutes = status === before ? minutes + 1 : 0;
    before = status;
    const patience = status === 'pending' ? PATIENCE_WITH_UPDATE : PATIENCE;
    if (minutes < patience || status === 'needs-operator') return;
    const unproven = isUnproven(name);
    if (unproven === null) return;
    clearInterval(timer);
    if (!unproven) return;
    log(
      `no Station came to serve under ${name} in ${minutes} minutes; ending it`,
    );
    end();
  }, MINUTE_MS);
  timer.unref();
  return () => clearInterval(timer);
}

async function run(name) {
  const path = join(runtime, name);
  // The launcher starts itself only when it is the program that was called.
  process.argv[1] = path;
  // `service run` marks it as proven by this name once Station serves.
  process.env.STATION_SERVICE_LAUNCHER_FILE = name;
  await import(pathToFileURL(path).href);
}

/**
 * On Windows nothing starts a service's program again when it ends, so an
 * unproven launcher runs as a child here: when it fails, this process goes on
 * with the one before. It watches this process as it would the task's
 * wrapper, so it stops when this one does.
 */
function runBeside(name) {
  const child = spawn(
    process.execPath,
    [join(runtime, name), ...process.argv.slice(2)],
    {
      stdio: 'inherit',
      windowsHide: true,
      env: { ...process.env, STATION_SERVICE_LAUNCHER_FILE: name },
    },
  );
  // Its Station notices that and stops; the next one waits for the home.
  const callOff = endWhenItHangs(name, () => child.kill());
  const wrapper = process.ppid;
  const watch = setInterval(() => {
    try {
      process.kill(wrapper, 0);
    } catch (error) {
      if (error.code === 'ESRCH') process.exit(0);
    }
  }, 1_000);
  return new Promise((resolve) => {
    const ended = (code) => {
      clearInterval(watch);
      callOff();
      resolve(code);
    };
    child.once('error', () => ended(1));
    child.once('exit', (code) => ended(code ?? 1));
  });
}

async function main() {
  const choice = readChoice();
  // A launcher from before this file existed calls its own path, which is
  // this one now, while it waits for a home copy. It is `previous`.
  if (process.argv[2]?.startsWith('--') && choice.previous)
    return run(choice.previous);
  if (choice.proven || !choice.previous) return run(choice.current);
  if ((choice.tries ?? 0) >= MAX_TRIES) {
    log(
      `${choice.current} did not come to serve in ${MAX_TRIES} starts; running the launcher before it`,
    );
    return run(choice.previous);
  }
  try {
    countTry(choice);
  } catch (error) {
    // It could not be told to have failed, so it is not tried.
    log(`could not note the try of ${choice.current}: ${error.message}`);
    return run(choice.previous);
  }
  if (process.platform === 'win32') {
    const code = await runBeside(choice.current);
    if (code === 0 || isUnproven(choice.current) === false) process.exit(code);
    log(`${choice.current} ended with ${code}; running the launcher before it`);
    return run(choice.previous);
  }
  const callOff = endWhenItHangs(choice.current, () => process.exit(1));
  try {
    await run(choice.current);
  } catch (error) {
    // It must not end the one before, which runs in this process.
    callOff();
    log(
      `${choice.current} could not be loaded (${error.message}); running the launcher before it`,
    );
    await run(choice.previous);
  }
}

function isEntryPoint() {
  try {
    return (
      process.argv[1] !== undefined &&
      realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)
    );
  } catch {
    return false;
  }
}

/** The installers load this path to record a version; nothing starts then. */
async function loaded() {
  const choice = readChoice();
  const name = choice.proven || !choice.previous ? 'current' : 'previous';
  return import(pathToFileURL(join(runtime, choice[name])).href);
}

const library = isEntryPoint() ? null : await loaded();
// Called by name from the text that install.sh and full-install.ts run.
// fallow-ignore-next-line unused-export
export const recordServiceActiveVersion = library?.recordServiceActiveVersion;

if (!library) await main();
