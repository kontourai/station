import { pullRequestWording } from '@kontourai/station-contracts/conversation-pull-request-links';
import {
  type TaskGraph,
  type TaskKeptDeclaredPullRequest,
  type TaskRecord,
  taskStatusLabel,
} from '@kontourai/station-contracts/task-graph';
import {
  describeTaskPullRequest,
  type TaskBoardDerivation,
} from '@kontourai/station-contracts/task-lane';
import { taskPlan } from '@kontourai/station-contracts/task-review';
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
import { PageFrameActions, usePageHeader } from '../../components/page-frame';
import { StatusChip } from '../../components/StatusChip';
import { SkeletonBlock, SkeletonList } from '../../components/state';
import {
  AttachedNotice,
  triesFrom,
} from '../../components/state/AttachedNotice';
import { WriteOutcome } from '../../components/WriteOutcome';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { openChatsStore } from '../../contexts/open-chats-store';
import { useChatStreamStatus } from '../../hooks/orchestration/useChatStreamStatus';
import { useContextMenuGesture } from '../../hooks/useContextMenuGesture';
import { useIsMobile } from '../../hooks/useIsMobile';
import { copyToClipboard } from '../../lib/clipboard';
import { describeStationFailure } from '../../utils/stationFailure';
import { useProjectTaskRoomContext } from '../../workspace-panes/ProjectTaskRoomContext';
import { ProjectTaskRoomPresence } from '../../workspace-panes/ProjectTaskRoomPresence';
import { ProjectTaskRoomPresenceNotice } from '../../workspace-panes/ProjectTaskRoomPresenceNotice';
import { CustomizeDetailTitle } from '../customize/CustomizeDetailTitle';
import { ProjectTaskSharingControl } from '../project-page/ProjectTaskSharingControl';
import { TaskStateChip } from '../project-page/TaskStateChip';
import type { TaskStatusPresentation } from '../project-page/taskStatusPresentation';
import { useTaskPullRequestOpen } from '../project-page/useTaskPullRequestOpen';
import { InspectAnswerEvidence } from './InspectAnswerEvidence';
import { TaskOutputRow } from './TaskOutputsSection';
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

/**
 * Hangs below the controls, so showing it moves nothing. The presence notice
 * hangs over the same place and has a next step, so it goes first.
 */
function TaskStreamStatus({ taskId }: { taskId: string }) {
  const presenceError = useProjectTaskRoomContext(taskId)?.presenceError;
  const scope = useHostRequestAuthorityScope();
  const status = useChatStreamStatus(scope?.apiBase ?? '');
  return (
    <AttachedNotice
      place="over"
      className="task-room-stream-notice"
      notice={
        status && status.kind !== 'restored' && !presenceError
          ? { tone: 'info', text: status.label }
          : null
      }
    />
  );
}

export function TaskRoomHeader({
  task,
  projectSlug,
  projectId,
  collaborationEnabled,
  presentation,
  saysWhatHappens = true,
  onDetails,
}: {
  task: TaskRecord;
  projectSlug: string;
  projectId: string;
  collaborationEnabled?: boolean;
  presentation?: TaskStatusPresentation;
  /** Not on the Overview: what happens now has its own place there. */
  saysWhatHappens?: boolean;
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
          <TaskStatusControl
            task={task}
            now={saysWhatHappens ? presentation?.beside : undefined}
            tone={presentation?.tone}
          />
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
          {/* Beside the people it is about. It moves none of the controls. */}
          <ProjectTaskRoomPresenceNotice taskId={task.id} />
          <TaskStreamStatus taskId={task.id} />
        </div>
      </PageFrameActions>
      {/* Below the controls, so a message never moves them. */}
      <div className="task-room-header-notices">
        {notice && (
          <p className="task-room-inline-status" role="alert">
            {notice}
          </p>
        )}
      </div>
    </>
  );
}

/**
 * The status a person sets, and what happens on the Task now beside it. On a
 * phone the two stand below each other.
 */
