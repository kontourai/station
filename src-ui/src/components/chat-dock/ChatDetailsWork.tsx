import { SessionInventory } from '@kontourai/station-basis-pane/session-inventory';
import {
  buildSessionInventoryViewModel,
  mergeSessionInventoryGroupPages,
  type SessionInventorySelection,
  type SessionInventoryViewItem,
} from '@kontourai/station-basis-pane/session-inventory-view';
import { pullRequestWording } from '@kontourai/station-contracts/conversation-pull-request-links';
import type {
  AnySessionInventoryGroupPage,
  SessionInventoryScope,
  SessionInventoryV2GroupId,
  SessionInventoryV2Row,
} from '@kontourai/station-contracts/session-inventory';
import type { StationBasisProjection } from '@kontourai/station-contracts/task-basis';
import type { TurnChangedFile } from '@kontourai/station-contracts/turn-changed-files';
import type { ApiRequestScope } from '@kontourai/station-sdk/client';
import {
  useSessionInventoryGroupPage,
  useSessionInventoryQuery,
} from '@kontourai/station-sdk/session-inventory';
import { buildBasisPanelViewModel } from '@kontourai/surface/basis/view';
import { Suspense, useEffect, useId, useMemo, useState } from 'react';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import type { ChatMessage } from '../../types';
import { plural } from '../../utils/plural';
import { formatDateTime } from '../../utils/relativeTime';
import { KeepAnswerInTask } from '../../workspace-panes/KeepAnswerInTask';
import { LazySessionOutputInspector } from '../../workspace-panes/LazySessionOutputInspector';
import { SessionInventoryItemDetails } from '../../workspace-panes/SessionInventoryItemDetails';
import { useOutputFileOpener } from '../../workspace-panes/useOutputFileOpener';
import '../../workspace-panes/SessionInventory.css';
import { ActionOverflowMenu } from '../ActionOverflowMenu';
import { InventoryCount } from '../AtLeastCount';
import { Button } from '../Button';
import { Count } from '../Count';
import {
  resolveTurnEngine,
  resolveTurnModelIdentity,
} from '../chat/message-bubble/utils';
import { TurnProvenanceCard } from '../chat/TurnProvenanceCard';
import { DisclosureToggle } from '../DisclosureToggle';
import { FilterChips } from '../FilterChips';
import { PageCallout } from '../PageCallout';
import {
  linkKey,
  useConversationPullRequestLinks,
} from '../pull-requests/useConversationPullRequestLinks';
import { StatusChip } from '../StatusChip';
import {
  AttachedNotice,
  Empty,
  ErrorState,
  LastingState,
  SkeletonBlock,
} from '../state';
import { Tag } from '../Tag';
import type { ChatDetailsIntent } from './chatDetailsIntent';
import { ToolCallOutcomeStrip } from './ToolCallOutcomeStrip';

/** Each file's change in words, as Changes names it: never a bare letter. */
const fileChangeWords = {
  added: 'Added',
  modified: 'Changed',
  deleted: 'Deleted',
  renamed: 'Renamed',
} satisfies Record<TurnChangedFile['status'], string>;

/**
 * A narrower view of one inventory group, as ChatWork offered: one tool-call
 * outcome, the files sent with messages, or the plan snapshots.
 */
type WorkFilter = {
  label: string;
  keep: (row: SessionInventoryV2Row) => boolean;
};

const isAttachment = (row: SessionInventoryV2Row) =>
  row.kind === 'thread-authored-input' &&
  (row.inputKind === 'attachment' || row.attachmentDescriptors.length > 0);
const isPlan = (row: SessionInventoryV2Row) =>
  row.kind === 'station-plan-snapshot';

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
        {files.length > 0 && !exact ? (
          `At least ${plural(files.length, 'changed file')}`
        ) : (
          <>
            Changed files
            {files.length > 0 && (
              <>
                {' '}
                <Count value={files.length} />
              </>
            )}
          </>
        )}
      </h4>
      {/* What is known, in words: an unchecked answer never reads as none. */}
      {files.length === 0 && (
        <p>
          {exact
            ? 'No changed files in this chat.'
            : 'No changed files in the answers checked so far.'}
        </p>
      )}
      {unavailable > 0 && (
        <p>{plural(unavailable, 'answer')} couldn’t be compared.</p>
      )}
      {files.length > 0 && (!complete || missing > 0) && (
        <p>Earlier answers aren’t included.</p>
      )}
      {files.length > 0 && (
        <ul className="chat-details-work__list">
          {files.map((file) => (
            <li key={file.path}>
              <Tag>{fileChangeWords[file.status]}</Tag>{' '}
              <bdi>
                {file.previousPath ? `${file.previousPath} → ` : ''}
                {file.path}
              </bdi>
            </li>
          ))}
        </ul>
      )}
      {onReview && (
        <Button
          size="sm"
          variant="secondary"
          className="chat-details-work__review"
          onClick={onReview}
        >
          Review changes
        </Button>
      )}
    </section>
  );
}

