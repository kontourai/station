import {
  pullRequestListWording,
  pullRequestWording,
} from '@kontourai/station-contracts/conversation-pull-request-links';
import {
  type TaskGraph,
  type TaskKeptDeclaredPullRequest,
  type TaskRecord,
  taskStatusLabel,
} from '@kontourai/station-contracts/task-graph';
import { type TaskBoardDerivation } from '@kontourai/station-contracts/task-lane';
import {
  getJson,
  mutateJson,
  readEnvelopeOrThrow,
  useTaskTurnReferencesQuery,
} from '@kontourai/station-sdk';
import {
  refetchAuthoritativeProjectTaskRoomDocument,
  usePlanProjectTaskRoomEditMutation,
  useProjectTaskRoomDocumentQuery,
  useSubmitProjectTaskRoomBatchMutation,
} from '@kontourai/station-sdk/project-task-rooms';
import { useTaskOutputsQuery } from '@kontourai/station-sdk/task-outputs';
import { randomCorrelationId } from '@kontourai/station-shared/random-id';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  ActionOverflowMenu,
  type OverflowMenuHandle,
} from '../../components/ActionOverflowMenu';
import { Button } from '../../components/Button';
import { LazyMarkdown } from '../../components/chat/LazyMarkdown';
import { DisclosureToggle } from '../../components/DisclosureToggle';
import { ArrowDownGlyph, ChecklistGlyph } from '../../components/icons/Glyph';
import { LazyTaskMarkdown } from '../../components/LazyTaskMarkdown';
import { PageSection } from '../../components/PageSection';
import { PageFrameActions, usePageHeader } from '../../components/page-frame';
import { StatusChip } from '../../components/StatusChip';
import { Empty, SkeletonBlock, SkeletonList } from '../../components/state';
import {
  AttachedNotice,
  triesFrom,
} from '../../components/state/AttachedNotice';
import { Tag } from '../../components/Tag';
import { WriteOutcome } from '../../components/WriteOutcome';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { openChatsStore } from '../../contexts/open-chats-store';
import { useContextMenuGesture } from '../../hooks/useContextMenuGesture';
import { useIsMobile } from '../../hooks/useIsMobile';
import { copyToClipboard } from '../../lib/clipboard';
import { describeStationFailure } from '../../utils/stationFailure';
import { ProjectTaskRoomPresence } from '../../workspace-panes/ProjectTaskRoomPresence';
import { ProjectTaskRoomPresenceNotice } from '../../workspace-panes/ProjectTaskRoomPresenceNotice';
import { CustomizeDetailTitle } from '../customize/CustomizeDetailTitle';
import { ProjectTaskSharingControl } from '../project-page/ProjectTaskSharingControl';
import { TaskAgentLine } from '../project-page/TaskAgentLine';
import { TaskPullRequestChip } from '../project-page/TaskPullRequestChip';
import type { TaskStatusPresentation } from '../project-page/taskStatusPresentation';
import { useTaskPullRequestOpen } from '../project-page/useTaskPullRequestOpen';
import { InspectAnswerEvidence } from './InspectAnswerEvidence';
import { TaskOutputRow } from './TaskOutputsSection';
import { taskPlan } from './task-plan';
import {
  taskStatusGroup,
  taskStatusMoves,
  useTaskStatusMove,
} from './useTaskStatusMove';

/** The Task's title opens the header's Task actions on a right-click. */
function TaskTitleMenuArea({
  menu,
  children,
}: {
  menu: RefObject<OverflowMenuHandle | null>;
  children: ReactNode;
}) {
  const gesture = useContextMenuGesture({
    touchHold: false,
    onOpen: (_title, point) => menu.current?.open(point) ?? false,
  });
  return (
    <span className="task-room-title" {...gesture}>
      {children}
    </span>
  );
}

