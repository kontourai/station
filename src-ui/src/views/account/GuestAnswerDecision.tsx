import type { SharedAnswerDecisions } from '@kontourai/station-contracts/task-room-work';
import {
  acceptSharedAnswer,
  type SharedTaskRoomResultSummary,
} from '@kontourai/station-sdk/client';
import { useState } from 'react';
import { Button } from '../../components/Button';
import { StatusChip } from '../../components/StatusChip';
import { copyToClipboard } from '../../lib/clipboard';
import { sharedWorkPath } from './account-entry-continuation';
import type { GuestAgentRead } from './GuestTaskAgent';

export function GuestAnswerDecision({
  apiBase,
  shareId,
  principalId,
  source,
  review,
  latest,
  read,
  refresh,
}: {
  apiBase: string;
  shareId: string;
  principalId: string;
  source: SharedTaskRoomResultSummary;
  review: SharedAnswerDecisions;
  latest: boolean;
  read: GuestAgentRead;
  refresh(): Promise<void>;
}) {
  const [state, setState] = useState<'idle' | 'saving' | 'unknown'>('idle');
  const [copied, setCopied] = useState<boolean>();
  const { reference, requesterId, agentId, modelId } = source;
  const accepted = review.accepted.find(
    (item) => item.reference.conversationId === reference.conversationId,
  );
  const exact =
    accepted &&
    accepted.reference.sessionId === reference.sessionId &&
    accepted.reference.originSessionId === reference.originSessionId &&
    accepted.reference.turnId === reference.turnId &&
    accepted.reference.sequence === reference.sequence &&
    accepted.reference.proposalDigest === reference.proposalDigest &&
    accepted.reference.contentDigest === reference.contentDigest;
  async function accept() {
    setState('saving');
    try {
      await read(undefined, (options) =>
        acceptSharedAnswer(apiBase, reference, principalId, options),
      );
      await refresh();
      setState('idle');
    } catch {
      setState('unknown');
      await refresh();
    }
  }
  return (
    <>
      <div className="guest-agent__row guest-agent__actions">
        {exact ? (
          <>
            <StatusChip role="status">
              Accepted by{' '}
              {accepted.approverId === principalId ? 'you' : 'a teammate'}
            </StatusChip>
            <Button
              variant="ghost"
              onClick={async () => {
                const path = sharedWorkPath({
                  projectId: reference.projectId,
                  shareId,
                  accepted: reference.proposalDigest,
                });
                setCopied(await copyToClipboard(new URL(path, apiBase).href));
              }}
            >
              Copy decision link
            </Button>
            {copied !== undefined && (
              <p role="status">
                {copied
                  ? 'Link copied. Recipients still need access to this answer.'
                  : 'Could not copy the decision link.'}
              </p>
            )}
          </>
        ) : accepted ? (
          <StatusChip>Another version was accepted</StatusChip>
        ) : !latest ? (
          <StatusChip>Newer answer available</StatusChip>
        ) : (
          review.canApprove && (
            <>
              {state === 'unknown' && (
                <p role="status">
                  Acceptance unconfirmed. Check the latest answer and your
                  access.
                </p>
              )}
              <Button
                disabled={state === 'saving'}
                onClick={() => void accept()}
              >
                {state === 'saving' ? 'Accepting…' : 'Accept this answer'}
              </Button>
            </>
          )
        )}
      </div>
      <details>
        <summary>Answer details</summary>
        <p>Requested by {requesterId === principalId ? 'you' : requesterId}</p>
        <p>
          {agentId} · {modelId} · Local Ollama on this Station
        </p>
        <dl>
          <dt>Model access</dt>
          <dd>Text only</dd>
          <dt>Funding</dt>
          <dd>Details unavailable</dd>
          <dt>Independent checks</dt>
          <dd>None attached</dd>
        </dl>
        {exact && (
          <p>
            Accepted by {accepted.approverId} ·{' '}
            {new Date(accepted.acceptedAt).toLocaleString()}
          </p>
        )}
        <p>
          Publication {reference.sequence} · SHA-256 {reference.contentDigest}
        </p>
      </details>
    </>
  );
}
