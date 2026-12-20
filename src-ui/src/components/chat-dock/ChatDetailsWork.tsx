import {
  buildSessionInventoryViewModel,
  type SessionInventoryViewItem,
} from '@kontourai/station-basis-pane/session-inventory-view';
import type {
  SessionInventoryScope,
  SessionInventoryV2GroupId,
} from '@kontourai/station-contracts/session-inventory';
import type { StationBasisProjection } from '@kontourai/station-contracts/task-basis';
import type { TurnChangedFile } from '@kontourai/station-contracts/turn-changed-files';
import type { ApiRequestScope } from '@kontourai/station-sdk/client';
import { useSessionInventoryQuery } from '@kontourai/station-sdk/session-inventory';
import { buildBasisPanelViewModel } from '@kontourai/surface/basis/view';
import { useMemo, useState } from 'react';
import type { StationConnection } from '../../connections/station-connection';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import type { ChatMessage } from '../../types';
import { formatDateTime } from '../../utils/relativeTime';
import { KeepAnswerInTask } from '../../workspace-panes/KeepAnswerInTask';
import { Button } from '../Button';
import { Count } from '../Count';
import {
  resolveTurnEngine,
  resolveTurnModelIdentity,
} from '../chat/message-bubble/utils';
import { TurnProvenanceCard } from '../chat/TurnProvenanceCard';
import { PageCallout } from '../PageCallout';
import { StatusChip } from '../StatusChip';
import { Empty, ErrorState, SkeletonBlock } from '../state';
import { Tag } from '../Tag';
import type { ChatDetailsIntent } from './chatDetailsIntent';
import { AtLeastCount, ToolCallOutcomeStrip } from './ToolCallOutcomeStrip';

const fileLetters = {
  added: 'A',
  modified: 'M',
  deleted: 'D',
  renamed: 'R',
} satisfies Record<TurnChangedFile['status'], string>;

function ChangedFiles({
  messages,
  complete,
  onReview,
}: {
  messages: readonly ChatMessage[];
  complete: boolean;
  onReview?: () => void;
}) {
  const { files, unavailable, missing } = useMemo(() => {
    const files = new Map<string, TurnChangedFile>();
    let unavailable = 0;
    let missing = 0;
    for (const message of messages) {
      if (!message.answerEligible) continue;
      const change = message.changedFiles;
      if (change?.status === 'available') {
        for (const file of change.files) files.set(file.path, file);
      } else if (change?.status === 'unavailable') unavailable += 1;
      else missing += 1;
    }
    return { files: [...files.values()], unavailable, missing };
  }, [messages]);
  const exact = complete && missing === 0 && unavailable === 0;
  return (
    <section>
      <h4>
        Changed files{' '}
        {exact ? (
          <Count value={files.length} />
        ) : (
          <AtLeastCount value={files.length} />
        )}
      </h4>
      {unavailable > 0 && (
        <p>
          {unavailable}{' '}
          {unavailable === 1 ? 'answer couldn’t' : 'answers couldn’t'} be
          compared.
        </p>
      )}
      {(!complete || missing > 0) && <p>Earlier answers aren’t checked.</p>}
      {files.length > 0 && (
        <ul className="chat-details-work__list">
          {files.map((file) => (
            <li key={file.path}>
              <Tag>
                <span aria-hidden="true">{fileLetters[file.status]}</span>
                <span className="sr-only">{file.status}</span>
              </Tag>{' '}
              <bdi>
                {file.previousPath ? `${file.previousPath} → ` : ''}
                {file.path}
              </bdi>
            </li>
          ))}
        </ul>
      )}
      {onReview && (
        <Button size="sm" variant="ghost" onClick={onReview}>
          Review
        </Button>
      )}
    </section>
  );
}