export function TaskRoomHeader({
  task,
  projectSlug,
  projectId,
  collaborationEnabled,
  derivation,
  presentation,
  engine,
  onDetails,
}: {
  task: TaskRecord;
  projectSlug: string;
  projectId: string;
  collaborationEnabled?: boolean;
  derivation?: TaskBoardDerivation;
  presentation?: TaskStatusPresentation;
  engine?: string;
  onDetails(): void;
}) {
  const scope = useHostRequestAuthorityScope();
  const cache = useQueryClient();
  const [title, setTitle] = useState(task.title);
  const [editing, setEditing] = useState(false);
  const restoreTitleFocus = useRef(false);
  const actionsMenu = useRef<OverflowMenuHandle>(null);
  const focusTitleInput = useCallback((input: HTMLInputElement | null) => {
    input?.focus();
    input?.select();
  }, []);
  const focusTitleButton = useCallback((button: HTMLButtonElement | null) => {
    if (button && restoreTitleFocus.current) {
      button.focus();
      restoreTitleFocus.current = false;
    }
  }, []);
  const phone = useIsMobile();
  const openPr = useTaskPullRequestOpen(projectId);
  const [notice, setNotice] = useState('');
  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(''), 5000);
    return () => window.clearTimeout(timer);
  }, [notice]);
  useEffect(() => {
    if (!editing) setTitle(task.title);
  }, [task.title, editing]);
  const rename = useMutation({
    mutationFn: async () => {
      if (!scope?.isCurrent()) throw new Error('Task connection changed.');
      return readEnvelopeOrThrow<TaskRecord>(
        await mutateJson(
          `${scope.apiBase}/api/tasks/${encodeURIComponent(task.id)}/title`,
          'PATCH',
          { requestScope: scope },
          { title: title.trim(), expectedCreatedAt: task.createdAt },
        ),
      );
    },
    onSuccess: () => {
      restoreTitleFocus.current = true;
      setEditing(false);
      void cache.invalidateQueries({ queryKey: ['task-graph', task.id] });
    },
    onError: (error) => setNotice(describeStationFailure(error).body),
  });
  const header = useMemo(
    () => ({
      title: (
        <TaskTitleMenuArea menu={actionsMenu}>
          {editing ? (
            <span className="task-room-title-edit">
              <label className="sr-only" htmlFor="task-title">
                Task title
              </label>
              <input
                id="task-title"
                ref={focusTitleInput}
                value={title}
                maxLength={512}
                onChange={(event) => setTitle(event.target.value)}
                onKeyDown={(event) => {
                  if (
                    event.key === 'Enter' &&
                    title.trim() &&
                    !rename.isPending
                  )
                    rename.mutate();
                  if (event.key === 'Escape') {
                    restoreTitleFocus.current = true;
                    setEditing(false);
                    setTitle(task.title);
                  }
                }}
              />
              <Button
                onClick={() => rename.mutate()}
                disabled={!title.trim() || rename.isPending}
              >
                Save title
              </Button>
              <Button
                onClick={() => {
                  restoreTitleFocus.current = true;
                  setEditing(false);
                }}
              >
                Cancel
              </Button>
            </span>
          ) : (
            <span>
              <button
                type="button"
                ref={focusTitleButton}
                onClick={() => setEditing(true)}
                aria-label={`Edit title: ${task.title}`}
              >
                <CustomizeDetailTitle
                  icon={<ChecklistGlyph />}
                  name={task.title}
                />
              </button>
            </span>
          )}
        </TaskTitleMenuArea>
      ),
    }),
    [
      editing,
      title,
      task.title,
      rename.isPending,
      rename.mutate,
      focusTitleInput,
      focusTitleButton,
    ],
  );
  usePageHeader(header);
  return (
    <>
      <PageFrameActions>
        <div
          className="task-room-header-controls"
          data-phone={phone || undefined}
        >
          <TaskStatusControl task={task} />
          <ProjectTaskRoomPresence
            taskId={task.id}
            compact
            showMembers={collaborationEnabled}
          />
          <ProjectTaskSharingControl
            slug={projectSlug}
            projectId={projectId}
            task={task}
            compact
          />
          <ActionOverflowMenu
            label="Task actions"
            handleRef={actionsMenu}
            actions={[
              { key: 'details', label: 'Task details', onSelect: onDetails },
              {
                key: 'copy',
                label: 'Copy link',
                onSelect: () => {
                  void copyToClipboard(window.location.href).then((copied) =>
                    setNotice(
                      copied
                        ? 'Task link copied.'
                        : 'The Task link could not be copied.',
                    ),
                  );
                },
              },
            ]}
          />
        </div>
      </PageFrameActions>
      {/* Below the controls, so a message never moves them. */}
      <div className="task-room-header-notices">
        <ProjectTaskRoomPresenceNotice taskId={task.id} />
        {notice && (
          <p className="task-room-inline-status" role="alert">
            {notice}
          </p>
        )}
      </div>
      {derivation && (
        <div className="task-room-attention">
          <TaskAgentLine
            derivation={derivation}
            presentation={presentation}
            surface="header"
          />
          {engine && <span>{engine}</span>}
          {(task.taskWorktree?.branch ?? task.workspaceBinding?.branch) && (
            <Tag className="tag--wrap">
              {task.taskWorktree?.branch ?? task.workspaceBinding?.branch}
            </Tag>
          )}
          <TaskPullRequestChip
            facts={derivation.evidence.pullRequests}
            onOpen={(fact) => openPr(fact, fact.url)}
          />
        </div>
      )}
    </>
  );
}

