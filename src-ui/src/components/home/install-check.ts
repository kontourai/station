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
  useSyncExternalStore,
} from 'react';
import type { EngineRecheck } from '../../hooks/useSystemStatus';

/**
 * Per engine: Station is looking for it, looked and did not see it, or could not
 * look (the look failed, ran out of time, or the host reported nothing from it).
 * Only a look that saw the engine's lookup complete says it is not there.
 */
export type InstallCheck =
  | 'looking'
  | 'not-found'
  | 'could-not-check'
  /**
   * Like `could-not-check`, and asking again will not help until one of the
   * stuck reads settles; a restart clears them all.
   */
  | 'settings-unreadable';

type Checks = Readonly<Record<string, InstallCheck | undefined>>;

/**
 * What each page's looks have found so far, and who is watching them, for as
 * long as its query client lives. A look is written here, not into the Home that
 * started it, so a Home opened again while it is still running shows its result
 * when it arrives.
 */
interface PageChecks {
  checks: Checks;
  listeners: Set<() => void>;
}
const pages = new WeakMap<object, PageChecks>();

function pageChecks(client: object): PageChecks {
  let page = pages.get(client);
  if (!page) {
    page = { checks: {}, listeners: new Set() };
    pages.set(client, page);
  }
  return page;
}

function recordCheck(
  client: object,
  engineId: string,
  check: InstallCheck | undefined,
) {
  const page = pageChecks(client);
  const next = { ...page.checks };
  if (check === undefined) delete next[engineId];
  else next[engineId] = check;
  page.checks = next;
  for (const listener of [...page.listeners]) listener();
}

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

/** What a look that has ended says about one engine. */
function checkAfter(
  engineId: string,
  result: EngineRecheck,
): InstallCheck | undefined {
  if (!result.observed)
    return result.settingsUnreadable
      ? 'settings-unreadable'
      : 'could-not-check';
  const seen = result.engines.find((engine) => engine.engineId === engineId);
  // Not among the engines the look completed for: no evidence either way.
  if (!seen) return 'could-not-check';
  // Found: Home moves on to the engine, and nothing is left to say.
  return seen.detected ? undefined : 'not-found';
}

/**
 * `recheck` looks for the programs again and says what that look saw. Once it
 * has ended, an engine it saw missing (Home is still asking for a choice) reads
 * `not-found`; one it saw moves Home on, and its card is gone; one it could not
 * see reads `could-not-check`, never `not-found`.
 */
export function useInstallCheck(
  recheck: () => Promise<EngineRecheck>,
): InstallCheckState {
  const client = usePageKey();
  const page = pageChecks(client);
  const subscribe = useCallback(
    (onChange: () => void) => {
      page.listeners.add(onChange);
      return () => {
        page.listeners.delete(onChange);
      };
    },
    [page],
  );
  const checks = useSyncExternalStore(
    subscribe,
    () => page.checks,
    () => page.checks,
  );
  const latest = useRef(recheck);
  latest.current = recheck;
  const look = useCallback(
    (engineId: string) => {
      recordCheck(client, engineId, 'looking');
      void latest
        .current()
        .then(
          (result) => checkAfter(engineId, result),
          (): InstallCheck => 'could-not-check',
        )
        .then((check) => recordCheck(client, engineId, check));
    },
    [client],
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