function ProducedRow({
  item,
  onCloseDetails,
  requestScope,
  projectId,
}: {
  item: SessionInventoryViewItem;
  onCloseDetails?: () => void;
  requestScope: ApiRequestScope & { isCurrent: () => boolean };
  projectId?: string;
}) {
  const [showDetails, setShowDetails] = useState(false);
  const [inspectTrigger, setInspectTrigger] = useState<HTMLElement>();
  const [menuOpen, setMenuOpen] = useState(false);
  const [picker, setPicker] = useState<{
    trigger: HTMLElement;
    revision: number;
    sessionId: string;
    turnId: string;
    projectId: string;
    requestScope: ApiRequestScope;
  }>();
  const row = item.row;
  const output =
    row?.kind === 'station-session-output' ? row.output : undefined;
  const isFile = output?.descriptor.kind === 'workspace-file';
  const openFile = useOutputFileOpener(output, onCloseDetails);
  const pending = isFile ? (
    <StatusChip tone="active" role="status" running>
      Opening…
    </StatusChip>
  ) : (
    <SkeletonBlock count={2} label="Loading output" />
  );
  const work = row?.kind === 'station-session-work-item' ? row : undefined;
  const sessionId = output?.ref.sessionId ?? work?.sessionId ?? '';
  const turnId = output?.turnId ?? work?.turnId ?? '';
  const answer = useSessionInventoryQuery(
    { kind: 'current-answer', sessionId, turnId },
    {
      enabled:
        menuOpen &&
        Boolean(projectId && sessionId && turnId) &&
        requestScope.isCurrent(),
      requestScope,
    },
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
      <bdi>{item.label}</bdi> {item.status && <Tag>{item.status}</Tag>}
      <ActionOverflowMenu
        label={`Actions for ${item.label}`}
        onOpenChange={setMenuOpen}
        actions={[
          ...(output
            ? [
                {
                  key: 'inspect',
                  label: isFile ? 'Open' : 'Inspect output',
                  haspopup: 'dialog' as const,
                  onSelect: (trigger: HTMLElement) => {
                    if (requestScope.isCurrent()) setInspectTrigger(trigger);
                  },
                },
              ]
            : []),
          {
            key: 'details',
            label: showDetails ? 'Hide details' : 'View details',
            onSelect: () => setShowDetails((open) => !open),
          },
          ...(canKeep && projectId
            ? [
                {
                  key: 'keep-in-task',
                  label: 'Keep in Task',
                  haspopup: 'dialog' as const,
                  onSelect: (trigger: HTMLElement) => {
                    if (!requestScope.isCurrent()) return;
                    setPicker((previous) => ({
                      trigger,
                      revision: (previous?.revision ?? 0) + 1,
                      sessionId,
                      turnId,
                      projectId,
                      requestScope,
                    }));
                  },
                },
              ]
            : []),
        ]}
      />
      {picker && (
        <KeepAnswerInTask
          key={picker.revision}
          sessionId={picker.sessionId}
          turnId={picker.turnId}
          currentProjectId={picker.projectId}
          requestScope={picker.requestScope}
          initialTrigger={picker.trigger}
        />
      )}
      {inspectTrigger && row?.kind === 'station-session-output' && (
        <Suspense fallback={pending}>
          <LazySessionOutputInspector
            row={row}
            requestScope={requestScope}
            returnFocusTarget={inspectTrigger}
            pending={pending}
            openInFolder={
              openFile
                ? () => {
                    if (requestScope.isCurrent()) openFile(inspectTrigger);
                  }
                : undefined
            }
            onClose={() => setInspectTrigger(undefined)}
          />
        </Suspense>
      )}
      {showDetails && (
        <SessionInventoryItemDetails item={item} requestScope={requestScope} />
      )}
    </li>
  );
}

