import type { AutomationTaskStepsProjection } from '@kontourai/station-contracts/automation';
import {
  LOCAL_OPERATOR_PROVIDER,
  LOCAL_OPERATOR_SUBJECT,
} from '@kontourai/station-contracts/principal';
import {
  isLiveTaskRecord,
  TASK_MEMORY_LIMITS,
  type TaskMemoryAuthor,
  type TaskMemoryRecord,
  type TaskRecordKind,
  type TaskSummaryRevision,
  taskMemoryRefusalMessage,
  taskQuestionTarget,
  taskSummaryRefusal,
} from '@kontourai/station-contracts/task-memory';
import type { OrchestrationSessionSummary } from '@kontourai/station-sdk';
import {
  TaskSummaryConflictError,
  taskMemoryQueryKey,
  useQueryClient,
  useTaskMemoryQuery,
  useUpdateTaskSummaryMutation,
  useWriteTaskRecordMutation,
} from '@kontourai/station-sdk';
import { StationHttpError } from '@kontourai/station-sdk/client';
import {
  createContext,
  type FormEvent,
  type ReactNode,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Button } from '../../components/Button';
import { sessionAgentLabel } from '../../components/session-detail/sessionDetailPresentation';
import {
  AttachedNotice,
  Empty,
  ErrorState,
  SkeletonList,
} from '../../components/state';
import { useNavigation } from '../../contexts/NavigationContext';
import { useSurfaceVisibilityFlags } from '../../hooks/useSurfaceVisibilityFlags';
import { useUnsavedGuard } from '../../hooks/useUnsavedGuard';
import { errorText } from '../../utils/errorText';
import { absoluteTime, relativeTime } from '../../utils/relativeTime';
import { AutomationStepChoices } from './AutomationStepChoices';

const LIVE_SECTIONS: ReadonlyArray<{
  kind: TaskRecordKind;
  title: string;
  empty: string;
}> = [
  {
    kind: 'question',
    title: 'Open questions',
    empty: 'Nothing is waiting on a person',
  },
  { kind: 'decision', title: 'Decisions', empty: 'No decisions recorded' },
  { kind: 'dead_end', title: 'Dead ends', empty: 'No dead ends recorded' },
];

const TIER_LABELS = { standing: 'Standing', on_topic: 'On topic' } as const;

/**
 * Task memory (#4003): the Task's judgment layer. A summary agents and
 * people rewrite (every revision kept, edits refused on a stale revision),
 * and keyed decisions, open questions and dead ends. People edit the summary
 * and answer questions here under the same rules agents' tools follow.
 */