function ProducedRow({
  item,
  requestScope,
  projectId,
}: {
  item: SessionInventoryViewItem;
  requestScope: ApiRequestScope & { isCurrent: () => boolean };
  projectId?: string;
}) {
  const [inspecting, setInspecting] = useState(false);
  const row = item.row;
  const output =
    row?.kind === 'station-session-output' ? row.output : undefined;
  const work = row?.kind === 'station-session-work-item' ? row : undefined;
  const sessionId = output?.ref.sessionId ?? work?.sessionId ?? '';
  const turnId = output?.turnId ?? work?.turnId ?? '';
  const answer = useSessionInventoryQuery(
    { kind: 'current-answer', sessionId, turnId },
    { enabled: false, requestScope },
  );
  const binding = answer.data?.basisBinding;
  const canKeep = Boolean(
    requestScope.isCurrent() &&
      projectId &&
      sessionId &&
      turnId &&
      answer.isSuccess &&
      binding?.sessionId === sessionId &&
      binding.turnId === turnId,
  );
  return (
    <li>
      <bdi>{item.label}</bdi>{' '}
      <Button
        size="sm"
        variant="ghost"
        aria-expanded={inspecting}
        onClick={() => setInspecting((open) => !open)}
      >
        Inspect
      </Button>
      {inspecting && (
        <p>
          {output?.descriptor.kind === 'workspace-file' ? (
            <bdi>{output.descriptor.relativePath}</bdi>
          ) : (
            item.relation
          )}
        </p>
      )}
      {canKeep && (
        <KeepAnswerInTask
          sessionId={sessionId}
          turnId={turnId}
          currentProjectId={projectId}
          requestScope={requestScope}
        />
      )}
    </li>
  );
}

function producedTime(item: SessionInventoryViewItem) {
  const row = item.row;
  if (row?.kind === 'station-session-output') return row.output.declaredAt;
  if (row?.kind === 'station-session-work-item') return row.observedAt;
  return '';
}

function producedKey(item: SessionInventoryViewItem) {
  const row = item.row;
  if (row?.kind === 'station-session-work-item')
    return JSON.stringify([
      row.provider.host,
      row.repository.owner,
      row.repository.name,
      row.workItemRef,
    ]);
  if (
    row?.kind === 'station-session-output' &&
    row.output.descriptor.kind === 'pull-request'
  ) {
    const { host, repository, ref } = row.output.descriptor;
    return JSON.stringify([host, repository.owner, repository.name, ref]);
  }
  return item.key;
}

function formatAssessmentTime(value: string) {
  const time = new Date(value);
  if (!Number.isFinite(time.getTime())) return value;
  return new Intl.DateTimeFormat(undefined, {
    hour: '2-digit',
    minute: '2-digit',
  }).format(time);
}

function AnswerAssessment({ basis }: { basis?: StationBasisProjection }) {
  const model = basis ? buildBasisPanelViewModel(basis) : undefined;
  const assessment = model?.assessment;
  if (!model || !assessment?.found) {
    const observedAt = basis?.assessment.observedAt;
    return (
      <section aria-label="Assessment">
        <StatusChip tone="neutral">Not assessed</StatusChip>
        {observedAt && (
          <p>
            Current as of{' '}
            <time dateTime={observedAt}>
              {formatAssessmentTime(observedAt)}
            </time>
          </p>
        )}
        <p>This shows what the agent did, not whether the answer is right.</p>
      </section>
    );
  }
  const claim =
    basis?.assessment.state === 'available'
      ? basis.assessment.value.claim
      : undefined;
  const asOf = claim?.freshness?.asOf ?? assessment.policy?.evaluatedAt;
  const blocking = assessment.evidence.some((group) =>
    group.items.some((item) => item.blocksClaim),
  );
  const labels = {
    entails: 'Supports it',
    cited: 'Cited',
    undeclared: 'Link not stated',
    counterevidence: 'Against it',
  };
  return (
    <section aria-label="Assessment">
      <StatusChip tone={blocking ? 'negative' : model.standing.tone}>
        {blocking ? 'Blocked' : model.standing.label}
      </StatusChip>
      {claim?.freshness?.stale ? (
        <p>Needs refresh</p>
      ) : (
        asOf && (
          <p>
            Current as of{' '}
            <time dateTime={asOf}>{formatAssessmentTime(asOf)}</time>
          </p>
        )
      )}
      {claim && (
        <blockquote>
          <bdi>{claim.subject.subjectId}</bdi>
        </blockquote>
      )}
      {assessment.policy && (
        <p>
          {assessment.policy.id} ·{' '}
          {assessment.policy.outcome === 'satisfied' ? 'met' : 'not met'}
          {assessment.policy.reasons.length > 0
            ? ` · ${assessment.policy.reasons.join(', ')}`
            : ''}
        </p>
      )}
      <ul className="chat-details-work__list">
        {assessment.evidence.map((group) => (
          <li key={group.id}>
            <strong>
              {labels[group.id]} <Count value={group.items.length} />
            </strong>
            <ul className="chat-details-work__list">
              {group.items.map((item) => (
                <li key={item.id}>
                  <bdi>{item.source}</bdi>
                  {item.locator && (
                    <>
                      {' '}
                      · <bdi>{item.locator}</bdi>
                    </>
                  )}
                  {item.observedAt && (
                    <>
                      {' '}
                      ·{' '}
                      <time dateTime={item.observedAt}>
                        {formatDateTime(item.observedAt)}
                      </time>
                    </>
                  )}
                  {item.supportStrength && ` · ${item.supportStrength}`}
                  {item.blocksClaim && (
                    <>
                      {' '}
                      <Tag>Blocks</Tag>
                    </>
                  )}
                </li>
              ))}
            </ul>
          </li>
        ))}
      </ul>
    </section>
  );
}

