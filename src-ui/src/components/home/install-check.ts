/**
 * install-check — what Home does when an installer it started finishes.
 *
 * The finish is watched by Home itself, not by the dialog that shows the
 * installer: closing the dialog does not stop an install, so the look for the
 * program afterwards cannot depend on the dialog still being open. One finished
 * attempt gets one look, whether the dialog is open or closed.
 */

import { QueryClientContext } from '@tanstack/react-query';
import {
  useCallback,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';

/** Per engine: Station is looking for it, or looked and did not find it. */
export type InstallCheck = 'looking' | 'not-found';

type Checks = Readonly<Record<string, InstallCheck | undefined>>;

/** What each page's looks found so far, for as long as its query client lives. */
const keptChecks = new WeakMap<object, Checks>();

/**
 * What stands for one page load: its query client, which outlives Home being
 * left and opened again. Without one (a bare render) the hook's own object, so
 * nothing is shared and a remount starts over.
 */
function usePageKey(): object {
  const client = useContext(QueryClientContext);
  const own = useRef({});
  return client ?? own.current;
}

export interface InstallCheckState {
  checks: Checks;
  /** Look for the engine again; says `looking` until the look has ended. */
  look: (engineId: string) => void;
}

/**
 * `recheck` looks for the programs again and reads what Station knows. Once it
 * has ended, an engine that is still not found (Home is still asking for a
 * choice) reads `not-found`; one that was found moves Home on, and its card is
 * gone.
 */
export function useInstallCheck(
  recheck: () => Promise<void>,
): InstallCheckState {
  const client = usePageKey();
  // Kept beside the attempts already looked for, so Home shown again says what
  // the look found instead of offering Install as if no install had finished.
  const [checks, setChecks] = useState<Checks>(
    () => keptChecks.get(client) ?? {},
  );
  const latest = useRef(recheck);
  latest.current = recheck;
  const record = useCallback(
    (engineId: string, check: InstallCheck) => {
      const next = { ...keptChecks.get(client), [engineId]: check };
      keptChecks.set(client, next);
      setChecks(next);
    },
    [client],
  );
  const look = useCallback(
    (engineId: string) => {
      record(engineId, 'looking');
      void latest
        .current()
        .catch(() => undefined)
        .finally(() => record(engineId, 'not-found'));
    },
    [record],
  );
  return { checks, look };
}

interface WatchedTerminal {
  terminalId: string;
  status: 'starting' | 'running' | 'exited' | 'failed';
  exitCode: number | null;
}

/**
 * The attempts Home has looked for, by terminal id, for as long as the page's
 * query client lives. A card that mounts again (Home left and reopened, the
 * choice shown after a moment without it) finds its finished attempt here and
 * does not look a second time; a new page load starts empty, so an attempt that
 * ended while Home was not open is looked for once.
 */
const lookedFor = new WeakMap<object, Set<string>>();

/**
 * Calls `onFinished` once for each attempt that exits 0, the first time this
 * page sees it end well: one that ends while Home watches, and one that was
 * already over when Home first read it (the install finished before the page
 * loaded, so no one has looked for the program since). Runs before paint, so
 * the line that says Station is looking replaces "Installer finished" without
 * a frame between.
 */
export function useWatchInstall(
  read: { loaded: boolean; terminal: WatchedTerminal | null | undefined },
  onFinished: () => void,
) {
  const client = usePageKey();
  const callback = useRef(onFinished);
  callback.current = onFinished;
  const { loaded, terminal } = read;
  const id = terminal?.terminalId;
  const status = terminal?.status;
  const exitCode = terminal?.exitCode;
  useLayoutEffect(() => {
    if (!loaded || id === undefined || status !== 'exited' || exitCode !== 0)
      return;
    const seen = lookedFor.get(client) ?? new Set<string>();
    lookedFor.set(client, seen);
    if (seen.has(id)) return;
    seen.add(id);
    callback.current();
  }, [client, loaded, id, status, exitCode]);
}