export function TaskMemoryPanel({
  taskId,
  target,
  automationSteps,
  sessions,
  agents,
}: MemoryAuthors & {
  taskId: string;
  target?: { createdAt: string; question: string };
  /**
   * A stepped automation's place on this Task. Its own open question is
   * answered with its choices, never with free text.
   */
  automationSteps?: AutomationTaskStepsProjection;
}) {
  const memory = useTaskMemoryQuery(
    taskId,
    target ? { refetchOnMount: 'always' } : undefined,
  );
  const titleId = useId();
  const records = memory.data?.records ?? [];
  const selected =
    target && memory.isFetchedAfterMount && !memory.error
      ? records.find(
          (record) =>
            record.taskId === taskId &&
            record.kind === 'question' &&
            record.state === 'open' &&
            taskQuestionTarget(target.createdAt, record) === target.question,
        )
      : undefined;
  // Answering adds one version to the question the link names.
  const answered =
    target &&
    records.find(
      (record) =>
        record.kind === 'question' &&
        record.state === 'answered' &&
        taskQuestionTarget(target.createdAt, {
          key: record.key,
          version: record.version - 1,
        }) === target.question,
    );
  const gone =
    target !== undefined &&
    memory.data !== undefined &&
    !memory.isFetching &&
    !memory.error &&
    !selected;
  const history = records.filter((record) => !isLiveTaskRecord(record));
  const authors = useMemo(() => ({ sessions, agents }), [sessions, agents]);
  return (
    <AuthorNames value={authors}>
      <section
        className="task-workspace__section task-memory"
        aria-labelledby={titleId}
        data-testid="task-memory-panel"
      >
        <div className="task-workspace__section-heading">
          <div>
            <h3 id={titleId} className="task-workspace__section-title">
              Task memory
            </h3>
            <AttachedNotice
              className="task-memory__told"
              notice={
                !gone
                  ? null
                  : answered
                    ? {
                        tone: 'success',
                        text: 'This question is answered.',
                        detail: answered.answer && (
                          <span className="task-memory__said">
                            <span>{`“${answered.answer}”`}</span>
                            <AuthorLabel author={answered.author} />
                          </span>
                        ),
                      }
                    : {
                        tone: 'info',
                        text: 'That question changed or closed.',
                        detail: 'Check the current questions below.',
                      }
              }
            >
              <p>
                What agents and people decided, asked and ruled out in this
                Task. Every earlier version is kept.
              </p>
            </AttachedNotice>
          </div>
        </div>
        {memory.isLoading ? (
          <SkeletonList count={2} label="Reading the Task memory" />
        ) : memory.error || !memory.data ? (
          <ErrorState
            variant="compact"
            title="Couldn’t read the Task memory"
            description={errorText(memory.error)}
            action={
              <Button onClick={() => void memory.refetch()}>Retry</Button>
            }
          />
        ) : (
          <>
            <TaskSummaryBlock taskId={taskId} summary={memory.data.summary} />
            <div className="task-memory__sections">
              {LIVE_SECTIONS.map((section) => (
                <TaskRecordList
                  key={section.kind}
                  selected={selected}
                  taskId={taskId}
                  automationSteps={automationSteps}
                  supportsAnswerVersionCheck={
                    memory.data?.supportsAnswerVersionCheck === true
                  }
                  title={section.title}
                  empty={section.empty}
                  records={records
                    .filter(
                      (record) =>
                        record.kind === section.kind &&
                        isLiveTaskRecord(record),
                    )
                    .reverse()}
                />
              ))}
            </div>
            {history.length ? (
              <details className="task-memory__history">
                <summary>Answered and retired ({history.length})</summary>
                <ul className="task-memory__entries">
                  {[...history].reverse().map((record) => (
                    <TaskRecordItem
                      key={`${record.kind}:${record.key}`}
                      record={record}
                    />
                  ))}
                </ul>
              </details>
            ) : null}
          </>
        )}
      </section>
    </AuthorNames>
  );
}

/** What names an entry's author; without it, only what kind of author it is. */
interface MemoryAuthors {
  sessions?: ReadonlyMap<string, OrchestrationSessionSummary>;
  agents?: readonly { slug: string; name?: string }[];
}
const STATION_OWNER = `human:${LOCAL_OPERATOR_PROVIDER}:${LOCAL_OPERATOR_SUBJECT}`;
const AuthorNames = createContext<MemoryAuthors>({});

function AuthorLabel({
  author,
  inSentence = false,
}: {
  author: TaskMemoryAuthor;
  inSentence?: boolean;
}) {
  const { updateParams } = useNavigation();
  const { sessions, agents = [] } = useContext(AuthorNames);
  if (author.kind === 'person')
    return (
      <span className="task-memory__author" title={author.principalId}>
        {author.principalId === STATION_OWNER
          ? `${inSentence ? 'the ' : ''}Station owner`
          : inSentence
            ? 'a person'
            : 'A person'}
      </span>
    );
  const { sessionId } = author;
  const session = sessions?.get(sessionId);
  return (
    <button
      type="button"
      className="task-memory__author task-memory__session-link"
      title="Open its chat"
      onClick={() => updateParams({ chat: sessionId })}
    >
      {session
        ? sessionAgentLabel(session, agents)
        : inSentence
          ? 'an agent'
          : 'An agent'}
    </button>
  );
}

