import { useQueryClient } from '@kontourai/station-sdk';
import {
  EngineAccountRequestError,
  useEngineAccountsQuery,
} from '@kontourai/station-sdk/engine-accounts';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import {
  type BackgroundStatusOutcome,
  useBackgroundStatusReconciliation,
} from '../../hooks/useBackgroundStatusReconciliation';
import {
  isAccountSignInEngine,
  SIGN_IN_QUERIES,
} from './account-sign-in-engine';

/** Often while they may be signing in, then once a minute for 20 minutes. */
const LOOKS_MS = [
  ...Array<number>(7).fill(15_000),
  ...Array<number>(20).fill(60_000),
];

/**
 * While a missing sign-in is on screen: finds out by itself that the person
 * signed in somewhere else, in a terminal or on another device. It asks the one
 * engine, and has the rest read again unless that is still signed out.
 */
export function useSignInElsewhere(engineId: string): void {
  const scope = useHostRequestAuthorityScope();
  const queryClient = useQueryClient();
  const asks = Boolean(scope) && isAccountSignInEngine(engineId);
  const { refetch } = useEngineAccountsQuery(
    engineId,
    scope ?? { apiBase: '', authorityKey: '' },
    asks,
  );
  useBackgroundStatusReconciliation({
    active: true,
    resetKey: engineId,
    initialDelayMs: asks ? 15_000 : null,
    intervalsMs: LOOKS_MS,
    recheckOnFocus: true,
    eventDebounceMs: 1_500,
    check: async (): Promise<BackgroundStatusOutcome> => {
      if (document.visibilityState === 'hidden') return 'pending';
      if (asks) {
        const { data, error } = await refetch();
        // Whoever may not read the accounts has the rest read again instead.
        const mayNotRead =
          error instanceof EngineAccountRequestError && error.status === 403;
        if (error && !mayNotRead) return 'pending';
        const active = data?.activeProfileRef ?? null;
        const account = data?.accounts.find(({ ref }) => ref === active);
        if (account?.authState === 'unauthenticated') return 'pending';
      }
      await Promise.all(
        SIGN_IN_QUERIES.map((queryKey) =>
          queryClient.invalidateQueries({ queryKey }),
        ),
      );
      // Never settled: the engines' own answer can be a little older, and this
      // ends with the line that asked for it.
      return 'pending';
    },
  });
}
