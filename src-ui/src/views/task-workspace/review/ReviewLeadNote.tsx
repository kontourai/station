import type { TaskReviewLeadTurn } from '@kontourai/station-contracts/task-review';
import { getAssistantQuoteSource } from '@kontourai/station-sdk/quote-source';
import { useState } from 'react';
import { ActionRow } from '../../../components/ActionRow';
import { Button } from '../../../components/Button';
import { useGuardedChatReveal } from '../../../components/chat/useGuardedChatReveal';
import { useHostRequestAuthorityScope } from '../../../contexts/ApiBaseContext';
import { navigationStore } from '../../../contexts/navigation-store';
import { revealChatMessage } from '../../../lib/chat-message-link';

/** A sent comment whose Agent ended its turn with no reply here: where to look. */
export function ReviewLeadNote({
  turn,
  onRetry,
  onResolve,
  disabled,
}: {
  turn: TaskReviewLeadTurn;
  onRetry?: () => void;
  onResolve?: () => void;
  disabled?: boolean;
}) {
  const scope = useHostRequestAuthorityScope();
  const revealChat = useGuardedChatReveal();
  const [opening, setOpening] = useState(false);
  async function openAnswer() {
    if (!scope?.isCurrent()) return;
    setOpening(true);
    // A turn that ended with no text has no answer to land on, only its chat.
    const messageId = await getAssistantQuoteSource(
      scope.apiBase,
      turn.sessionId,
      turn.turnId,
      { requestScope: scope },
    ).then(
      (source) => source.messageId,
      () => undefined,
    );
    setOpening(false);
    revealChat({
      admit: () => scope.isCurrent(),
      open: () =>
        navigationStore.navigate(window.location.pathname, {
          chat: turn.sessionId,
        }),
      after: () => {
        if (messageId) revealChatMessage(messageId);
      },
    });
  }
  return (
    // Its own item: a right-click elsewhere on the thread is the thread's.
    <div className="review-lead-note" data-row-menu="">
      <p role="status">
        {turn.agentName}{' '}
        {turn.state === 'finished'
          ? 'finished without replying here'
          : 'stopped before replying here'}
      </p>
      <ActionRow
        primaryFirst
        overflowLabel="More comment actions"
        primary={
          <Button
            size="sm"
            pending={opening}
            onClick={() => void openAnswer()}
            disabled={!scope}
          >
            Open chat
          </Button>
        }
        secondary={
          onRetry ? (
            <Button
              size="sm"
              variant="ghost"
              disabled={disabled}
              onClick={onRetry}
            >
              Retry
            </Button>
          ) : (
            onResolve && (
              <Button
                size="sm"
                variant="ghost"
                disabled={disabled}
                onClick={onResolve}
              >
                Resolve
              </Button>
            )
          )
        }
        overflow={
          onRetry && onResolve
            ? [
                {
                  key: 'resolve',
                  label: 'Resolve',
                  disabled,
                  onSelect: onResolve,
                },
              ]
            : []
        }
      />
    </div>
  );
}
