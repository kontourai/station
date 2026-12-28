import {
  buildSessionInventoryViewModel,
  mergeSessionInventoryGroupPages,
  type SessionInventoryViewGroup,
  type SessionInventoryViewItem,
} from '@kontourai/station-basis-pane/session-inventory-view';
import type {
  AnySessionInventoryProjection,
  SessionInventoryScope,
} from '@kontourai/station-contracts/session-inventory';
import {
  useSessionInventoryGroupPage,
  useSessionInventoryQuery,
} from '@kontourai/station-sdk/session-inventory';
import { useState } from 'react';
import { InventoryAction } from '../../workspace-panes/ConnectedSessionInventory';
import { SessionInventoryItemDetails } from '../../workspace-panes/SessionInventoryItemDetails';
import { sessionInventoryScopeKey } from '../../workspace-panes/sessionInventorySelection';
import { Button } from '../Button';
import type { WorkTarget } from '../conversation/SessionReaderBinding';
import {
  ArrowRightGlyph,
  CheckGlyph,
  CloseGlyph,
  DocumentGlyph,
  PullRequestGlyph,
  TimeGlyph,
  WarningGlyph,
} from '../icons/Glyph';
import { Empty, ErrorState, SkeletonList } from '../state';
import { TurnFiles, TurnReply, WorkActions } from './TurnWork';
import type { TranscriptTurnLandmark } from './transcriptTurnLandmarks';
import { type TurnWorkState, type WorkItem, workTurns } from './turnWorkModel';
import './TranscriptTurnBrowser.css';
import './ChatWork.css';

type Jump = (index: number, row?: string) => void;

export default function ChatWork({
  target,
  work,
  landmarks,
  jump,
}: {
  target: WorkTarget;
  work?: TurnWorkState;
  landmarks: readonly TranscriptTurnLandmark[];
  jump: Jump;
}) {
  const [view, select] =
    useState<SessionInventoryScope['kind']>('whole-session');
  if (!target.requestScope.isCurrent() || !work)
    return <ErrorState variant="compact" title="Chat history unavailable" />;

  const turns = work.ready ? workTurns(landmarks, work.rows) : [];
  const latest = [...turns]
    .reverse()
    .find(({ replies }) =>
      replies.some(
        (row) => row.kind === 'message:assistant' && row.message.answerEligible,
      ),
    );
  const answer = latest?.mark.turnId && latest.sessionId ? latest : undefined;
  const current = view === 'current-answer' && answer ? answer : undefined;
  const scope: SessionInventoryScope = current
    ? {
        kind: 'current-answer',
        sessionId: current.sessionId!,
        turnId: current.mark.turnId!,
      }
    : view === 'kept-in-task' && target.taskId
      ? {
          kind: 'kept-in-task',
          sessionId: target.sessionId,
          taskId: target.taskId,
        }
      : { kind: 'whole-session', sessionId: target.sessionId };
  const reveal: Jump = (index, row) => {
    jump(index, row);
    if (!target.inline) target.close();
  };
  const earlier = new Set(
    turns.flatMap(({ sessionId }) =>
      sessionId && sessionId !== target.sessionId ? [sessionId] : [],
    ),
  );
  return (
    <div className="chat-inspector__details turn-work chat-work">
      <fieldset className="turn-work__views" aria-label="Work scope">
        <Button
          variant="ghost"
          active={scope.kind === 'whole-session'}
          aria-pressed={scope.kind === 'whole-session'}
          onClick={() => select('whole-session')}
        >
          Whole chat
        </Button>
        <Button
          variant="ghost"
          active={!!current}
          aria-pressed={!!current}
          disabled={!answer}
          onClick={() => select('current-answer')}
        >
          Latest answer
        </Button>
        {target.taskId && (
          <Button
            variant="ghost"
            active={scope.kind === 'kept-in-task'}
            aria-pressed={scope.kind === 'kept-in-task'}
            onClick={() => select('kept-in-task')}
          >
            Kept in Task
          </Button>
        )}
      </fieldset>
      {scope.kind === 'whole-session' && (
        <>
          <WorkActions
            work={work}
            turns={turns}
            jump={reveal}
            close={target.close}
            showPartial
          />
          {work.ready && target.running && (
            <section>
              <h3>Running now</h3>
              {target.running}
            </section>
          )}
        </>
      )}
      {!work.ready ? (
        <SkeletonList count={3} label="Updating history" />
      ) : (
        <>
          {current && <TurnReply item={current} jump={reveal} />}
          <section>
            <h3>
              {scope.kind === 'kept-in-task' ? 'Kept in Task' : 'Produced'}
            </h3>
            <Produced
              key={JSON.stringify([target.requestScope.authorityKey, scope])}
              target={target}
              scope={scope}
            />
            {scope.kind === 'whole-session' &&
              [...earlier].map((sessionId, index) => (
                <EarlierOutputs
                  key={sessionId}
                  target={target}
                  sessionId={sessionId}
                  number={index + 1}
                />
              ))}
          </section>
          {scope.kind !== 'kept-in-task' && (
            <section>
              <TurnFiles
                turns={current ? [current] : turns}
                conversationId={target.conversationId}
                revision={work.revision}
                jump={reveal}
                partial={!current && work.partial}
              />
            </section>
          )}
          {scope.kind !== 'kept-in-task' && (
            <Activity
              key={scope.kind}
              work={work}
              turns={current ? [current] : turns}
              current={current}
              jump={reveal}
            />
          )}
        </>
      )}
    </div>
  );
}

