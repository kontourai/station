import { taskWorkingDirectory } from '@kontourai/station-contracts/task-graph';
import type { WorkflowTaskJoinResult } from '@kontourai/station-contracts/workflow';
import type {
  ProviderWorkItem,
  RelationGraphLink,
  TaskRecord,
  WorkflowTaskSummaryVM,
} from '@kontourai/station-sdk';
import { type ReactNode, useId, useState } from 'react';
import { ActionRow } from '../../components/ActionRow';
import { Button } from '../../components/Button';
import { DetailHeader } from '../../components/DetailHeader';
import { DisclosureToggle } from '../../components/DisclosureToggle';
import { DetailPaneContext } from '../../components/detail-pane-context';
import { WorkflowStatusLine } from '../../components/flow/WorkflowStatusLine';
import { IconButton } from '../../components/IconButton';
import { CloseGlyph } from '../../components/icons/Glyph';
import { StatusChip } from '../../components/StatusChip';
import { useNavigation } from '../../contexts/NavigationContext';
import './ProjectTaskDetail.css';
import { ProjectTaskSharingControl } from './ProjectTaskSharingControl';
import { selectTaskDispatch, type TaskDispatchClaim } from './taskDispatch';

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

/** One relation in words: what it is and what kind of thing it points at. */
function relationLabel(link: RelationGraphLink): string {
  const kind = link.targetType === 'session' ? 'run' : link.targetType;
  return `${link.relationType.replaceAll('_', ' ')} · ${kind}`;
}

