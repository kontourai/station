/**
 * install-check — what Home does when an installer it started finishes.
 *
 * The finish is watched by Home itself, not by the dialog that shows the
 * installer: closing the dialog does not stop an install, so the look for the
 * program afterwards cannot depend on the dialog still being open. One finished
 * attempt gets one look, whether the dialog is open or closed.
 */

import { useCallback, useLayoutEffect, useRef, useState } from 'react';

/** Per engine: Station is looking for it, or looked and did not find it. */
export type InstallCheck = 'looking' | 'not-found';

export interface InstallCheckState {
  checks: Readonly<Record<string, InstallCheck | undefined>>;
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
  const [checks, setChecks] = useState<
    Readonly<Record<string, InstallCheck | undefined>>
  >({});
  const latest = useRef(recheck);
  latest.current = recheck;
  const look = useCallback((engineId: string) => {
    setChecks((current) => ({ ...current, [engineId]: 'looking' }));
    void latest
      .current()
      .catch(() => undefined)
      .finally(() =>
        setChecks((current) => ({ ...current, [engineId]: 'not-found' })),
      );
  }, []);
  return { checks, look };
}

interface WatchedTerminal {
  terminalId: string;
  status: 'starting' | 'running' | 'exited' | 'failed';
  exitCode: number | null;
}

/**
 * Calls `onFinished` once for each attempt that exits 0 after this watcher's
 * first read. An attempt that was already over at that first read is old news
 * (an earlier visit's), so it is never looked for again. Runs before paint, so
 * the line that says Station is looking replaces "Installer finished" without
 * a frame between.
 */
export function useWatchInstall(
  read: { loaded: boolean; terminal: WatchedTerminal | null | undefined },
  onFinished: () => void,
) {
  const first = useRef<{ over: string | null } | null>(null);
  const handled = useRef<string | null>(null);
  const callback = useRef(onFinished);
  callback.current = onFinished;
  const { loaded, terminal } = read;
  const id = terminal?.terminalId;
  const status = terminal?.status;
  const exitCode = terminal?.exitCode;
  useLayoutEffect(() => {
    if (!loaded) return;
    const over = status === 'exited' || status === 'failed';
    if (first.current === null) {
      first.current = { over: over && id !== undefined ? id : null };
      return;
    }
    if (
      id !== undefined &&
      status === 'exited' &&
      exitCode === 0 &&
      id !== first.current.over &&
      id !== handled.current
    ) {
      handled.current = id;
      callback.current();
    }
  }, [loaded, id, status, exitCode]);
}
