import type { TaskRecord } from '@kontourai/station-contracts/task-graph';
import {
  type TaskRelationshipScope,
  useRemoveTaskHistoryTextsMutation,
  useTaskHistoryQuery,
} from '@kontourai/station-sdk/task-relationships';
import { type ComponentType, useMemo, useState } from 'react';
import { ActionOverflowMenu } from '../../components/ActionOverflowMenu';
import { Button } from '../../components/Button';
import {
  AgentGlyph,
  ArrowRightGlyph,
  CheckGlyph,
  ClockGlyph,
  EditGlyph,
  LinkGlyph,
  PlayGlyph,
  PlusGlyph,
  PullRequestGlyph,
  ReturnGlyph,
  SearchGlyph,
} from '../../components/icons/Glyph';
import { StationMarkGlyph } from '../../components/icons/StationMarkGlyph';
import { ConfirmModal } from '../../components/modals/ConfirmModal';
import { roomDayLabel, roomShortTime } from '../../components/room/groupRows';
import { RoomAvatar } from '../../components/room/RoomAvatar';
import { ErrorState, LastingState, SkeletonList } from '../../components/state';
import { useAuth } from '../../contexts/AuthContext';
import { useNavigationActions } from '../../contexts/NavigationContext';
import { openChatsStore } from '../../contexts/open-chats-store';
import { toastStore } from '../../contexts/ToastContext';
import { describeStationFailure } from '../../utils/stationFailure';
import { useTaskPullRequestOpen } from '../project-page/useTaskPullRequestOpen';
import { changedWords } from './changed-words';
import {
  type HistoryLine,
  type HistoryMark,
  type HistoryStage,
  type HistoryTarget,
  type HistoryWho,
  historyLine,
  historyStages,
} from './task-history-model';
import '../../components/InlineLink.css';
import './TaskHistorySection.css';

const FIRST = 6;
const ALL = 500;

const MARKS: Record<HistoryMark, ComponentType> = {
  made: PlusGlyph,
  text: EditGlyph,
  state: PlayGlyph,
  review: SearchGlyph,
  back: ReturnGlyph,
  done: CheckGlyph,
  'pull-request': PullRequestGlyph,
  link: LinkGlyph,
  clock: ClockGlyph,
  agent: AgentGlyph,
};

/** Where a Task was, who had it, and who changed what. */
export function TaskHistorySection({
  task,
  projectId,
  scope,
  agents,
}: {
  task: Pick<TaskRecord, 'id' | 'createdAt' | 'status'>;
  /** Where its pull requests are looked up. */
  projectId?: string;
  scope: TaskRelationshipScope;
  agents: readonly { slug: string; name: string }[];
}) {
  const identity = { taskId: task.id, taskCreatedAt: task.createdAt };
  const [all, setAll] = useState(false);
  const history = useTaskHistoryQuery(identity, scope, all ? ALL : FIRST);
  const remove = useRemoveTaskHistoryTextsMutation(identity, scope);
  const [removing, setRemoving] = useState<HistoryLine | null>(null);
  const names = useMemo(
    () => new Map(agents.map(({ slug, name }) => [slug, name])),
    [agents],
  );
  const { navigate } = useNavigationActions();
  const openPullRequest = useTaskPullRequestOpen(projectId);
  async function open(target: HistoryTarget) {
    if (target.kind === 'pull_request') openPullRequest(target);
    else if (target.kind === 'task')
      navigate(`/tasks/${encodeURIComponent(target.taskId)}`);
    else if (
      !(await openChatsStore.openConversation(
        target.conversationId,
        undefined,
        { revealDock: true },
      ))
    )
      toastStore.show('This chat could not be opened.');
  }
  const data = history.data;
  const days = useMemo(() => {
    const grouped: { day: string; lines: HistoryLine[] }[] = [];
    for (const entry of data?.entries ?? []) {
      const line = historyLine(entry, names, data!.canRemoveTexts);
      const day = roomDayLabel(entry.at);
      const last = grouped.at(-1);
      if (last?.day === day) last.lines.push(line);
      else grouped.push({ day, lines: [line] });
    }
    return grouped;
  }, [data, names]);

  return (
    <section
      className="task-workspace__section task-history"
      aria-labelledby="task-history"
    >
      <h3 id="task-history" className="task-workspace__section-title">
        History
      </h3>
      {!data ? (
        history.isError ? (
          <ErrorState
            variant="compact"
            title="Couldn't load the history"
            description={describeStationFailure(history.error).body}
            action={
              <Button size="sm" onClick={() => void history.refetch()}>
                Retry
              </Button>
            }
          />
        ) : (
          <SkeletonList count={3} label="Loading the history" />
        )
      ) : (
        <>
          <Stages
            stages={historyStages(data, task.status, names, Date.now())}
          />
          {days.map(({ day, lines }) => (
            <div key={day}>
              <h4 className="task-history__day">{day}</h4>
              <ol className="task-history__lines">
                {lines.map((line) => (
                  <Line
                    key={line.id}
                    line={line}
                    onRemove={() => setRemoving(line)}
                    onOpen={(target) => void open(target)}
                  />
                ))}
              </ol>
            </div>
          ))}
          {!data.complete && data.before === undefined && (
            <p className="task-history__quiet">
              Earlier changes were not recorded.
            </p>
          )}
          {data.total > data.entries.length &&
            (all ? (
              <p className="task-history__quiet">
                The newest {data.entries.length} of {data.total} changes.
              </p>
            ) : (
              <Button
                size="sm"
                pending={history.isPlaceholderData}
                onClick={() => setAll(true)}
              >
                Show all {data.total}
              </Button>
            ))}
        </>
      )}
      <ConfirmModal
        isOpen={removing !== null}
        title="Remove this text?"
        message={`The old and the new text go for good. ${
          data?.planKeptForReview &&
          removing?.texts.some(({ field }) => field === 'plan')
            ? 'Backups made before now, and a version kept for a review, still have them.'
            : 'Backups made before now still have them.'
        }`}
        details={
          <details className="task-history__more">
            <summary>Details</summary>
            <ul>
              <li>
                The same text goes wherever else it stands in this history.
              </li>
              <li>If it’s part of a longer text, remove that one, too.</li>
              <li>The line stays and says who removed the text.</li>
              <li>The Task itself doesn’t change.</li>
            </ul>
          </details>
        }
        confirmLabel="Remove text"
        variant="danger"
        pending={remove.isPending}
        error={
          remove.isError
            ? 'The text could not be removed. It is still here.'
            : null
        }
        onCancel={() => {
          remove.reset();
          setRemoving(null);
        }}
        onConfirm={() =>
          removing &&
          remove.mutate(removing.id, { onSuccess: () => setRemoving(null) })
        }
      />
    </section>
  );
}