function When({ at }: { at: string }) {
  const time = Date.parse(at);
  return (
    <time dateTime={at} title={absoluteTime(time)}>
      {relativeTime(time, Date.now())}
    </time>
  );
}

function TaskSummaryBlock({
  taskId,
  summary,
}: {
  taskId: string;
  summary: TaskSummaryRevision | undefined;
}) {
  const save = useUpdateTaskSummaryMutation(taskId);
  const [draft, setDraft] = useState<string | undefined>(undefined);
  /** The revision the draft is based on; a conflict moves it forward. */
  const [base, setBase] = useState(0);
  const [conflict, setConflict] = useState<TaskSummaryRevision | null>();
  const headingId = useId();
  const editing = draft !== undefined;
  const dirty = editing && draft !== (summary?.text ?? '');
  const { DiscardModal } = useUnsavedGuard(dirty);
  const refusal = editing ? taskSummaryRefusal(draft) : undefined;

  const startEditing = () => {
    setDraft(summary?.text ?? '');
    setBase(summary?.revision ?? 0);
    setConflict(undefined);
    save.reset();
  };
  const stop = () => {
    setDraft(undefined);
    setConflict(undefined);
    save.reset();
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (draft === undefined || refusal) return;
    // Saving after a conflict writes over the revision the person was shown.
    const baseRevision =
      conflict === undefined ? base : (conflict?.revision ?? 0);
    save.mutate(
      { text: draft, baseRevision },
      {
        onSuccess: stop,
        onError: (error) => {
          if (error instanceof TaskSummaryConflictError)
            setConflict(error.current);
        },
      },
    );
  };
  return (
    <section className="task-memory__summary" aria-labelledby={headingId}>
      <div className="task-memory__summary-heading">
        <h4 id={headingId} className="task-memory__section-title">
          Summary
        </h4>
        {summary ? (
          <p className="task-memory__meta" data-testid="task-summary-meta">
            Revision {summary.revision}
            <span aria-hidden="true"> · </span>
            <AuthorLabel author={summary.author} />
            <span aria-hidden="true"> · </span>
            <When at={summary.createdAt} />
          </p>
        ) : null}
        {editing ? null : (
          <div className="task-memory__actions">
            <Button size="sm" onClick={startEditing}>
              {summary ? 'Edit' : 'Write summary'}
            </Button>
          </div>
        )}
      </div>
      {editing ? (
        <form className="task-memory__form" onSubmit={submit}>
          {conflict !== undefined ? (
            <div className="task-memory__conflict" role="alert">
              <p>
                {conflict
                  ? `Someone saved revision ${conflict.revision} while you were editing. Your text is below; their current summary is here. Merge what you need, then save over revision ${conflict.revision}.`
                  : 'The summary changed while you were editing. Save again to write it.'}
              </p>
              {conflict ? (
                <>
                  <p className="task-memory__meta">
                    Revision {conflict.revision}
                    <span aria-hidden="true"> · </span>
                    <AuthorLabel author={conflict.author} />
                  </p>
                  <pre className="task-memory__summary-text task-memory__summary-text--theirs">
                    {conflict.text}
                  </pre>
                  <div className="task-memory__actions">
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => {
                        setDraft(conflict.text);
                        setBase(conflict.revision);
                        setConflict(undefined);
                        save.reset();
                      }}
                    >
                      Use their text
                    </Button>
                  </div>
                </>
              ) : null}
            </div>
          ) : null}
          <label className="task-memory__field">
            <span>
              What is true now, what works, what is next, what is risky
            </span>
            <textarea
              value={draft}
              rows={8}
              disabled={save.isPending}
              onChange={(event) => setDraft(event.target.value)}
            />
          </label>
          <p className="task-memory__hint" aria-live="polite">
            {refusal
              ? taskMemoryRefusalMessage(refusal)
              : `${draft.length}/${TASK_MEMORY_LIMITS.summaryChars}`}
          </p>
          {save.error && !(save.error instanceof TaskSummaryConflictError) ? (
            <p className="task-memory__note" role="alert">
              {errorText(save.error)}
            </p>
          ) : null}
          <div className="task-memory__actions">
            <Button
              type="submit"
              size="sm"
              variant="primary"
              disabled={Boolean(refusal)}
              pending={save.isPending}
              pendingLabel="Saving…"
            >
              {conflict ? `Save over revision ${conflict.revision}` : 'Save'}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={save.isPending}
              onClick={stop}
            >
              Cancel
            </Button>
          </div>
        </form>
      ) : summary ? (
        <pre className="task-memory__summary-text">{summary.text}</pre>
      ) : (
        <Empty
          variant="compact"
          label="Nothing here yet"
          description="Agents write one at milestones."
        />
      )}
      <DiscardModal />
    </section>
  );
}