function EarlierOutputs({
  number,
  target,
  sessionId,
}: {
  target: WorkTarget;
  sessionId: string;
  number: number;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        variant="ghost"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        Before handoff {number} <ArrowRightGlyph />
      </Button>
      {open && (
        <Produced
          key={target.requestScope.authorityKey}
          target={target}
          scope={{ kind: 'whole-session', sessionId }}
        />
      )}
    </>
  );
}

type ProducedProps = { target: WorkTarget; scope: SessionInventoryScope };

function Produced({ target, scope }: ProducedProps) {
  const query = useSessionInventoryQuery(scope, {
    requestScope: target.requestScope,
  });
  if (query.isLoading)
    return <SkeletonList count={1} label="Loading outputs" />;
  if (
    !query.data ||
    query.isError ||
    sessionInventoryScopeKey(query.data.scope) !==
      sessionInventoryScopeKey(scope)
  )
    return (
      <ErrorState
        variant="compact"
        title="Outputs unavailable"
        onRetry={() => void query.refetch()}
      />
    );
  const model = buildSessionInventoryViewModel(query.data, {
    scope,
    groupId: 'outputs',
  });
  // A handoff keeps the conversation but changes the execution id. Read
  // earlier executions only when expanded, retaining the SDK's scope checks.
  const groups = model.groups.filter((group) =>
    scope.kind === 'kept-in-task'
      ? group.id === 'kept'
      : group.id === 'outputs' ||
        (group.id === 'work-items' && scope.kind === 'whole-session'),
  );
  if (groups.every((group) => group.state === 'empty' && !group.continuation))
    return (
      <Empty
        label={
          scope.kind === 'kept-in-task'
            ? 'Nothing kept yet'
            : 'No recorded outputs'
        }
        variant="compact"
      />
    );
  return (
    <>
      {groups.map((group) => (
        <OutputGroup
          key={group.id}
          group={group}
          projection={query.data!}
          target={target}
          scope={scope}
          refresh={() => void query.refetch()}
        />
      ))}
    </>
  );
}

