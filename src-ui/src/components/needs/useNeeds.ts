import {
  type NeedsYou,
  needsYou,
} from '@kontourai/station-contracts/attention';
import { useSchedulerJobs } from '@kontourai/station-sdk';
import { useMemo } from 'react';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { useKeepTrying } from '../../hooks/useKeepTrying';
import { useScopedAttention } from '../../hooks/useScopedAttention';
import type { HomeWorkLanes } from '../../views/home/useHomeWorkLanes';
import type { WorkFactsById } from '../../views/home/work-facts';
import { needsYouHere, useUnsentHere } from '../notifications/unsent-here';
import { useRetainedReadFailure } from '../state/useRetainedReadFailure';
import {
  collectNeeds,
  type Need,
  needsCount,
  signInChats,
} from './needs-model';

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
  /** How many that is, by the bell's own function. */
  count: number;
  /** Whether the bell has answered, or failed to. */
  answered: boolean;
  /** Something could not be read, so the list may be short. It is read again. */
  incomplete: boolean;
  /** Chats an ended sign-in stopped: one request here stands for them all. */
  stoppedBySignIn: ReadonlySet<string>;
  /** The bell's requests, for what must agree with its number. */
  asked: NeedsYou;
} {
  const authority = useHostRequestAuthorityScope();
  const { attention: answer, query } = useScopedAttention(authority);
  // Requests that are not a list were not read: never "nothing waits".
  const unread = answer !== undefined && !Array.isArray(answer.items);
  const attention = unread ? undefined : answer;
  // The bell counts the automations that failed; this says which.
  const jobs = useSchedulerJobs();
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
  const asked = useMemo(() => needsYou(attention), [attention]);
  const unsent = useUnsentHere();
  const needs = collectNeeds({
    lanes,
    workFacts,
    attention: attention?.items,
    jobs: attention?.automationsNeedingYou ? jobs.data : undefined,
    unsent,
    projectNames,
  });
  return {
    stoppedBySignIn,
    asked,
    needs,
    count: attention ? needsYouHere(attention, unsent) : needsCount(needs),
    answered: Boolean(answer || attentionFailure),
    incomplete: Boolean(unread || (attentionFailure && !attention)),
  };
}
