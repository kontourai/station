import { useAnswerSharesQuery } from '@kontourai/station-sdk';
import { useEffect } from 'react';

/**
 * The links to answers as they are now. The Privacy overview counts them and
 * the page behind it lists them, so both read them here.
 */
export function useLiveAnswerShares() {
  const shares = useAnswerSharesQuery({
    refetchOnMount: 'always',
    refetchOnWindowFocus: true,
  });
  const { data, refetch, dataUpdatedAt, isError } = shares;
  // Ask Station for the actual state at the next expiry. Allow for clock
  // skew and cap long timers (the API accepts lifetimes up to 90 days).
  useEffect(() => {
    if (isError || !data || !dataUpdatedAt) return;
    let next = Infinity;
    for (const share of data) {
      if (share.state !== 'active') continue;
      const expiry = Date.parse(share.expiresAt);
      if (Number.isFinite(expiry)) next = Math.min(next, expiry);
    }
    if (!Number.isFinite(next)) return;
    const remaining = next - Date.now();
    const timer = window.setTimeout(
      () => void refetch({ cancelRefetch: false }),
      remaining > 0 ? Math.min(remaining + 100, 2_147_483_647) : 30_000,
    );
    return () => window.clearTimeout(timer);
  }, [data, refetch, dataUpdatedAt, isError]);
  return shares;
}
