import type { ProviderWorkItem } from '@kontourai/station-sdk';
import type { ReactNode } from 'react';
import { ActionRow } from '../../components/ActionRow';
import { Button } from '../../components/Button';
import { DetailHeader } from '../../components/DetailHeader';
import { DetailPaneContext } from '../../components/detail-pane-context';
import './ProjectTaskDetail.css';

type ClaimActor = {
  runtime: string;
  sessionId: string;
  human?: string | null;
};

/**
 * Who holds a claim, in words a person uses: their name when the claim has one,
 * else "elsewhere". Never the runtime and session ids the claim is stored
 * under, so there are two wordings and no third.
 */
function claimedLabel(actor: ClaimActor | undefined): string {
  return actor?.human ? `Claimed by ${actor.human}` : 'Claimed elsewhere';
}

/**
 * The detail pane of the Tasks section. The section's own heading is the
 * page's, so the record titles inside it are one level down.
 */

export function TaskDetailPane({ children }: { children: ReactNode }) {
  return (
    <DetailPaneContext.Provider value={{ inDetailPane: true }}>
      <div className="task-detail__body">{children}</div>
    </DetailPaneContext.Provider>
  );
}

/** A tracker item: read-only, with Start Task as its one action. */
export function ProviderItemDetail({
  item,
  claimed,
  claimActor,
  startPending,
  startError,
  onStart,
}: {
  item: ProviderWorkItem;
  /** The item's claim is held, whether or not the actor's details came. */
  claimed: boolean;
  claimActor: ClaimActor | undefined;
  startPending: boolean;
  startError: string;
  onStart: () => void;
}) {
  return (
    <>
      <DetailHeader
        variant="inset"
        title={item.title}
        titleAccessory={
          <span
            className="project-page__task-row-chip"
            data-testid="source-chip-detail"
          >
            {item.provider.label}
          </span>
        }
        subtitle={`${item.status} · read-only`}
      >
        {item.workItemRef ? (
          <ActionRow
            overflowLabel="More item actions"
            primary={
              <Button
                className="project-page__start-task"
                variant="secondary"
                pending={startPending}
                pendingLabel="Starting…"
                onClick={onStart}
              >
                Start Task
              </Button>
            }
          />
        ) : null}
      </DetailHeader>
      {item.url && (
        <div className="project-page__task-detail-meta">
          <a href={item.url} target="_blank" rel="noreferrer">
            {item.url}
          </a>
        </div>
      )}
      {claimed && (
        <div
          className="project-page__task-detail-meta"
          data-testid="provider-claim-badge"
        >
          {claimedLabel(claimActor)}
        </div>
      )}
      {startError ? (
        <p className="project-page__task-detail-meta" role="alert">
          Couldn’t start a Task from this item. {startError}
        </p>
      ) : (
        <div className="project-page__task-empty">
          {item.workItemRef
            ? 'Start Task copies this item’s description and latest comments into a new Task, or opens the item’s open Task.'
            : 'This item has no tracker reference, so a Task can’t be started from it.'}
        </div>
      )}
    </>
  );
}