function Stages({ stages }: { stages: readonly HistoryStage[] }) {
  return (
    <ol className="task-history__stages" aria-label="Where this Task was">
      {stages.map((stage) => (
        <li
          key={stage.key}
          className="task-history__stage"
          data-look={stage.look}
          data-stage={stage.key}
          aria-current={stage.look === 'now' ? 'step' : undefined}
        >
          <span className="task-history__stage-name">{stage.label}</span>
          {stage.look === 'ahead' && <span className="sr-only">, not yet</span>}
          {(stage.has || stage.time) && (
            <span className="task-history__stage-time">
              {stage.has && (
                <>
                  <Avatar who={stage.has} />
                  <span className="sr-only">
                    , {stage.look === 'now' ? 'now with' : 'with'}{' '}
                    {stage.has.name},{' '}
                  </span>
                </>
              )}
              {stage.time}
            </span>
          )}
        </li>
      ))}
    </ol>
  );
}

function Avatar({ who }: { who: HistoryWho }) {
  const { user } = useAuth();
  return who.look === 'station' ? (
    <span
      className="task-room-avatar task-room-avatar--agent task-history__station"
      aria-hidden="true"
    >
      <StationMarkGlyph />
    </span>
  ) : (
    <RoomAvatar
      name={
        who.initialsOf ?? ((who.you && (user?.name || user?.alias)) || who.name)
      }
      agent={who.look === 'agent'}
    />
  );
}

function Words({
  words,
  onOpen,
}: {
  words: HistoryLine['words'];
  onOpen(target: HistoryTarget): void;
}) {
  return words.map((word, index) =>
    typeof word === 'string' ? (
      word
    ) : (
      <button
        key={index}
        type="button"
        className="inline-link"
        onClick={() => onOpen(word.opens)}
      >
        {word.text}
      </button>
    ),
  );
}

function Line({
  line,
  onRemove,
  onOpen,
}: {
  line: HistoryLine;
  onRemove(): void;
  onOpen(target: HistoryTarget): void;
}) {
  const Mark = MARKS[line.mark];
  return (
    <li className="task-history__line">
      <span className="task-history__face" aria-hidden="true">
        <Avatar who={line.who} />
        <span className="task-history__mark">
          <Mark />
        </span>
      </span>
      <div className="task-history__what">
        <p className="task-history__said">
          <strong>{line.who.name}</strong>{' '}
          {line.to ? (
            <>
              <span className="sr-only">handed it over to </span>
              <span className="task-history__to">
                <span className="task-history__arrow" aria-hidden="true">
                  <ArrowRightGlyph />
                </span>
                <Avatar who={line.to} />
                <strong>{line.to.name}</strong>
              </span>
              {line.did && ' and '}
            </>
          ) : null}
          <Words words={line.words} onOpen={onOpen} />
          <span className="sr-only"> at </span>
        </p>
        <div className="task-history__side">
          <time className="task-history__time" dateTime={line.at}>
            {roomShortTime(line.at)}
          </time>
          {line.removable && (
            <ActionOverflowMenu
              label={`More about: ${line.who.name} ${line.did}`}
              actions={[
                {
                  key: 'remove',
                  label: 'Remove this text…',
                  onSelect: onRemove,
                },
              ]}
            />
          )}
        </div>
        <LastingState>
          {line.note && <p className="task-history__note">{line.note}</p>}
        </LastingState>
        {line.texts.map((text) =>
          text.removed ? null : (
            <TextChange
              key={text.field}
              before={text.before ?? ''}
              after={text.after ?? ''}
            />
          ),
        )}
      </div>
    </li>
  );
}

function TextChange({ before, after }: { before: string; after: string }) {
  const parts = useMemo(() => changedWords(before, after), [before, after]);
  const shortened = parts.some(({ kind }) => kind === 'gap');
  return (
    <div className="task-history__text">
      <p>
        {parts.map((part, index) =>
          part.kind === 'new' ? (
            <ins key={index}>{part.text}</ins>
          ) : part.kind === 'old' ? (
            <del key={index}>{part.text}</del>
          ) : (
            part.text
          ),
        )}
      </p>
      {shortened && (
        <details>
          <summary>Whole text, before and after</summary>
          <h5>Before</h5>
          <p>{before}</p>
          <h5>After</h5>
          <p>{after}</p>
        </details>
      )}
    </div>
  );
}
