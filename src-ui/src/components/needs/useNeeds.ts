import { useSchedulerJobs } from '@kontourai/station-sdk';
import { useMemo } from 'react';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { useKeepTrying } from '../../hooks/useKeepTrying';
import { useScopedAttention } from '../../hooks/useScopedAttention';
import { listRead } from '../../lib/list-read';
import type { HomeWorkLanes } from '../../views/home/useHomeWorkLanes';
import type { WorkFactsById } from '../../views/home/work-facts';
import { useRetainedReadFailure } from '../state/useRetainedReadFailure';
import { collectNeeds, type Need } from './needs-model';

/**
 * Everything that waits for the person, from the one place each kind is
 * known: work from the caller's lanes, requests from the bell's own read, and
 * automations. Home and the Inbox list the same things because of it. A read
 * that fails is tried again until it answers.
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
  /** Whether requests and automations have answered, or failed to. */
  answered: boolean;
  /** Something could not be read, so the list may be short. It is read again. */
  incomplete: boolean;
} {
  const authority = useHostRequestAuthorityScope();
  const { attention: answer, query } = useScopedAttention(authority);
  // Requests that are not a list were not read: never "nothing waits".
  const unread = answer !== undefined && !Array.isArray(answer.items);
  const attention = unread ? undefined : answer;
  const jobs = listRead(useSchedulerJobs());
  const attentionFailure = useRetainedReadFailure(query, { held: true });
  const jobsFailure = useRetainedReadFailure(jobs, { held: true });
  const projectNames = useMemo(
    () => new Map(projects.map(({ slug, name }) => [slug, name || slug])),
    [projects],
  );
  useKeepTrying(unread || attentionFailure?.retryable === true, () => {
    void query.refetch();
  });
  useKeepTrying(jobsFailure?.retryable === true, () => {
    void jobs.refetch();
  });
  return {
    needs: collectNeeds({
      lanes,
      workFacts,
      jobs: jobs.data,
      attention: attention?.items,
      projectNames,
    }),
    answered: Boolean(
      (answer || attentionFailure) && (jobs.data || jobsFailure),
    ),
    incomplete: Boolean(
      unread || (attentionFailure && !attention) || (jobsFailure && !jobs.data),
    ),
  };
}
