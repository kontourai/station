import { pullRequestWording } from '@kontourai/station-contracts/conversation-pull-request-links';
import type { PullRequestReference } from '@kontourai/station-contracts/pull-request-provider';
import { linkConversationPullRequest } from '@kontourai/station-sdk/conversation-pull-request-links';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { userFacingErrorMessage } from '../../utils/errorText';
import { Button } from '../Button';
import {
  conversationPullRequestLinksQueryKey,
  type PullRequestReferenceTarget,
} from './PullRequestReferenceMenu';

/**
 * After a `#` choice the chat is not linked to, offer the link once. Linking
 * uses the conversation link store, so the pull requests pane and Details
 * show it; declining changes nothing.
 */
export function PullRequestLinkOffer({
  target,
  reference,
  onDone,
}: {
  target: PullRequestReferenceTarget;
  reference: PullRequestReference;
  onDone: () => void;
}) {
  const queryClient = useQueryClient();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const scope = target.requestScope;
  const link = async () => {
    if (pending || !scope.isCurrent()) return;
    setPending(true);
    setError(null);
    try {
      await linkConversationPullRequest(
        scope.apiBase,
        target.conversationId,
        {
          provider: reference.provider,
          host: reference.host,
          repository: {
            owner: reference.repository.owner,
            name: reference.repository.name,
          },
          ref: reference.ref,
        },
        { requestScope: scope },
      );
      if (!scope.isCurrent()) return;
      void queryClient.invalidateQueries({
        queryKey: conversationPullRequestLinksQueryKey(target),
      });
      onDone();
    } catch (failure) {
      if (scope.isCurrent())
        setError(
          failure instanceof Error
            ? userFacingErrorMessage(failure)
            : 'Pull request link failed',
        );
    } finally {
      if (scope.isCurrent()) setPending(false);
    }
  };
  return (
    <p
      className="chat-input__next-turn-notice"
      data-testid="pull-request-link-offer"
    >
      {error ?? `Link ${pullRequestWording(reference).reference} to this chat?`}{' '}
      <Button onClick={() => void link()} disabled={pending}>
        {pending ? 'Linking…' : error ? 'Try again' : 'Link'}
      </Button>
      <Button variant="ghost" onClick={onDone} disabled={pending}>
        Not now
      </Button>
    </p>
  );
}
