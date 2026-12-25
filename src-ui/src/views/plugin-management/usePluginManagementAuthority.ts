import { type QueryClient, useQueryClient } from '@tanstack/react-query';
import { useCallback, useSyncExternalStore } from 'react';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';

/**
 * The shell recovery query's key prefix (`app-shell/useShellRecovery.ts`).
 * Read from the cache rather than importing that module: importing it here
 * would split it out of the shell boot chunk into one more request before
 * Home paints. `usePluginManagementAuthority.test.tsx` pins the two together.
 */
const SHELL_RECOVERY_QUERY_KEY = 'shell-recovery';
/** As many failed answers in a row as the shell waits before it says so. */
const TELL_AFTER_FAILURES = 5;

type ShellRecovery =
  | { kind: 'unsupported' }
  | { kind: 'supported'; bootRequested: boolean; canManage: boolean };

/**
 * Whether this viewer may install, update, recover, remove, configure, grant
 * permissions to, or turn off a plugin: the operator in person or one of
 * their own devices. The server answers it (`canManage` on
 * `GET /api/plugins/safe-mode`, the same check every lifecycle write runs),
 * and the shell read it before opening, so this only reads that cached
 * answer and costs no request.
 *
 * It decides which controls are shown, never what is allowed: every route
 * re-checks. A host that predates the signal (`unsupported`) keeps its
 * controls, as it did. An answer that is not there yet is `undefined`:
 * loading, never "not the operator", so the operator is not shown "Ask to
 * add" while it settles.
 */
export function usePluginManagementAuthority(): boolean | undefined {
  const recovery = useShellRecoveryCache((client, key) =>
    client.getQueryData<ShellRecovery>(key),
  );
  if (!recovery) return undefined;
  if (recovery.kind === 'unsupported') return true;
  return recovery.canManage === true;
}

/**
 * When the shell opened without an answer to its check (a connection it
 * admitted before), the answer above stays unknown while the shell goes on
 * asking. Once that takes long, this asks at once instead of after the current
 * pause; `undefined` until then.
 */
export function usePluginManagementAuthorityTryNow(): (() => void) | undefined {
  const client = useQueryClient();
  const key = useShellRecoveryKey();
  const takesLong = useShellRecoveryCache(
    (cache, current) =>
      (cache.getQueryState(current)?.fetchFailureCount ?? 0) >=
        TELL_AFTER_FAILURES && cache.getQueryData(current) === undefined,
  );
  return takesLong
    ? () =>
        void client
          .cancelQueries({ queryKey: key, exact: true })
          .then(() => client.refetchQueries({ queryKey: key, exact: true }))
    : undefined;
}

function useShellRecoveryKey() {
  const scope = useHostRequestAuthorityScope();
  return [SHELL_RECOVERY_QUERY_KEY, scope?.apiBase, scope?.authorityKey];
}

/** A cache read, not a query: an observer with no queryFn would log on every
 * render in development and overwrite the shell query's options. */
function useShellRecoveryCache<T>(
  read: (client: QueryClient, key: unknown[]) => T,
): T {
  const client = useQueryClient();
  const key = useShellRecoveryKey();
  const subscribe = useCallback(
    (onChange: () => void) => client.getQueryCache().subscribe(onChange),
    [client],
  );
  return useSyncExternalStore(subscribe, () => read(client, key));
}
