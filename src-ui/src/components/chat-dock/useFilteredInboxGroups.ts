import { matchLinkedPullRequests } from '@kontourai/station-contracts/conversation-pull-request-links';
import { useMemo } from 'react';
import { useLinkedPullRequestsPreview } from '../../hooks/useLinkedPullRequestsPreview';
import type { HomeWorkItem } from '../../views/home/home-view-model';
import type { WorkFacts, WorkFactsById } from '../../views/home/work-facts';
import { useInboxGroups } from './useInboxGroups';

/** Keep query matching in the lazy inbox panels. Home counts only need grouping. */
export function useFilteredInboxGroups(
  items: HomeWorkItem[],
  now: number,
  workFacts: WorkFactsById | undefined,
  query: string,
) {
  const term = query.trim().toLocaleLowerCase();
  // Linked pull requests preview: `5593`, `#5593`, `owner/repo#5593`, a pull
  // request URL or title words also find the chat that links it.
  const pullRequestSearch = useLinkedPullRequestsPreview();
  const { matchingItems, rowFacts } = useMemo(() => {
    if (!term) return { matchingItems: items, rowFacts: workFacts };
    // Put the matching link first for display only. Keep every other link
    // available in the chooser, in its original order.
    let reordered: Map<string, WorkFacts> | undefined;
    const matchingItems = items.filter((item) => {
      const facts = workFacts?.get(item.id);
      const links = facts?.pullRequests;
      const match =
        pullRequestSearch && links && matchLinkedPullRequests(term, links)[0];
      if (match && links) {
        reordered ??= new Map(workFacts);
        reordered.set(item.id, {
          ...facts,
          matchedPullRequest: match,
          pullRequests:
            match === links[0]
              ? links
              : [match, ...links.filter((link) => link !== match)],
        });
      }
      return (
        match ||
        [
          item.title,
          item.projectLabel,
          item.agentLabel,
          item.environmentLabel,
          facts?.station?.label,
        ].some((value) => value?.toLocaleLowerCase().includes(term))
      );
    });
    return { matchingItems, rowFacts: reordered ?? workFacts };
  }, [items, term, workFacts, pullRequestSearch]);
  const groups = useInboxGroups(matchingItems, now, workFacts, Boolean(term));
  return { groups, rowFacts };
}