function TaskStatusControl({ task }: { task: TaskRecord }) {
  const { write: status, modal, disabled, move } = useTaskStatusMove(task);
  const label = taskStatusLabel(task.status);
  const ended = task.status === 'done' || task.status === 'canceled';
  const currentGroup = taskStatusGroup(task.status);
  return (
    <div className="task-room-status" data-status-group={currentGroup}>
      {task.statusLocked ? (
        <StatusReason reason="Status can't change while this Task starts.">
          <StatusChip tone="neutral">Starting…</StatusChip>
        </StatusReason>
      ) : ended ? (
        <StatusReason
          reason={
            task.status === 'done'
              ? "A done Task can't be moved back."
              : "A canceled Task can't be moved back."
          }
        >
          <StatusChip tone={currentGroup === 'done' ? 'positive' : 'neutral'}>
            {label}
          </StatusChip>
        </StatusReason>
      ) : (
        <ActionOverflowMenu
          label={`Status: ${label}. Change status`}
          menuLabel="Move to"
          triggerText={label}
          triggerGlyph={<ArrowDownGlyph className="choice-caret" />}
          triggerClassName="choice-trigger task-room-status-pill"
          actions={taskStatusMoves(task).map((target) => ({
            key: target.status,
            label: target.label,
            onSelect: () => move(target.status),
          }))}
          disabled={disabled}
        />
      )}
      <WriteOutcome
        state={status.state}
        onCheck={() => void status.check()}
        onRetry={() => void status.retry()}
      />
      {modal}
    </div>
  );
}

function StatusReason({
  reason,
  children,
}: {
  reason: string;
  children: React.ReactNode;
}) {
  return (
    <details className="task-room-status-reason">
      <summary>{children}</summary>
      <p>{reason}</p>
    </details>
  );
}

function useKeptPullRequests(task: TaskRecord) {
  const scope = useHostRequestAuthorityScope();
  return useQuery({
    queryKey: [
      'task-kept-pull-requests',
      task.id,
      task.createdAt,
      scope?.apiBase,
      scope?.authorityKey,
    ],
    enabled: !!scope,
    retry: false,
    queryFn: async ({ signal }) => {
      if (!scope?.isCurrent()) throw new Error('Task connection changed.');
      const result = await readEnvelopeOrThrow<TaskKeptDeclaredPullRequest[]>(
        await getJson(
          `${scope.apiBase}/api/tasks/${encodeURIComponent(task.id)}/kept-pull-requests`,
          { requestScope: scope, signal },
        ),
      );
      if (!scope.isCurrent()) throw new Error('Task connection changed.');
      return result;
    },
  });
}