function OutputGroup({
  group,
  projection,
  target,
  scope,
  refresh,
}: ProducedProps & {
  group: SessionInventoryViewGroup;
  projection: AnySessionInventoryProjection;
  refresh: () => void;
}) {
  const [next, load] = useState(false);
  const page = useSessionInventoryGroupPage(
    scope,
    group.id,
    group.continuation,
    { requestScope: target.requestScope, enabled: next },
  );
  const merged =
    next && page.data?.group.id === group.id
      ? mergeSessionInventoryGroupPages(projection, [page.data], scope)
      : undefined;
  const combined =
    merged &&
    buildSessionInventoryViewModel(merged, {
      scope,
      groupId: group.id,
    }).groups.find((entry) => entry.id === group.id);
  const previousKeys = new Set(
    projection.groups
      .find((entry) => entry.id === group.id)
      ?.items.map((item) => item.key),
  );
  const more = combined && {
    ...combined,
    items: combined.items.filter((item) => !previousKeys.has(item.key)),
  };
  return (
    <>
      {group.state !== 'available' && group.state !== 'empty' && (
        <p>{group.stateCopy}</p>
      )}
      {group.items.map((item) => (
        <ProducedItem
          key={item.key}
          item={item}
          target={target}
          scope={scope}
          refresh={refresh}
        />
      ))}
      {group.continuation &&
        (!next ? (
          <Button variant="ghost" onClick={() => load(true)}>
            More {group.label.toLowerCase()}
          </Button>
        ) : page.isLoading ? (
          <SkeletonList count={1} label="Loading more" />
        ) : page.isError || !more || !merged ? (
          <ErrorState
            variant="compact"
            title="More outputs unavailable"
            onRetry={() => void page.refetch()}
          />
        ) : (
          <OutputGroup
            key={group.continuation}
            group={more}
            projection={merged}
            target={target}
            scope={scope}
            refresh={refresh}
          />
        ))}
    </>
  );
}

function ProducedItem({
  item,
  target,
  scope,
  refresh,
}: ProducedProps & { item: SessionInventoryViewItem; refresh: () => void }) {
  const [open, toggle] = useState(false);
  const file =
    item.row?.kind === 'station-session-output' &&
    item.row.output.descriptor.kind === 'workspace-file';
  return (
    <div className="chat-work__item">
      <Button
        variant="ghost"
        aria-expanded={open}
        onClick={() => toggle(!open)}
      >
        {file ||
        item.row?.kind === 'station-session-work-item' ||
        item.classification === 'kept' ? (
          <DocumentGlyph />
        ) : (
          <PullRequestGlyph />
        )}
        <span>{item.label}</span>
        <ArrowRightGlyph />
      </Button>
      {open && (
        <div className="chat-work__actions">
          {item.actions.length ? (
            item.actions.map((action) => (
              <InventoryAction
                key={action}
                action={action}
                item={item}
                currentProjectId={target.projectId}
                requestScope={target.requestScope}
                scope={scope}
                onDismiss={target.inline ? undefined : target.close}
                onUnavailable={refresh}
              />
            ))
          ) : (
            <SessionInventoryItemDetails
              item={item}
              requestScope={target.requestScope}
              onDismiss={target.close}
            />
          )}
        </div>
      )}
    </div>
  );
}

const outcomes = [
  ['success', 'Succeeded', CheckGlyph],
  ['error', 'Failed', WarningGlyph],
  ['cancelled', 'Cancelled', CloseGlyph],
  ['unresolved', 'No result', TimeGlyph],
] as const;
type ActivityRow = { label: string; turn?: WorkItem; row?: string };
type Group =
  | (typeof outcomes)[number][0]
  | 'Files sent'
  | 'Approvals'
  | 'Plans'
  | 'Checks'
  | 'Messages';