function TaskStatusControl({
  task,
  now,
  tone,
}: {
  task: TaskRecord;
  now?: TaskStatusPresentation['beside'];
  tone?: TaskStatusPresentation['tone'];
}) {
  const phone = useIsMobile();
  const { write: status, modal, disabled, move } = useTaskStatusMove(task);
  const label = taskStatusLabel(task.status);
  const ended = task.status === 'done' || task.status === 'canceled';
  const currentGroup = taskStatusGroup(task.status);
  return (
    <div
      className="task-room-status"
      data-status-group={currentGroup}
      data-now={now && tone}
    >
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
          <StatusChip tone="neutral">{label}</StatusChip>
        </StatusReason>
      ) : (
        <ActionOverflowMenu
          label={`Status: ${label}${now ? ` · ${now.text}` : ''}. Change status`}
          menuLabel="Move to"
          triggerText={
            now ? (
              <span className="task-room-status-now">
                <span>{label}</span>
                <span>{phone ? now.short : ` · ${now.text}`}</span>
              </span>
            ) : (
              label
            )
          }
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
    // Without a connection two of them have not even been asked for.
    loading: !scope || answers.isLoading || outputs.isLoading || prs.isLoading,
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

const samePullRequest = (
  a: Pick<TaskKeptDeclaredPullRequest, 'host' | 'repository' | 'ref'>,
  b: Pick<TaskKeptDeclaredPullRequest, 'host' | 'repository' | 'ref'>,
) =>
  a.host === b.host &&
  a.repository.owner === b.repository.owner &&
  a.repository.name === b.repository.name &&
  a.ref === b.ref;

/**
 * What was kept on a Task: `null` when nothing was, `undefined` until that is
 * known. `read` once all of it was read, or a part of it could not be.
 */
export function useTaskRoomResults(
  task: TaskRecord,
  projectId: string,
  /** What their provider last said about the Task's pull requests. */
  pullRequests: TaskBoardDerivation['evidence']['pullRequests'] = [],
  /** Whether that is all of it; until then a row keeps the place of its state. */
  settled = true,
): { results: ReactNode; read: boolean } {
  const openPr = useTaskPullRequestOpen(projectId);
  const { answers, outputs, prs, unavailable, loading } = useResults(task);
  const [selected, setSelected] = useState<string>();
  const [runNotice, setRunNotice] = useState('');
  const openRun = async (sessionId: string) => {
    setRunNotice('');
    if (!(await openChatsStore.openConversation(sessionId)))
      setRunNotice(
        'This run could not be opened. Try again when the chat dock is ready.',
      );
  };
  const read = unavailable || !loading;
  if (
    !unavailable &&
    !pullRequests.length &&
    !(answers.data?.length || outputs.data?.length || prs.data?.length)
  )
    return { results: loading ? undefined : null, read };
  const results = (
    <section aria-label="Task results" className="task-room-results">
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
      {loading && <SkeletonList count={2} label="Loading results" />}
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
              <Button
                variant="ghost"
                tone="link"
                onClick={() => void openRun(answer.sessionId)}
              >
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
          />
        ))}
        {[
          ...(prs.data ?? []).map((pr) => ({
            pr,
            run: pr.provenance.sessionId,
            fact: pullRequests.find((fact) => samePullRequest(fact, pr)),
          })),
          // Known to the Task's branch or chats, and kept by nobody.
          ...pullRequests
            .filter(
              (fact) => !prs.data?.some((pr) => samePullRequest(fact, pr)),
            )
            .map((fact) => ({ pr: fact, run: undefined, fact })),
        ].map(({ pr, run, fact }) => {
          const said = fact && describeTaskPullRequest(fact);
          return (
            <li
              key={JSON.stringify([
                pr.host,
                pr.repository.owner,
                pr.repository.name,
                pr.ref,
              ])}
            >
              <span className="task-room-result-kind">
                {pullRequestWording(pr).headingNoun}
              </span>
              <Button
                variant="ghost"
                tone="link"
                title={`${pr.repository.owner}/${pr.repository.name}`}
                onClick={() => openPr(pr, fact?.url)}
              >
                {pullRequestWording(pr).reference}
                {fact?.status.state === 'current' && fact.status.title
                  ? ` ${fact.status.title}`
                  : ''}
              </Button>
              {said ? (
                <TaskStateChip tone={said.tone}>{said.word}</TaskStateChip>
              ) : (
                !settled && (
                  <span className="task-room-result-state" aria-hidden="true" />
                )
              )}
              {run && task.closeOnMerge && (
                <span className="task-room-result-note">
                  Merging every kept {pullRequestWording(pr).noun} finishes the
                  Task.
                </span>
              )}
              {run && (
                <Button
                  variant="ghost"
                  tone="link"
                  onClick={() => void openRun(run)}
                >
                  Open full run
                </Button>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
  return { results, read };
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
    if (!scope?.isCurrent() || !planDocument || editingChecklist) return;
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
  const done = checklist.filter((item) => item.done).length;
  const ticks = checklist.filter((item) => item.done !== null).length;
  return (
    <div className="task-room-rail-content">
      <section>
        <h2 className="sr-only">Goal</h2>
        {goal ? (
          <div className="task-room-goal">
            {/* Its own words while the renderer loads: a taller stand-in would
                pull the checklist up when they replace it. */}
            <PlanMarkdown loadingProjection={<p>{goal}</p>}>
              {goal}
            </PlanMarkdown>
          </div>
        ) : document.isLoading ? (
          <SkeletonBlock count={1} label="Loading plan" />
        ) : shownPlan === undefined ? null : (
          <p>Add the goal to the plan.</p>
        )}
      </section>
      {(checklist.length > 0 ||
        doneSection?.lines.some((line) => line.trim())) && (
        <section data-phone={phone || undefined}>
          <h3>
            Done when
            {ticks > 0 && (
              <span>
                {done} of {ticks}
              </span>
            )}
          </h3>
          {ticks > 0 && (
            <div className="task-room-done" aria-hidden="true">
              <span style={{ inlineSize: `${(100 * done) / ticks}%` }} />
            </div>
          )}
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
                        disabled={!scope || !planDocument || editingChecklist}
                        aria-label={item.text}
                        onChange={() => void toggle(item)}
                      />
                      <PlanMarkdown>{item.text}</PlanMarkdown>
                    </label>
                  )}
                </li>
              ))}
            </ul>
          ) : (
            <PlanMarkdown>{doneSection?.lines.join('\n') ?? ''}</PlanMarkdown>
          )}
        </section>
      )}
      <p className="task-room-plan-links">
        <Button variant="ghost" tone="link" onClick={onBrief}>
          Edit plan
        </Button>
        {shownPlan !== undefined && !unsavedPlanChat && !checklist.length && (
          <Button variant="ghost" tone="link" onClick={onBrief}>
            Add a checklist
          </Button>
        )}
      </p>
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
    </div>
  );
}