function TaskRecordList({
  selected,
  taskId,
  automationSteps,
  supportsAnswerVersionCheck,
  title,
  empty,
  records,
}: {
  taskId: string;
  automationSteps?: AutomationTaskStepsProjection;
  supportsAnswerVersionCheck: boolean;
  title: string;
  empty: string;
  records: TaskMemoryRecord[];
  selected?: TaskMemoryRecord;
}) {
  const headingId = useId();
  return (
    <section className="task-memory__section" aria-labelledby={headingId}>
      <h4 id={headingId} className="task-memory__section-title">
        {title}
        {records.length ? (
          <span className="task-memory__count">{records.length}</span>
        ) : null}
      </h4>
      {records.length ? (
        <ul className="task-memory__entries">
          {records.map((record) => (
            <TaskRecordItem
              key={`${record.kind}:${record.key}`}
              record={record}
              selected={record === selected}
            >
              {record.state !== 'open' ? null : record.automation ? (
                // A question an automation run wrote (the server marks it;
                // the key says nothing) takes one of its choices, never free
                // text. The buttons show only on the question of the wait
                // that is open now.
                automationSteps &&
                automationSteps.question?.waitId === record.automation.waitId &&
                automationSteps.runId === record.automation.runId ? (
                  <AutomationStepChoices steps={automationSteps} />
                ) : null
              ) : (
                <AnswerForm
                  taskId={taskId}
                  record={record}
                  supportsAnswerVersionCheck={supportsAnswerVersionCheck}
                />
              )}
            </TaskRecordItem>
          ))}
        </ul>
      ) : (
        <Empty variant="compact" label={empty} />
      )}
    </section>
  );
}

function TaskRecordItem({
  record,
  selected,
  children,
}: {
  record: TaskMemoryRecord;
  children?: ReactNode;
  selected?: boolean;
}) {
  const entry = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (!selected) return;
    entry.current?.focus({ preventScroll: true });
    entry.current?.scrollIntoView?.({ block: 'center' });
  }, [selected]);
  return (
    <li
      ref={entry}
      tabIndex={selected ? -1 : undefined}
      className="task-memory__entry"
      data-testid="task-memory-record"
    >
      <p className="task-memory__text">{record.text}</p>
      {record.answer ? (
        <p className="task-memory__answer">Answer: {record.answer}</p>
      ) : null}
      {record.keepInBrief && <p>Kept for new chats in this Task</p>}
      {record.reason ? (
        <p className="task-memory__answer">Retired: {record.reason}</p>
      ) : null}
      <p className="task-memory__meta">
        <span className="task-memory__tier" data-tier={record.importance}>
          {TIER_LABELS[record.importance]}
        </span>
        <code className="task-memory__key">{record.key}</code>
        {record.version > 1 ? <span>v{record.version}</span> : null}
        {/* An answer's version is the answerer's: an agent may answer
            (#4003 accepted gap F11a), so the panel says who did. */}
        {record.state === 'answered' ? <span>answered by</span> : null}
        <AuthorLabel
          author={record.author}
          inSentence={record.state === 'answered'}
        />
        <When at={record.createdAt} />
      </p>
      {children}
    </li>
  );
}