function Activity({
  work,
  turns,
  current,
  jump,
}: {
  work: TurnWorkState;
  turns: WorkItem[];
  current?: WorkItem;
  jump: Jump;
}) {
  const [selected, select] = useState<Group>();
  const rows: Record<Group, ActivityRow[]> = {
    success: [],
    error: [],
    cancelled: [],
    unresolved: [],
    Messages: [],
    'Files sent': [],
    Approvals: [],
    Plans: [],
    Checks: [],
  };
  const byTurn = new Map<string, WorkItem>();
  const results = new Map<string, { turn: WorkItem; row: string }>();
  const identity = (session?: string, id?: string) =>
    JSON.stringify([session, id]);
  for (const turn of turns) {
    if (turn.sessionId && turn.mark.turnId)
      byTurn.set(identity(turn.sessionId, turn.mark.turnId), turn);
    const prompt = work.rows[turn.mark.rowIndex];
    rows.Messages.push({ label: turn.mark.prompt, turn });
    if (prompt?.kind === 'message:user') {
      for (const file of prompt.message.attachments ?? [])
        rows['Files sent'].push({ label: file.name, turn });
    }
    for (const reply of turn.replies) {
      if (reply.kind !== 'message:assistant') continue;
      for (const part of reply.message.contentParts ?? []) {
        if (part.sourceEventId)
          results.set(identity(turn.sessionId, part.sourceEventId), {
            turn,
            row: reply.id,
          });
      }
    }
  }
  for (const { event } of work.events) {
    const turn = byTurn.get(identity(event.threadId, event.turnId));
    if (current && !turn) continue;
    const destination = results.get(
      identity(event.threadId, event.eventId),
    ) ?? { turn, row: turn?.reply };
    switch (event.method) {
      case 'tool.completed':
        rows[event.status].push({ label: event.toolName, ...destination });
        break;
      case 'request.resolved':
        rows.Approvals.push({ label: event.status, ...destination });
        break;
      case 'plan.updated':
        rows.Plans.push({
          label:
            Array.isArray(event.entries) &&
            typeof event.entries[0]?.content === 'string'
              ? event.entries[0].content
              : 'Plan update',
          ...destination,
        });
        break;
      case 'flow.gate-verdict':
        rows.Checks.push({
          label: [event.gateId, event.verdict].filter(Boolean).join(' · '),
          ...destination,
        });
    }
  }
  const count = (length: number) =>
    work.partial ? (length ? `${length}+` : '–') : String(length);
  const toggle = (key: Group) => select(selected === key ? undefined : key);
  const calls = outcomes.reduce((sum, [key]) => sum + rows[key].length, 0);
  return (
    <section>
      <h3>Tool calls · {count(calls)}</h3>
      <div className="chat-work__outcomes">
        {outcomes.map(([key, label, Icon]) => (
          <Button
            key={key}
            data-outcome={key}
            variant="ghost"
            aria-pressed={selected === key}
            active={selected === key}
            onClick={() => toggle(key)}
            disabled={!rows[key].length}
          >
            <Icon />
            <span>{label}</span>
            {count(rows[key].length)}
          </Button>
        ))}
      </div>
      <div className="chat-work__groups">
        {(
          ['Messages', 'Files sent', 'Approvals', 'Plans', 'Checks'] as const
        ).map((key) => (
          <Button
            key={key}
            size="sm"
            variant="secondary"
            active={selected === key}
            aria-pressed={selected === key}
            onClick={() => toggle(key)}
            disabled={!rows[key].length}
          >
            {key} {count(rows[key].length)}
          </Button>
        ))}
      </div>
      {selected &&
        [...rows[selected]].reverse().map(({ label, turn, row }, index) =>
          selected === 'Messages' && turn ? (
            <TurnReply key={turn.mark.rowId} item={turn} jump={jump} />
          ) : turn ? (
            <div
              key={JSON.stringify([turn.mark.rowId, label, index])}
              className="turn-work__pair"
            >
              <Button variant="ghost" onClick={() => jump(turn.index, row)}>
                <span>{label}</span>
                <ArrowRightGlyph />
              </Button>
            </div>
          ) : (
            <p key={JSON.stringify([label, index])}>{label}</p>
          ),
        )}
    </section>
  );
}