/** A folded section: a toggle and a region that stays in the page, hidden. */
function Fold({ label, children }: { label: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const regionId = useId();
  return (
    <div className="task-detail__fold">
      <DisclosureToggle
        expanded={open}
        onToggle={() => setOpen((current) => !current)}
        controls={regionId}
        className="task-detail__fold-toggle"
      >
        {label}
      </DisclosureToggle>
      <div id={regionId} hidden={!open} className="task-detail__fold-body">
        {children}
      </div>
    </div>
  );
}

const KEPT_REASON_TEXT: Record<
  NonNullable<NonNullable<TaskRecord['taskWorktree']>['kept']>['reason'],
  string
> = {
  policy: 'the Project keeps Task worktrees',
  uncommitted: 'it has uncommitted changes',
  unpushed: 'it has unpushed commits',
  'branch-recreated': 'its branch was recreated during cleanup',
  'session-running': 'a run in it was still working',
  'checked-out-elsewhere': 'another checkout needs the branch',
  'unsafe-config': 'its repository config names a program git would run',
  failed: 'cleaning it up failed',
};

/** #5869: why a Task an automation rule started is not dispatched again here. */
const AUTOMATION_TASK_DISPATCH_REASON =
  'An automation rule started this Task, so its work stays in the rule’s chat.';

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

/** A local Task: who holds it, whether Dispatch works, and its records. */
export function LocalTaskDetail({
  task,
  slug,
  projectId,
  claim,
  claimActor,
  workflowMatch,
  links,
  dispatchPending,
  onDispatch,
  onCloseDetails,
  dispatchError,
  automationNewItems = false,
}: {
  task: TaskRecord;
  slug: string;
  projectId?: string;
  claim: (TaskDispatchClaim & { actor?: ClaimActor | null }) | undefined;
  claimActor: ClaimActor | undefined;
  workflowMatch: WorkflowTaskJoinResult<WorkflowTaskSummaryVM> | undefined;
  links: RelationGraphLink[];
  dispatchPending: boolean;
  onDispatch: () => void;
  /** Offered where the pane is a drill-in the reader can leave. */
  onCloseDetails?: () => void;
  /** Why the last Dispatch of this Task was refused, shown with the Task. */
  dispatchError?: ReactNode;
  /** #5869: whether the new item triggers preview is on. */
  automationNewItems?: boolean;
}) {
  const { navigate } = useNavigation();
  const dispatchReasonId = useId();
  const binding = task.workspaceBinding;
  const block = selectTaskDispatch({
    task,
    claim,
    pending: dispatchPending,
  });
  const claimedByOther = claim?.state === 'claimed-by-other';
  // #5869: a Task an automation rule started is not dispatched again.
  const automationStarted =
    automationNewItems && task.createdBy === 'automation-rule';
  // One description, from the block that was chosen: the element it names is
  // the one rendered below, so two elements can never share the id.
  const reasonId =
    automationStarted || block === 'no-agent' || block === 'claimed-by-other'
      ? dispatchReasonId
      : undefined;
  return (
    <>
      <DetailHeader
        variant="inset"
        title={task.title}
        subtitle={task.sessionId ? 'Has a run' : 'Not started'}
      >
        <ActionRow
          overflowLabel="More Task actions"
          secondary={
            <Button
              onClick={() => navigate(`/tasks/${encodeURIComponent(task.id)}`)}
            >
              Open Task
            </Button>
          }
          primary={
            <Button
              aria-describedby={reasonId}
              disabled={block !== null || automationStarted}
              onClick={onDispatch}
            >
              Dispatch
            </Button>
          }
        />
        {onCloseDetails ? (
          <IconButton
            aria-label="Close details"
            className="task-detail__close"
            onClick={onCloseDetails}
          >
            <CloseGlyph />
          </IconButton>
        ) : null}
      </DetailHeader>
      {claim?.state === 'claimed-by-me' && (
        <div
          className="project-page__task-detail-meta"
          data-testid="task-claim-badge"
        >
          Claimed by you
        </div>
      )}
      {claimedByOther && (
        <div
          className="task-detail__reason"
          data-testid="task-claim-badge"
          id={
            !automationStarted && block === 'claimed-by-other'
              ? dispatchReasonId
              : undefined
          }
        >
          <StatusChip tone="caution">{claimedLabel(claimActor)}</StatusChip>
        </div>
      )}
      {automationStarted ? (
        <div
          className="task-detail__reason"
          role="status"
          id={dispatchReasonId}
        >
          {AUTOMATION_TASK_DISPATCH_REASON}
        </div>
      ) : null}
      {!automationStarted && block === 'no-agent' && (
        <div
          className="task-detail__reason"
          role="status"
          id={dispatchReasonId}
        >
          <StatusChip tone="caution">Needs an agent</StatusChip>
          <span aria-hidden="true">·</span>
          <Button
            variant="ghost"
            tone="link"
            size="sm"
            onClick={() =>
              navigate(`/projects/${encodeURIComponent(slug)}/edit`, {
                section: 'agents',
              })
            }
          >
            Choose agent
          </Button>
        </div>
      )}
      {workflowMatch && (
        <WorkflowStatusLine
          entry={{
            taskSlug: workflowMatch.match.taskSlug,
            status: workflowMatch.match.status,
            phase: workflowMatch.match.phase,
            currentStep: workflowMatch.match.flowRun?.current_step,
            openGateIds: workflowMatch.match.flowRun?.open_gate_ids,
            matchKind: workflowMatch.kind,
          }}
        />
      )}
      {dispatchError ? (
        <div className="project-page__task-dispatch-error" role="alert">
          {dispatchError}
        </div>
      ) : null}
      <Fold label="Details">
        <dl className="project-page__task-binding">
          {task.sessionId && (
            <div>
              <dt>Session</dt>
              <dd>{task.sessionId}</dd>
            </div>
          )}
          <div>
            <dt>Working directory</dt>
            <dd>{taskWorkingDirectory(task) ?? 'Unavailable'}</dd>
          </div>
          <div>
            <dt>Project Git top-level</dt>
            <dd>{binding?.repoRoot ?? 'Unavailable'}</dd>
          </div>
          <div>
            <dt>Worktree</dt>
            <dd>
              {task.taskWorktreeUnknown
                ? 'Unknown (worktree record unreadable)'
                : (task.taskWorktree?.path ??
                  binding?.worktreePath ??
                  'Unavailable')}
            </dd>
          </div>
          <div>
            <dt>Branch</dt>
            <dd>
              {task.taskWorktreeUnknown
                ? 'Unknown (worktree record unreadable)'
                : (task.taskWorktree?.branch ??
                  binding?.branch ??
                  'Unavailable')}
            </dd>
          </div>
          {task.taskWorktree?.kept ? (
            <div>
              <dt>Kept</dt>
              <dd>
                {task.taskWorktree.kept.detail ??
                  KEPT_REASON_TEXT[task.taskWorktree.kept.reason]}
              </dd>
            </div>
          ) : null}
          <div>
            <dt>Agent</dt>
            <dd>{task.agentId ?? 'Unavailable'}</dd>
          </div>
        </dl>
      </Fold>
      <ProjectTaskSharingControl
        slug={slug}
        projectId={projectId}
        task={{ id: task.id, createdAt: task.createdAt }}
      />
      <Fold label="References">
        <div className="project-page__relation-timeline">
          {links.length === 0 ? (
            <div className="project-page__task-empty">
              No relations recorded.
            </div>
          ) : (
            links.map((link) => (
              <div className="project-page__relation-row" key={link.id}>
                <span className="project-page__relation-dot" />
                <span>{relationLabel(link)}</span>
              </div>
            ))
          )}
        </div>
      </Fold>
    </>
  );
}