function AnswerForm({
  taskId,
  record,
  supportsAnswerVersionCheck,
}: {
  taskId: string;
  record: TaskMemoryRecord;
  supportsAnswerVersionCheck: boolean;
}) {
  const answer = useWriteTaskRecordMutation(taskId);
  const client = useQueryClient();
  const [expectedVersion, setExpectedVersion] = useState(record.version);
  const questionChanged = expectedVersion !== record.version;
  const canKeepAnswer = useSurfaceVisibilityFlags().has('task-answer-handoff');
  const [keepInBrief, setKeepInBrief] = useState(false);
  const [text, setText] = useState<string | undefined>(undefined);
  const { DiscardModal } = useUnsavedGuard(Boolean(text));
  if (text === undefined)
    return (
      <div className="task-memory__actions task-memory__ask">
        <Button
          size="sm"
          variant="primary"
          onClick={() => {
            setExpectedVersion(record.version);
            setKeepInBrief(false);
            setText('');
          }}
        >
          Answer
        </Button>
      </div>
    );
  const tooLong = text.length > TASK_MEMORY_LIMITS.recordTextChars;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!text.trim() || tooLong || questionChanged) return;
    answer.mutate(
      {
        kind: 'question',
        key: record.key,
        action: 'answer',
        ...(supportsAnswerVersionCheck ? { expectedVersion } : {}),
        text,
        ...(canKeepAnswer && keepInBrief ? { keepInBrief: true } : {}),
      },
      {
        onSuccess: () => setText(undefined),
        onError: (error) => {
          if (
            error instanceof StationHttpError &&
            error.code === 'task_question_version_changed'
          )
            void client.invalidateQueries({
              queryKey: taskMemoryQueryKey(taskId),
            });
        },
      },
    );
  };
  return (
    <form className="task-memory__form" onSubmit={submit}>
      <label className="task-memory__field">
        <span>Your answer</span>
        <textarea
          value={text}
          rows={2}
          disabled={answer.isPending}
          onChange={(event) => setText(event.target.value)}
        />
      </label>
      <p className="task-memory__hint" aria-live="polite">
        {text.length >= TASK_MEMORY_LIMITS.recordTextChars - 100 &&
          `${text.length}/${TASK_MEMORY_LIMITS.recordTextChars}`}
      </p>
      {canKeepAnswer && (
        <label>
          <input
            type="checkbox"
            checked={keepInBrief}
            disabled={answer.isPending}
            onChange={(event) => setKeepInBrief(event.target.checked)}
          />
          Include this answer in new Task sessions
        </label>
      )}
      {questionChanged ? (
        <div className="task-memory__conflict">
          <p role="alert">
            The question above changed. Review it before sending your draft.
          </p>
          <Button
            type="button"
            size="sm"
            onClick={() => {
              setExpectedVersion(record.version);
              answer.reset();
            }}
          >
            Use revised question
          </Button>
        </div>
      ) : answer.error ? (
        <p className="task-memory__note" role="alert">
          {errorText(answer.error)}
        </p>
      ) : null}
      <div className="task-memory__actions">
        <Button
          type="submit"
          size="sm"
          variant="primary"
          disabled={!text.trim() || tooLong || questionChanged}
          pending={answer.isPending}
          pendingLabel="Answering…"
        >
          Send answer
        </Button>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          disabled={answer.isPending}
          onClick={() => setText(undefined)}
        >
          Cancel
        </Button>
      </div>
      <DiscardModal />
    </form>
  );
}
