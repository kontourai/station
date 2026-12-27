import { useMemo } from 'react';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { useKeepTrying } from '../../hooks/useKeepTrying';
import { useScopedAttention } from '../../hooks/useScopedAttention';
import type { HomeWorkLanes } from '../../views/home/useHomeWorkLanes';
import type { WorkFactsById } from '../../views/home/work-facts';
import { useRetainedReadFailure } from '../state/useRetainedReadFailure';
import { collectNeeds, type Need, signInChats } from './needs-model';

/**
 * Everything that asks something of the person, from the bell's own read, with
 * the names of the chats the caller's lanes know. A read that fails is tried
 * again until it answers.
 */
export function useNeeds({
  lanes,
  workFacts,
  projects,
}: {
  lanes: HomeWorkLanes;
  workFacts?: WorkFactsById;
  projects: readonly { slug: string; name?: string }[];
}): {
  needs: Need[];
  /** Whether the bell has answered, or failed to. */
  answered: boolean;
  /** Something could not be read, so the list may be short. It is read again. */
  incomplete: boolean;
  /** Chats an ended sign-in stopped: one request here stands for them all. */
  stoppedBySignIn: ReadonlySet<string>;
} {
  const authority = useHostRequestAuthorityScope();
  const { attention: answer, query } = useScopedAttention(authority);
  // Requests that are not a list were not read: never "nothing waits".
  const unread = answer !== undefined && !Array.isArray(answer.items);
  const attention = unread ? undefined : answer;
  const attentionFailure = useRetainedReadFailure(query, { held: true });
  const projectNames = useMemo(
    () => new Map(projects.map(({ slug, name }) => [slug, name || slug])),
    [projects],
  );
  useKeepTrying(unread || attentionFailure?.retryable === true, () => {
    void query.refetch();
  });
  const stoppedBySignIn = useMemo(
    () => signInChats(attention?.items),
    [attention],
  );
  return {
    stoppedBySignIn,
    needs: collectNeeds({
      lanes,
      workFacts,
      attention: attention?.items,
      projectNames,
    }),
    answered: Boolean(answer || attentionFailure),
    incomplete: Boolean(unread || (attentionFailure && !attention)),
  };
}
