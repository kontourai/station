import { pullRequestWording } from '@kontourai/station-contracts/conversation-pull-request-links';
import type { TaskPullRequestFact } from '@kontourai/station-contracts/task-lane';
import { toastStore } from '../../contexts/ToastContext';
import { useOpenPullRequestInRegion } from '../../contexts/useOpenInRegion';

export function useTaskPullRequestOpen(projectId?: string) {
  const openInRegion = useOpenPullRequestInRegion();
  return (
    pullRequest: Pick<
      TaskPullRequestFact,
      'provider' | 'host' | 'repository' | 'ref'
    >,
    url?: string,
  ) => {
    const opened = openInRegion?.(
      {
        host: pullRequest.host,
        owner: pullRequest.repository.owner,
        repository: pullRequest.repository.name,
        ref: pullRequest.ref,
      },
      projectId ?? null,
    );
    if (opened?.ok) return;
    if (url && URL.canParse(url) && new URL(url).protocol === 'https:')
      window.open(url, '_blank', 'noopener,noreferrer');
    // A GitLab merge request is named as one (#4834).
    else
      toastStore.show(
        `This ${pullRequestWording(pullRequest).noun} can’t be opened here.`,
        { tone: 'warning' },
      );
  };
}