/** "MERGED" → "Merged": a provider's state word as a Tag reads it. */
function sentenceCase(word: string) {
  return word.charAt(0) + word.slice(1).toLowerCase();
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
  conversationId,
  messages: liveMessages,
  readTranscript,
  hostInventory,
  stationName,
  projectId,
  taskId,
  conversationCanMutate,
  answer,
  answerRecord,
  onOpenChanges,
  onCloseDetails,
}: {
  sessionId?: string;
  /** This Station's chat whose linked pull requests join Produced. */
  conversationId?: string;
  messages: readonly ChatMessage[];
  readTranscript?: () =>
    | { messages: readonly ChatMessage[]; hasEarlierMessages: boolean }
    | undefined;
  hostInventory: boolean;
  stationName?: string;
  projectId?: string;
  taskId?: string;
  conversationCanMutate: boolean;
  answer?: ChatDetailsIntent['answer'];
  answerRecord?: ChatDetailsIntent['answerRecord'];
  onOpenChanges?: () => void;
  onCloseDetails?: () => void;
}) {
  const transcript = readTranscript?.();
  const messages = transcript?.messages ?? liveMessages;
  // Each execution this chat handed off from, oldest first: its outputs are
  // read only once its disclosure opens.
  const earlierSessions = [
    ...new Set(
      messages.flatMap((message) =>
        message.sessionId && message.sessionId !== sessionId
          ? [message.sessionId]
          : [],
      ),
    ),
  ];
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
  const [filter, setFilter] = useState<WorkFilter>();
  const openList = (id: SessionInventoryV2GroupId, narrowed?: WorkFilter) => {
    setFilter(narrowed);
    setList(id);
  };
  const [recordOpen, setRecordOpen] = useState(false);
  const [usedOpen, setUsedOpen] = useState(false);
  const recordId = useId();
  const usedId = useId();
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
    hostInventory &&
    authority?.isCurrent() === true &&
    Boolean(scope.sessionId);
  const inventory = useSessionInventoryQuery(scope, {
    enabled: canRead,
    requestScope: authority ?? undefined,
  });
  const projection = canRead ? inventory.data : undefined;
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
  // Linked pull requests join Produced, once each: a link the inventory
  // already lists as an output or work item is not listed again.
  // Read only for this Station's own chat, as the inventory is.
  const { links: pullRequestLinks } = useConversationPullRequestLinks(
    hostInventory ? (conversationId ?? '') : '',
  );
  const linkedPullRequests = (pullRequestLinks.data?.links ?? []).filter(
    (link) =>
      !seen.has(
        JSON.stringify([
          link.host,
          link.repository.owner,
          link.repository.name,
          link.ref,
        ]),
      ),
  );
  const pullRequestsGap = Boolean(
    hostInventory && conversationId && pullRequestLinks.error,
  );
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
      onOpen={() => openList('execution')}
      onOpenOutcome={(id, label) =>
        openList('execution', {
          label,
          keep: (row) =>
            row.kind === 'thread-tool-result' && row.terminalStatus === id,
        })
      }
    />
  );

  if (list && listGroup && projection && authority) {
    return (
      <WorkGroupList
        key={JSON.stringify([
          scope,
          list,
          authority.apiBase,
          authority.authorityKey,
        ])}
        projection={projection}
        initial={{ scope, groupId: list }}
        filter={filter}
        requestScope={authority}
        onBack={() => {
          setFilter(undefined);
          setList(undefined);
        }}
        onCloseDetails={onCloseDetails}
      />
    );
  }
  return (
    <div className="content-stack">
      <FilterChips
        label="Work scope"
        value={
          showAnswer
            ? 'answer'
            : scope.kind === 'kept-in-task'
              ? 'kept'
              : 'whole'
        }
        onSelect={setScopeChoice}
        options={[
          { value: 'whole', label: 'Whole chat' },
          {
            value: 'answer',
            label: answer ? 'This answer' : 'Latest answer',
            disabled: !selection,
          },
          ...(taskId && sessionId && hostInventory
            ? [{ value: 'kept' as const, label: 'Kept in Task' }]
            : []),
        ]}
      />
      {canRead && inventory.isLoading && (
        <SkeletonBlock label="Loading chat work" />
      )}
      {/* A failed read lies over what follows the scope, on its control:
          nothing below moves when it comes or goes. */}
      <div className="chat-details-work__scope-notice">
        <AttachedNotice
          place="over"
          side="top"
          notice={
            canRead && inventory.isError
              ? {
                  tone: 'warning',
                  text: 'Couldn’t read this chat’s work',
                  action: {
                    label: 'Retry',
                    onClick: () => void inventory.refetch(),
                  },
                }
              : null
          }
        />
      </div>
      {stationName && !hostInventory && (
        <Empty variant="compact" label={`Inventory stays on ${stationName}.`} />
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
              <>
                <DisclosureToggle
                  expanded={recordOpen}
                  onToggle={() => setRecordOpen((open) => !open)}
                  controls={recordId}
                >
                  Full record
                </DisclosureToggle>
                {recordOpen && (
                  <div id={recordId}>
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
                  </div>
                )}
              </>
            )}
          </div>
          {!inventory.isLoading && !inventory.isError && (
            <AnswerAssessment basis={projection?.basis} />
          )}
          {assessed ? (
            <>
              <DisclosureToggle
                expanded={usedOpen}
                onToggle={() => setUsedOpen((open) => !open)}
                controls={usedId}
              >
                What this answer used
                {execution?.count && (
                  <>
                    {' · '}
                    <InventoryCount count={execution.count} /> tool calls
                  </>
                )}
              </DisclosureToggle>
              {usedOpen && (
                <div id={usedId}>
                  {asked && <Asked content={asked.content} />}
                  {tools}
                  {files}
                </div>
              )}
            </>
          ) : (
            <>
              {asked && <Asked content={asked.content} />}
              {tools}
              {files}
            </>
          )}
          {group('inputs')?.items.length ? (
            <Button variant="ghost" onClick={() => openList('inputs')}>
              Messages
            </Button>
          ) : null}
          {group('sources')?.items.length ? (
            <Button variant="ghost" onClick={() => openList('sources')}>
              Sources
            </Button>
          ) : null}
        </>
      ) : (
        <>
          {/* What needs attention is part of the work as Details opens,
              not a message that comes after an action. */}
          {group('attention')?.items.length ? (
            <LastingState>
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
            </LastingState>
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
          {((canRead && model) ||
            linkedPullRequests.length > 0 ||
            pullRequestsGap) && (
            <section>
              <h4>Produced</h4>
              {(distinctProduced.length && authority) ||
              linkedPullRequests.length ||
              pullRequestsGap ? (
                <ul className="chat-details-work__list">
                  {authority &&
                    distinctProduced.map((item) => (
                      <ProducedRow
                        key={item.key}
                        item={item}
                        requestScope={authority}
                        onCloseDetails={onCloseDetails}
                        projectId={
                          conversationCanMutate ? projectId : undefined
                        }
                      />
                    ))}
                  {linkedPullRequests.map((link) => (
                    <li key={linkKey(link)}>
                      <bdi>
                        {pullRequestWording(link).reference}{' '}
                        {link.status.state === 'current'
                          ? link.status.title
                          : link.status.reason}
                      </bdi>{' '}
                      {link.status.state === 'current' && (
                        <Tag>{sentenceCase(link.status.pullRequestState)}</Tag>
                      )}
                    </li>
                  ))}
                  {pullRequestsGap && (
                    <li className="session-context-card__gap">
                      Pull requests unavailable
                    </li>
                  )}
                </ul>
              ) : (
                <Empty variant="compact" label="Nothing produced yet" />
              )}
              {canRead &&
                authority &&
                earlierSessions.map((earlier, index) => (
                  <EarlierProduced
                    key={earlier}
                    number={index + 1}
                    sessionId={earlier}
                    requestScope={authority}
                  />
                ))}
            </section>
          )}
          {files}
          {tools}
          <div className="chat-details-work__chips">
            {(['inputs', 'decisions', 'verification-delivery'] as const).map(
              (id) => {
                const entry = group(id);
                // Step results show only once a Flow step has put one there:
                // nothing captures them for a chat yet, and "not captured"
                // would otherwise draw a chip that opens an empty list.
                const shown =
                  id === 'verification-delivery'
                    ? Boolean(entry?.items.length)
                    : entry?.state !== 'empty';
                return (
                  entry &&
                  shown && (
                    <Button
                      key={id}
                      size="sm"
                      variant="secondary"
                      onClick={() => openList(id)}
                    >
                      {id === 'inputs' ? 'Messages' : entry.label} {entry.count}
                    </Button>
                  )
                );
              },
            )}
            {(
              [
                ['inputs', 'Files sent', isAttachment],
                ['execution', 'Plans', isPlan],
              ] as const
            ).map(([id, label, keep]) => {
              const raw = rawGroup(id);
              const rows = raw?.items.filter(keep) ?? [];
              // The preview holds two rows a group; with more to page in,
              // the chip stays and its list pages the rest.
              const partial =
                raw?.count?.kind === 'at-least' || Boolean(raw?.continuation);
              if (!rows.length && !(partial && raw?.state === 'available'))
                return null;
              return (
                <Button
                  key={label}
                  size="sm"
                  variant="secondary"
                  onClick={() => openList(id, { label, keep })}
                >
                  {label} {rows.length}
                  {partial ? '+' : ''}
                </Button>
              );
            })}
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

function WorkGroupList({
  projection,
  initial,
  filter,
  requestScope,
  onBack,
  onCloseDetails,
}: {
  projection: NonNullable<ReturnType<typeof useSessionInventoryQuery>['data']>;
  initial: SessionInventorySelection;
  filter?: WorkFilter;
  requestScope: ApiRequestScope;
  onBack: () => void;
  onCloseDetails?: () => void;
}) {
  const [selection, setSelection] = useState(initial);
  const [continuation, setContinuation] = useState<string>();
  const [pages, setPages] = useState<
    ReadonlyMap<string, AnySessionInventoryGroupPage>
  >(() => new Map());
  const page = useSessionInventoryGroupPage(
    selection.scope,
    selection.groupId,
    continuation,
    { enabled: continuation !== undefined, requestScope },
  );
  useEffect(() => {
    const next = page.data;
    if (continuation === undefined || !next) return;
    setPages((current) =>
      current.has(continuation)
        ? current
        : new Map(current).set(continuation, next),
    );
  }, [continuation, page.data]);
  const merged = mergeSessionInventoryGroupPages(
    projection,
    [...pages.values()],
    selection.scope,
  );
  const source = merged ?? projection;
  const model = buildSessionInventoryViewModel(
    filter
      ? ({
          ...source,
          groups: source.groups.map((group) =>
            group.id === selection.groupId
              ? {
                  ...group,
                  items: group.items.filter((row) =>
                    filter.keep(row as SessionInventoryV2Row),
                  ),
                }
              : group,
          ),
        } as typeof source)
      : source,
    selection,
    'full',
  );
  return (
    <section className="session-inventory chat-details-work__more">
      <Button variant="ghost" onClick={onBack}>
        ‹ Work
      </Button>
      {filter && <h4>{filter.label}</h4>}
      <SessionInventory
        titleOwner="group"
        focusGroupToken={0}
        model={model}
        onSelect={setSelection}
        onLoadMore={(_group, cursor) => setContinuation(cursor)}
        renderDetails={(item) => (
          <SessionInventoryItemDetails
            key={item.key}
            item={item}
            requestScope={requestScope}
            onDismiss={onCloseDetails}
          />
        )}
      />
      {continuation && page.isLoading && (
        <SkeletonBlock label="Loading more items" />
      )}
      {/* Lies over the list's end, where the next page would have come. */}
      <AttachedNotice
        place="over"
        notice={
          page.isError
            ? {
                tone: 'warning',
                text: 'More items are unavailable',
                action: { label: 'Retry', onClick: () => void page.refetch() },
              }
            : null
        }
      />
    </section>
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

/**
 * The outputs of an execution this chat handed off from, read only when
 * opened, with the same scope checks as the chat's own.
 */
function EarlierProduced({
  number,
  sessionId,
  requestScope,
}: {
  number: number;
  sessionId: string;
  requestScope: ApiRequestScope & { isCurrent: () => boolean };
}) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const scope = { kind: 'whole-session', sessionId } as const;
  const inventory = useSessionInventoryQuery(scope, {
    enabled: open,
    requestScope,
  });
  const outputs = inventory.data
    ? (buildSessionInventoryViewModel(inventory.data, {
        scope,
        groupId: 'outputs',
      }).groups.find((group) => group.id === 'outputs')?.items ?? [])
    : [];
  return (
    <div>
      <DisclosureToggle
        expanded={open}
        onToggle={() => setOpen(!open)}
        controls={id}
      >
        Before handoff {number}
      </DisclosureToggle>
      {open && (
        <div id={id}>
          {inventory.isLoading ? (
            <SkeletonBlock label="Loading earlier outputs" />
          ) : inventory.isError ? (
            <ErrorState
              variant="compact"
              title="Couldn’t read the earlier outputs"
              action={
                <Button onClick={() => void inventory.refetch()}>Retry</Button>
              }
            />
          ) : outputs.length ? (
            <ul className="chat-details-work__list">
              {outputs.map((item) => (
                <ProducedRow
                  key={item.key}
                  item={item}
                  requestScope={requestScope}
                />
              ))}
            </ul>
          ) : (
            <Empty
              variant="compact"
              label="Nothing produced before this handoff"
            />
          )}
        </div>
      )}
    </div>
  );
}