function useResults(task: TaskRecord) {
  const scope = useHostRequestAuthorityScope();
  const answers = useTaskTurnReferencesQuery(task.id);
  const outputs = useTaskOutputsQuery(task.id, {
    requestScope: scope,
    taskCreatedAt: task.createdAt,
  });
  const prs = useKeptPullRequests(task);
  return {
    answers,
    outputs,
    prs,
    unavailable: !!(answers.error || outputs.error || prs.error),
  };
}

// A kept turn can include progress messages before the agent's closing words.
function answerPreview(content: string) {
  const text = content.trim().replace(/^#+\s*/, '');
  if (text.length <= 220) return text || 'Kept answer';
  const end = text.slice(-220);
  const paragraph = end.search(/\r?\n\s*\r?\n/);
  if (paragraph >= 0) return `… ${end.slice(paragraph).trimStart()}`;
  const boundary = end.search(/\s/);
  const start = boundary >= 0 && boundary < 40 ? boundary : 0;
  return `… ${end.slice(start).trimStart()}`;
}

export function TaskRoomResults({ task }: { task: TaskRecord }) {
  const { answers, outputs, prs, unavailable } = useResults(task);
  const [selected, setSelected] = useState<string>();
  const [runNotice, setRunNotice] = useState('');
  const openRun = async (sessionId: string) => {
    setRunNotice('');
    if (!(await openChatsStore.openConversation(sessionId)))
      setRunNotice(
        'This run could not be opened. Try again when the chat dock is ready.',
      );
  };
  return (
    <section aria-label="Task results" className="task-room-results">
      <h2>Ready to review</h2>
      {runNotice && <p role="alert">{runNotice}</p>}
      {unavailable && (
        <p role="alert">
          Couldn't load some results.{' '}
          <Button
            size="sm"
            aria-label="Retry results"
            disabled={
              answers.isFetching || outputs.isFetching || prs.isFetching
            }
            onClick={() => {
              if (answers.error) void answers.refetch();
              if (outputs.error) void outputs.refetch();
              if (prs.error) void prs.refetch();
            }}
          >
            Retry
          </Button>
        </p>
      )}
      {(answers.isLoading || outputs.isLoading || prs.isLoading) && (
        <SkeletonList count={2} label="Loading results" />
      )}
      <ul aria-label="Kept results">
        {answers.data?.map((answer, index) =>
          answer.state === 'available' ? (
            <li key={answer.id}>
              <span className="task-room-result-kind">Agent answer</span>
              <span className="task-room-result-support">
                {answer.support.state === 'available' ? (
                  <>Linked claim · {answer.support.card.claim.status}</>
                ) : answer.support.state === 'unassessed' ? (
                  'No claim linked'
                ) : (
                  'Support unavailable'
                )}
              </span>
              <DisclosureToggle
                className="task-room-answer-preview"
                expanded={selected === answer.id}
                onToggle={() =>
                  setSelected(selected === answer.id ? undefined : answer.id)
                }
              >
                {answerPreview(answer.answer.content)}
              </DisclosureToggle>
              <InspectAnswerEvidence
                projectId={task.projectId}
                taskId={task.id}
                referenceId={answer.id}
              />
              <Button size="sm" onClick={() => void openRun(answer.sessionId)}>
                Open full run
              </Button>
              {selected === answer.id && (
                <div className="task-room-result-content">
                  <LazyMarkdown>{answer.answer.content}</LazyMarkdown>
                </div>
              )}
            </li>
          ) : (
            <li key={`unavailable-${index}`}>Kept answer unavailable</li>
          ),
        )}
        {outputs.data?.map((output) => (
          <TaskOutputRow
            key={output.id}
            taskId={task.id}
            taskCreatedAt={task.createdAt}
            output={output}
            compact
          />
        ))}
        {prs.data?.map((pr) => (
          <li key={`${pr.provider}:${pr.host}:${pr.nativeId}`}>
            <span className="task-room-result-kind">
              {pullRequestWording(pr).headingNoun}
            </span>
            <strong>
              {pr.repository.owner}/{pr.repository.name}{' '}
              {pullRequestWording(pr).reference}
            </strong>
            <span>
              {task.closeOnMerge
                ? `Closes Task when all kept ${pullRequestListWording(prs.data ?? []).abbreviation} merge`
                : 'Kept on this Task'}
            </span>
            <Button onClick={() => void openRun(pr.provenance.sessionId)}>
              Open full run
            </Button>
          </li>
        ))}
      </ul>
      {!unavailable &&
        !answers.isLoading &&
        !outputs.isLoading &&
        !prs.isLoading &&
        !(answers.data?.length || outputs.data?.length || prs.data?.length) && (
          <Empty label="Nothing kept yet" />
        )}
    </section>
  );
}

/**
 * The chat whose proposal made this Task, while Station has not recorded that
 * the proposal's plan was saved with it.
 */
export function unconfirmedPlanChat(
  graph: Pick<TaskGraph, 'links'>,
): string | undefined {
  return graph.links.find(
    (link) =>
      link.relationType === 'spawned_session' &&
      link.targetType === 'session' &&
      link.metadata?.shapingTurnId !== undefined &&
      link.metadata.proposalBriefSaved !== true,
  )?.targetId;
}

export function TaskRoomRail({
  task,
  onBrief,
  planChatId,
}: {
  task: TaskRecord;
  onBrief(): void;
  /** From `unconfirmedPlanChat`: where a plan that was not saved still is. */
  planChatId?: string;
}) {
  const scope = useHostRequestAuthorityScope();
  const phone = useIsMobile();
  const document = useProjectTaskRoomDocumentQuery(task.id);
  const plan = usePlanProjectTaskRoomEditMutation(task.id);
  const commit = useSubmitProjectTaskRoomBatchMutation(task.id);
  const cache = useQueryClient();
  const [editingChecklist, setEditingChecklist] = useState(false);
  const [checklistNotice, setChecklistNotice] = useState('');
  /** The failures so far when the person first pressed Retry. */
  const [retriedAt, setRetriedAt] = useState<number>();
  const current = document.data;
  const planDocument =
    current?.kind === 'snapshot' || current?.kind === 'delta'
      ? current
      : undefined;
  // The last plan read stays in view while a later read fails.
  const lastPlan = useRef<{ taskId: string; text: string }>(undefined);
  if (planDocument)
    lastPlan.current = { taskId: task.id, text: planDocument.text };
  const shownPlan =
    planDocument?.text ??
    (lastPlan.current?.taskId === task.id ? lastPlan.current.text : undefined);
  const source = shownPlan || task.description || '';
  const unsavedPlanChat = planDocument?.text === '' ? planChatId : undefined;
  // Refused, or answered as unavailable: either way nobody read the plan.
  const unread =
    document.isError || (current !== undefined && planDocument === undefined);
  // Read again: the checklist on screen now says what was saved.
  useEffect(() => {
    if (!unread) setChecklistNotice('');
  }, [unread]);
  const PlanMarkdown = task.workItemRef ? LazyTaskMarkdown : LazyMarkdown;
  const { goal, checklist, doneSection, lines, newline, section } =
    taskPlan(source);

  async function toggle(item: (typeof checklist)[number]) {
    if (!scope?.isCurrent() || !planDocument?.text || editingChecklist) return;
    setEditingChecklist(true);
    setChecklistNotice('');
    try {
      const next = [...lines];
      next[item.index] =
        `${item.prefix}[${item.done ? ' ' : 'x'}] ${item.text}`;
      const desiredText = next.join(newline);
      const planned = await plan.mutateAsync({
        intentId: randomCorrelationId(),
        desiredText,
        selection: { anchor: 0, focus: 0 },
        requestScope: scope,
      });
      if (!scope.isCurrent()) return;
      if (planned.kind === 'unchanged') return;
      if (planned.kind !== 'planned') {
        setChecklistNotice("That change wasn't accepted.");
        return;
      }
      const fresh = await refetchAuthoritativeProjectTaskRoomDocument(
        cache,
        task.id,
        scope,
      );
      if (!scope.isCurrent()) return;
      if (
        !fresh ||
        !('revision' in fresh) ||
        fresh.revision !== planDocument.revision
      ) {
        setChecklistNotice(
          'The plan changed meanwhile. Check it and try again.',
        );
        return;
      }
      const result = await commit.mutateAsync({
        intentId: planned.intentId,
        intentDigest: planned.digest,
        requestScope: scope,
      });
      if (!scope.isCurrent()) return;
      if (result.kind !== 'committed' && result.kind !== 'duplicate')
        setChecklistNotice("That change wasn't saved.");
    } catch {
      setChecklistNotice("Couldn't confirm that change. Check the plan first.");
    } finally {
      try {
        if (scope.isCurrent())
          await refetchAuthoritativeProjectTaskRoomDocument(
            cache,
            task.id,
            scope,
          );
      } catch {
        setChecklistNotice(
          "Couldn't confirm that change. Check the plan first.",
        );
      } finally {
        setEditingChecklist(false);
      }
    }
  }
  return (
    <PageSection
      className="task-room-rail-content"
      bodyClassName="task-room-rail-content__body"
      title="Goal"
      actions={
        <Button onClick={onBrief} size="sm">
          Edit plan
        </Button>
      }
    >
      <section>
        {goal ? (
          <div className="task-room-goal">
            <PlanMarkdown
              loadingProjection={<SkeletonBlock label="Loading brief" />}
            >
              {goal}
            </PlanMarkdown>
          </div>
        ) : document.isLoading ? (
          <SkeletonBlock label="Loading brief" />
        ) : shownPlan === undefined ? null : (
          <p>Add the goal to the plan.</p>
        )}
      </section>
      <section data-phone={phone || undefined}>
        <h3>Done when</h3>
        {checklist.length ? (
          <ul className="task-room-checklist">
            {checklist.map((item) => (
              <li key={item.index}>
                {item.done === null ? (
                  <PlanMarkdown>{item.text}</PlanMarkdown>
                ) : (
                  <label>
                    <input
                      type="checkbox"
                      checked={item.done}
                      disabled={
                        !scope || !planDocument?.text || editingChecklist
                      }
                      aria-label={item.text}
                      onChange={() => void toggle(item)}
                    />
                    <PlanMarkdown>{item.text}</PlanMarkdown>
                  </label>
                )}
              </li>
            ))}
          </ul>
        ) : doneSection?.lines.length ? (
          <PlanMarkdown
            loadingProjection={<SkeletonBlock label="Loading brief" />}
          >
            {doneSection.lines.join('\n')}
          </PlanMarkdown>
        ) : shownPlan === undefined || unsavedPlanChat ? null : (
          <p>Add a checklist in the plan.</p>
        )}
      </section>
      {(['Decisions', 'Blockers'] as const).map((name) => {
        const text = section(name);
        return text ? (
          <section key={name}>
            <h3>{name}</h3>
            <PlanMarkdown>{text}</PlanMarkdown>
          </section>
        ) : null;
      })}
      {/* Last, so it never changes how the sections above are laid out. */}
      <AttachedNotice
        place="over"
        notice={
          unread
            ? {
                tone: 'warning',
                text: checklistNotice || "Couldn't load the plan.",
                attempt: triesFrom(retriedAt, document.errorUpdateCount),
                action: {
                  label: 'Retry',
                  pending: document.isFetching,
                  onClick: () => {
                    setRetriedAt((at) => at ?? document.errorUpdateCount);
                    void document.refetch();
                  },
                },
              }
            : checklistNotice
              ? {
                  tone: 'warning',
                  text: checklistNotice,
                  action: {
                    label: 'Open plan',
                    onClick: () => {
                      setChecklistNotice('');
                      onBrief();
                    },
                  },
                }
              : unsavedPlanChat
                ? {
                    tone: 'warning',
                    text: "The plan wasn't saved. Create it again from the chat.",
                    action: {
                      label: 'Open chat',
                      onClick: async () => {
                        if (
                          !(await openChatsStore.openConversation(
                            unsavedPlanChat,
                          ))
                        )
                          setChecklistNotice(
                            "Couldn't open the chat. Try again.",
                          );
                      },
                    },
                  }
                : null
        }
      />
    </PageSection>
  );
}
