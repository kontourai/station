import { useMemo } from 'react';
import type { useHostRequestAuthorityScope } from '../contexts/ApiBaseContext';
import { useScopedAttention } from './useScopedAttention';

/** The chats that ask this person something now: an approval or a question. */
export function useWaitingChats(
  authority: ReturnType<typeof useHostRequestAuthorityScope>,
  enabled: boolean,
): ReadonlySet<string> {
  const { attention } = useScopedAttention(authority, enabled);
  return useMemo(
    () =>
      new Set(
        enabled
          ? (attention?.items ?? []).flatMap((item) =>
              item.kind === 'approval' || item.kind === 'needs_input'
                ? (item.sessionId ?? [])
                : [],
            )
          : [],
      ),
    [attention, enabled],
  );
}
