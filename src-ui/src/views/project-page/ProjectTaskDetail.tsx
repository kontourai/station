import type {
  ProviderWorkItem,
  RelationGraphLink,
  TaskRecord,
} from '@kontourai/station-sdk';
import type { ReactNode } from 'react';
import { useId } from 'react';
import { ActionRow } from '../../components/ActionRow';
import { Button } from '../../components/Button';
import { DetailHeader } from '../../components/DetailHeader';
import { DetailPaneContext } from '../../components/detail-pane-context';
import { WorkflowStatusLine } from '../../components/flow/WorkflowStatusLine';
import { useNavigation } from '../../contexts/NavigationContext';
import { isPlainLeftClick } from '../../utils/attentionOpen';
import { ProjectTaskSharingControl } from './ProjectTaskSharingControl';
import { selectTaskDispatch, type TaskDispatchClaim } from './taskDispatch';

/** Human-readable label for a claim actor (roadmap archive#584, part of epic
 * archive#580, S4) — used by both the local-task guard and the provider-item badge. */
export function actorLabel(actor: {
  runtime: string;
  sessionId: string;
  human?: string | null;
}): string {
  if (actor.human) return actor.human;
  return `${actor.runtime}:${actor.sessionId}`;
}

type ClaimActor = Parameters<typeof actorLabel>[0];

function relationLabel(link: RelationGraphLink): string {
  const target =
    link.targetType === 'session'
      ? link.targetId.replace(/^task-/, '')
      : link.targetId;
  return `${link.relationType.replaceAll('_', ' ')} · ${link.targetType}:${target}`;
}

const KEPT_REASON_TEXT: Record<
  NonNullable<NonNullable<TaskRecord['taskWorktree']>['kept']>['reason'],
  string
> = {
  policy: 'the Project keeps Task worktrees',
  uncommitted: 'it has uncommitted changes',
  unpushed: 'it has unpushed commits',
  'session-running': 'a run in it was still working',
  'unsafe-config': 'its repository config names a program git would run',
  failed: 'cleaning it up failed',
};

/**
 * The detail pane of the Tasks section. The section's own heading is the
 * page's, so the record titles inside it are one level down.
 */
export function TaskDetailPane({ children }: { children: ReactNode }) {
  return (
    <DetailPaneContext.Provider value={{ inDetailPane: true }}>
      {children}
    </DetailPaneContext.Provider>
  );
}

/** A tracker item: read-only, with Start Task as its one action. */
export function ProviderItemDetail({
  item,
  claimActor,
  startPending,
  startError,
  onStart,
}: {
  item: ProviderWorkItem;
  claimActor: ClaimActor | undefined;
  startPending: boolean;
  startError: string;
  onStart: () => void;
}) {
  return (
    <>
      <DetailHeader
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
      {claimActor && (
        <div
          className="project-page__task-detail-meta"
          data-testid="provider-claim-badge"
        >
          Claimed by {actorLabel(claimActor)}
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
}: {
  task: TaskRecord;
  slug: string;
  projectId?: string;
  claim: (TaskDispatchClaim & { actor?: ClaimActor | null }) | undefined;
  claimActor: ClaimActor | undefined;
  workflowMatch:
    | {
        kind: string;
        match: {
          taskSlug: string;
          status: string;
          phase?: string;
          flowRun?: { current_step?: string; open_gate_ids?: string[] };
        };
      }
    | undefined;
  links: RelationGraphLink[];
  dispatchPending: boolean;
  onDispatch: () => void;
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
  // Dispatch is always the action's name; what blocks it is said beside it.
  const reasonIsShown = block === 'no-agent' || claimedByOther;
  return (
    <>
      <DetailHeader
        title={task.title}
        subtitle={task.sessionId ? 'Run linked' : 'No session yet'}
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
              aria-describedby={reasonIsShown ? dispatchReasonId : undefined}
              disabled={block !== null}
              onClick={onDispatch}
            >
              Dispatch
            </Button>
          }
        />
      </DetailHeader>
      {claim?.state === 'claimed-by-me' && (
        <div
          className="project-page__task-detail-meta"
          data-testid="task-claim-badge"
        >
          Claimed by you
        </div>
      )}
      {claimedByOther && claimActor && (
        <div
          className="project-page__task-detail-meta"
          data-testid="task-claim-badge"
          id={dispatchReasonId}
        >
          Claimed by {actorLabel(claimActor)}
        </div>
      )}
      {block === 'no-agent' && (
        <div
          className="project-page__task-detail-meta"
          role="status"
          id={dispatchReasonId}
        >
          Dispatch needs an agent, and this Task has none. See{' '}
          <a
            href={`/projects/${encodeURIComponent(slug)}/edit?section=agents`}
            onClick={(event) => {
              if (!isPlainLeftClick(event)) return;
              event.preventDefault();
              navigate(`/projects/${encodeURIComponent(slug)}/edit`, {
                section: 'agents',
              });
            }}
          >
            Project settings › Agents
          </a>
          .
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
      <details className="project-page__task-record-details">
        <summary>Details</summary>
        <dl className="project-page__task-binding">
          {task.sessionId && (
            <div>
              <dt>Session</dt>
              <dd>{task.sessionId}</dd>
            </div>
          )}
          <div>
            <dt>Working directory</dt>
            <dd>{binding?.workingDirectory ?? 'Unavailable'}</dd>
          </div>
          <div>
            <dt>Git top-level</dt>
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
      </details>
      <ProjectTaskSharingControl
        slug={slug}
        projectId={projectId}
        task={{ id: task.id, createdAt: task.createdAt }}
      />
      <details className="project-page__task-record-details">
        <summary>References</summary>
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
      </details>
    </>
  );
}