export function ChatDetailsWork({
  sessionId,
  messages: liveMessages,
  readTranscript,
  station,
  projectId,
  taskId,
  conversationCanMutate,
  answer,
  answerRecord,
  onOpenChanges,
}: {
  sessionId?: string;
  messages: readonly ChatMessage[];
  readTranscript?: () =>
    | { messages: readonly ChatMessage[]; hasEarlierMessages: boolean }
    | undefined;
  station?: StationConnection | null;
  projectId?: string;
  taskId?: string;
  conversationCanMutate: boolean;
  answer?: ChatDetailsIntent['answer'];
  answerRecord?: ChatDetailsIntent['answerRecord'];
  onOpenChanges?: () => void;
}) {
  const transcript = readTranscript?.();
  const messages = transcript?.messages ?? liveMessages;
  const answers = useMemo(
    () => messages.filter((message) => message.answerEligible).reverse(),
    [messages],
  );
  const latest = answers.find(
    (message) => message.answerEligible && message.turnId && message.sessionId,
  );
  const [scopeChoice, setScopeChoice] = useState<'whole' | 'answer' | 'kept'>(
    answer ? 'answer' : 'whole',
  );
  const [list, setList] = useState<SessionInventoryV2GroupId>();
  const selection =
    answer ??
    (latest?.sessionId && latest.turnId
      ? { sessionId: latest.sessionId, turnId: latest.turnId }
      : undefined);
  const scope: SessionInventoryScope =
    scopeChoice === 'answer' && selection
      ? { kind: 'current-answer', ...selection }
      : scopeChoice === 'kept' && taskId && sessionId
        ? { kind: 'kept-in-task', sessionId, taskId }
        : { kind: 'whole-session', sessionId: sessionId ?? '' };
  const selected =
    scope.kind === 'current-answer'
      ? answers.find(
          (message) =>
            message.sessionId === scope.sessionId &&
            message.turnId === scope.turnId &&
            message.answerEligible,
        )
      : undefined;
  const modelIdentity = selected
    ? resolveTurnModelIdentity(selected)
    : undefined;
  const modelName =
    modelIdentity?.source === 'envelope'
      ? (
          modelIdentity.claims.find(({ slot }) => slot !== 'requested') ??
          modelIdentity.claims[0]
        )?.value
      : selected?.model;
  const engineName = selected ? resolveTurnEngine(selected)?.name : undefined;
  const asked =
    selected &&
    messages.find(
      (message) =>
        message.role === 'user' && message.turnId === selected.turnId,
    );
  const authority = useHostRequestAuthorityScope();
  const canRead =
    !station && authority?.isCurrent() === true && Boolean(scope.sessionId);
  const inventory = useSessionInventoryQuery(scope, {
    enabled: canRead,
    requestScope: authority ?? undefined,
  });
  const projection =
    canRead && inventory.isSuccess ? inventory.data : undefined;
  const model =
    projection &&
    buildSessionInventoryViewModel(
      projection,
      { scope, groupId: list ?? 'outputs' },
      'full',
    );
  const group = (id: SessionInventoryV2GroupId) =>
    model?.groups.find((value) => value.id === id);
  const rawGroup = (id: SessionInventoryV2GroupId) =>
    projection?.groups.find((value) => value.id === id);
  const execution = rawGroup('execution');
  const produced = [
    ...(group('outputs')?.items ?? []),
    ...(group('work-items')?.items ?? []),
  ].sort((left, right) =>
    producedTime(right).localeCompare(producedTime(left)),
  );
  const seen = new Set<string>();
  const distinctProduced = produced.filter((item) => {
    const key = producedKey(item);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  const listGroup = list ? group(list) : undefined;
  const showAnswer = scope.kind === 'current-answer';
  const assessed =
    projection?.basis?.assessment.state === 'available' &&
    projection.basis.assessment.value.found;
  const files = (
    <ChangedFiles
      messages={showAnswer ? (selected ? [selected] : []) : messages}
      complete={
        showAnswer
          ? Boolean(selected)
          : transcript?.hasEarlierMessages === false
      }
      onReview={onOpenChanges}
    />
  );
  const tools = execution?.state === 'available' && (
    <ToolCallOutcomeStrip
      items={execution.items}
      partial={
        execution.count?.kind === 'at-least' || Boolean(execution.continuation)
      }
      onOpen={() => setList('execution')}
    />
  );

  if (list && listGroup) {
    return (
      <section>
        <Button variant="ghost" onClick={() => setList(undefined)}>
          ‹ Work
        </Button>
        <h4>
          {listGroup.label} {listGroup.count}
        </h4>
        <ul className="chat-details-work__list">
          {listGroup.items.map((item) => (
            <li key={item.key}>
              <bdi>{item.label}</bdi> {item.status}
            </li>
          ))}
        </ul>
        {listGroup.continuation && <p>More items were recorded.</p>}
      </section>
    );
  }
  return (
    <div className="content-stack">
      <fieldset aria-label="Work scope" className="chat-details-work__chips">
        <Button
          variant="secondary"
          aria-pressed={scope.kind === 'whole-session'}
          onClick={() => setScopeChoice('whole')}
        >
          Whole chat
        </Button>
        <Button
          variant="secondary"
          aria-pressed={showAnswer}
          disabled={!selection}
          onClick={() => setScopeChoice('answer')}
        >
          {answer ? 'This answer' : 'Latest answer'}
        </Button>
        {taskId && sessionId && !station && (
          <Button
            variant="secondary"
            aria-pressed={scope.kind === 'kept-in-task'}
            onClick={() => setScopeChoice('kept')}
          >
            Kept in Task
          </Button>
        )}
      </fieldset>
      {canRead && inventory.isLoading && (
        <SkeletonBlock label="Loading chat work" />
      )}
      {canRead && inventory.isError && (
        <ErrorState
          variant="compact"
          title="Couldn’t read this chat’s work"
          action={
            <Button onClick={() => void inventory.refetch()}>Retry</Button>
          }
        />
      )}
      {station && (
        <Empty
          variant="compact"
          label={`Inventory stays on ${station.stationName}.`}
        />
      )}
      {scope.kind === 'kept-in-task' ? (
        <section>
          <h4>Kept in Task</h4>
          {group('kept')?.items.length ? (
            <ul className="chat-details-work__list">
              {group('kept')?.items.map((item) => (
                <li key={item.key}>
                  <bdi>{item.label}</bdi>
                </li>
              ))}
            </ul>
          ) : !inventory.isLoading && !inventory.isError ? (
            <Empty variant="compact" label="Nothing kept in this Task" />
          ) : null}
        </section>
      ) : showAnswer ? (
        <>
          <div>
            <h4>
              This answer
              {selected?.timestamp
                ? ` · ${formatDateTime(selected.timestamp)}`
                : ''}
              {modelName ? ` · ${modelName}` : ''}
              {engineName ? ` · ${engineName}` : ''}
            </h4>
            {selected?.provenance !== undefined && (
              <details>
                <summary>Full record</summary>
                <TurnProvenanceCard
                  provenance={selected.provenance}
                  accountableHuman={answerRecord?.accountableHuman}
                  shareContent={
                    conversationCanMutate && authority?.isCurrent()
                      ? answerRecord?.shareContent
                      : undefined
                  }
                  defaultOpen
                />
              </details>
            )}
          </div>
          {!inventory.isLoading && !inventory.isError && (
            <AnswerAssessment basis={projection?.basis} />
          )}
          {assessed ? (
            <details>
              <summary>
                What this answer used
                {group('execution')?.count &&
                  ` · ${group('execution')?.count} tool calls`}
              </summary>
              {asked && <Asked content={asked.content} />}
              {tools}
              {files}
            </details>
          ) : (
            <>
              {asked && <Asked content={asked.content} />}
              {tools}
              {files}
            </>
          )}
          {group('sources')?.items.length ? (
            <Button variant="ghost" onClick={() => setList('sources')}>
              Sources
            </Button>
          ) : null}
        </>
      ) : (
        <>
          {group('attention')?.items.length ? (
            <PageCallout
              calloutId="chat-work-attention"
              ariaLabel="Attention"
              tone="warning"
            >
              <ul className="chat-details-work__list">
                {group('attention')?.items.map((item) => (
                  <li key={item.key}>{item.label}</li>
                ))}
              </ul>
            </PageCallout>
          ) : null}
          {group('live-now')?.items.length ? (
            <section>
              <h4>Running now</h4>
              <ul className="chat-details-work__list">
                {group('live-now')?.items.map((item) => (
                  <li key={item.key}>
                    <StatusChip tone="active" running>
                      Working
                    </StatusChip>{' '}
                    <bdi>{item.label}</bdi>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
          {canRead && model && (
            <section>
              <h4>Produced</h4>
              {distinctProduced.length && authority ? (
                <ul className="chat-details-work__list">
                  {distinctProduced.map((item) => (
                    <ProducedRow
                      key={item.key}
                      item={item}
                      requestScope={authority}
                      projectId={conversationCanMutate ? projectId : undefined}
                    />
                  ))}
                </ul>
              ) : (
                <Empty variant="compact" label="Nothing produced yet" />
              )}
            </section>
          )}
          {files}
          {tools}
          <div className="chat-details-work__chips">
            {(['inputs', 'decisions', 'verification-delivery'] as const).map(
              (id) => {
                const entry = group(id);
                return (
                  entry &&
                  entry.state !== 'empty' && (
                    <Button
                      key={id}
                      size="sm"
                      variant="secondary"
                      onClick={() => setList(id)}
                    >
                      {entry.label} {entry.count}
                    </Button>
                  )
                );
              },
            )}
          </div>
        </>
      )}
      {showAnswer &&
        projectId &&
        conversationCanMutate &&
        projection?.basisBinding &&
        authority?.isCurrent() && (
          <KeepAnswerInTask
            key={scope.turnId}
            sessionId={scope.sessionId}
            turnId={scope.turnId}
            currentProjectId={projectId}
            requestScope={authority}
          />
        )}
    </div>
  );
}

function Asked({ content }: { content: string }) {
  const [expanded, setExpanded] = useState(false);
  return (
    <div>
      <h4>Asked</h4>
      <p className={expanded ? undefined : 'chat-details-work__asked'}>
        {content}
      </p>
      <Button
        size="sm"
        variant="ghost"
        aria-expanded={expanded}
        onClick={() => setExpanded(!expanded)}
      >
        {expanded ? 'Show less' : 'Show all'}
      </Button>
    </div>
  );
}
