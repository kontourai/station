import { useEngineConnectionsQuery } from '@kontourai/station-sdk';

/**
 * When this engine's sign-in was made good after a refusal (epoch ms), so a
 * refusal from before then offers the message again instead of a sign-in. The
 * same list the rest of the app holds, refreshed when an engine's health
 * changes; it reads nothing of its own.
 */
export function useSignInWorkingSince(engineId: string | undefined): number {
  const { data } = useEngineConnectionsQuery({ enabled: Boolean(engineId) });
  const since = data?.find(({ id }) => id === engineId)?.config
    .signInWorkingSince;
  return typeof since === 'string' ? Date.parse(since) : 0;
}
