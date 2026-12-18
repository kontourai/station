import type { ProjectSharedTaskSummary } from '@kontourai/station-contracts/project-shared-task';
import {
  type SharedAgentRequest,
  type SharedResultRef,
  type SharedTaskIdentity,
  type SharedWorkCapability,
  type SharedWorkState,
  TASK_ROOM_SHARED_CONTEXT_VERSION,
  TASK_ROOM_SHARED_WORK_VERSION,
} from '@kontourai/station-contracts/task-room-work';
import {
  fetchSharedAnswerDecisions,
  fetchSharedTaskRoomCapabilities,
  fetchSharedTaskRoomRequests,
  fetchSharedTaskRoomResult,
  fetchSharedTaskRoomResults,
  type SharedWorkRequestOptions,
  StationHttpError,
  submitSharedTaskRoomAgentRequest,
  withdrawSharedTaskRoomRequest,
} from '@kontourai/station-sdk/client';
import { randomCorrelationId } from '@kontourai/station-shared/random-id';
import { Select } from '@kontourai/ui/react';
import { useQuery } from '@tanstack/react-query';
import {
  type ReactNode,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { Button } from '../../components/Button';
import { MessageGlyph, SparkleGlyph } from '../../components/icons/Glyph';
import { RoomComposer } from '../../components/room/RoomComposer';
import { StatusChip } from '../../components/StatusChip';
import { SkeletonBlock } from '../../components/state';
import { useUnsavedGuard } from '../../hooks/useUnsavedGuard';
import { PublishedAnswer } from './GuestAgentAnswers';
import { GuestAnswerDecision } from './GuestAnswerDecision';
import { GuestAnswerReview, useAnswerReviewDraft } from './GuestAnswerReview';
import { GuestPendingRequests } from './GuestPendingRequests';
import type { ReviewRequest } from './GuestReviewSelection';
import {
  GuestAccountRequired,
  requireGuestAccount,
} from './guest-account-authority';
import './GuestTaskAgent.css';

type Entry = {
  accepted?: string;
  apiBase: string;
  principalId: string;
  shared: ProjectSharedTaskSummary;
  recheckRoom(): void;
};
type Available = Extract<SharedWorkCapability, { kind: 'available' }>;
export type GuestAgentRead = <T>(
  signal: AbortSignal | undefined,
  run: (options: SharedWorkRequestOptions) => Promise<T>,
  checksGrant?: boolean,
) => Promise<T>;
const localQuery = { retry: false, gcTime: 0 };
const refreshMs = 5000;

// Scope drafts and settled reads to one signed-in account and publication.
// A different browser session cannot borrow the paired Station's credentials.
export function GuestTaskAgent({
  enabled,
  children,
  ...entry
}: Entry & { enabled: boolean; children: ReactNode }) {
  const { apiBase, principalId, shared } = entry;
  // React Query can retain the previous mount until the next timer even with
  // gcTime zero. Reopening must verify access before showing any cached offer.
  const visit = useId();
  const id = JSON.stringify([
    visit,
    apiBase,
    principalId,
    shared.project,
    shared.shareId,
    shared.task.id,
    shared.task.createdAt,
  ]);
  return (
    <GuestAgentEntry
      key={id}
      id={id}
      entry={entry}
      enabled={
        enabled &&
        apiBase === window.location.origin &&
        /^https?:\/\//.test(apiBase)
      }
    >
      {children}
    </GuestAgentEntry>
  );
}

function GuestAgentEntry({
  id,
  entry,
  enabled,
  children,
}: {
  id: string;
  entry: Entry;
  enabled: boolean;
  children: ReactNode;
}) {
  const { apiBase, principalId, shared } = entry;
  const [asking, setAsking] = useState(Boolean(entry.accepted));
  const opened = useRef(false);
  const [lost, setLost] = useState(false);
  const active = useRef<AbortController | null>(null);
  const allowed = enabled && !lost;
  useLayoutEffect(() => {
    if (!allowed) {
      // The role is still unknown on first mount. Preserve a member link
      // until access has actually been granted, then close on grant loss.
      if (opened.current) setAsking(false);
      return;
    }
    if (entry.accepted) opened.current = true;
    const controller = new AbortController();
    active.current = controller;
    return () => {
      active.current = null;
      controller.abort();
    };
  }, [allowed, entry.accepted]);

  const read: GuestAgentRead = async (signal, run, checksGrant) => {
    const current = active.current;
    if (!current) throw new GuestAccountRequired();
    const bound = signal
      ? AbortSignal.any([signal, current.signal])
      : current.signal;
    const isCurrent = () =>
      !bound.aborted &&
      active.current === current &&
      apiBase === window.location.origin;
    const verify = async () => {
      if (!isCurrent()) throw new GuestAccountRequired();
      await requireGuestAccount(apiBase, principalId, bound);
      if (!isCurrent()) throw new GuestAccountRequired();
    };
    try {
      await verify();
      const result = await run({
        authentication: 'omit',
        shareId: shared.shareId,
        signal: bound,
        timeoutMs: 15000,
        isCurrent,
      });
      await verify();
      return result;
    } catch (error) {
      // Losing execute permission doesn't imply loss of discussion access.
      // Clear the agent panel first, then refresh the independent room grant.
      if (
        isCurrent() &&
        (error instanceof GuestAccountRequired ||
          (checksGrant &&
            error instanceof StationHttpError &&
            [401, 403, 404].includes(error.status)))
      ) {
        current.abort();
        setLost(true);
        entry.recheckRoom();
      }
      throw error;
    }
  };

  const capability = useQuery({
    ...localQuery,
    queryKey: ['guest-task-agent', id, lost],
    enabled: allowed,
    queryFn: ({ signal }) =>
      read(signal, (options) =>
        fetchSharedTaskRoomCapabilities(apiBase, shared.task.id, options),
      ),
  });
  const offer =
    allowed &&
    capability.isSuccess &&
    capability.data.kind === 'available' &&
    capability.data.context &&
    capability.data.agents.length
      ? capability.data
      : undefined;

  return (
    <>
      {offer && (
        <fieldset
          className="segmented guest-agent__mode"
          aria-label="Task action"
        >
          <button
            type="button"
            className="segmented__option"
            aria-pressed={!asking}
            onClick={() => setAsking(false)}
          >
            <MessageGlyph /> Reply
          </button>
          <button
            type="button"
            className="segmented__option"
            aria-pressed={asking}
            disabled={capability.isFetching && !asking}
            onClick={async () => {
              if (asking) return;
              if (opened.current) {
                const next = await capability.refetch();
                if (!next.isSuccess || next.data.kind !== 'available') return;
              }
              opened.current = true;
              setAsking(true);
            }}
          >
            <SparkleGlyph /> Ask agent
          </button>
        </fieldset>
      )}
      {lost && (
        <div className="guest-agent__row guest-agent__actions">
          <p role="status">Agent requests are unavailable.</p>
          {enabled && (
            <Button variant="ghost" onClick={() => setLost(false)}>
              Check access
            </Button>
          )}
        </div>
      )}
      <div hidden={!!offer && asking}>{children}</div>
      {offer && (
        <AgentPanel
          entry={entry}
          id={id}
          offer={offer}
          open={asking}
          read={read}
          recheck={() => void capability.refetch()}
        />
      )}
    </>
  );
}

const states: Record<SharedWorkState, string> = {
  waiting: 'Waiting to start',
  placing: 'Starting',
  placed: 'Request processed',
  refused: 'Request declined',
  withdrawn: 'Request withdrawn',
  unconfirmed: 'Awaiting confirmation',
};
type Pending = {
  intent: SharedAgentRequest;
  status?: SharedWorkState;
  uncertain?: 'send' | 'withdraw';
};
const terminal = (state?: SharedWorkState) =>
  state === 'placed' || state === 'withdrawn' || state === 'refused';

function AgentPanel({
  entry,
  id,
  offer,
  open,
  read,
  recheck,
}: {
  entry: Entry;
  id: string;
  offer: Available;
  open: boolean;
  read: GuestAgentRead;
  recheck(): void;
}) {
  const { apiBase, principalId, shared } = entry;
  const task: SharedTaskIdentity = {
    projectId: shared.project.localProjectId,
    taskId: shared.task.id,
    taskCreatedAt: shared.task.createdAt,
  };
  const [draft, setDraft] = useState('');
  const [closedThreads, setClosedThreads] = useState<readonly string[]>([]);
  const editor = useAnswerReviewDraft();
  const root = useRef<HTMLElement>(null);
  const [chosen, setSelection] = useState<string>();
  const [refine, setRefine] = useState<string>();
  const [pending, setPending] = useState<Pending>();
  const [returnedFeedback, setReturnedFeedback] = useState<{
    answer: string;
    request: ReviewRequest;
  }>();
  const [busy, setBusy] = useState(false);
  const sending = useRef(false);
  const field = useRef<HTMLTextAreaElement>(null);
  const fieldId = useId();
  const [notice, setNotice] = useState('');
  const { DiscardModal } = useUnsavedGuard(!!draft.trim());
  const models = offer.agents.flatMap((agent) =>
    agent.modelIds.map((modelId) => ({
      key: JSON.stringify([
        agent.agentId,
        modelId,
        agent.definitionFingerprint,
      ]),
      agentId: agent.agentId,
      modelId,
      expectedDefinitionFingerprint: agent.definitionFingerprint,
    })),
  );
  const [model, setModel] = useState(() => models[0]?.key);
  const selectedModel = models.find((option) => option.key === model);
  const brief = offer.context!;
  const publications = useQuery({
    ...localQuery,
    queryKey: ['guest-agent-answers', id],
    enabled: open,
    queryFn: ({ signal }) =>
      read(
        signal,
        (options) => fetchSharedTaskRoomResults(apiBase, task, options),
        true,
      ),
    refetchInterval: refreshMs,
  });
  const answers = publications.isSuccess
    ? [...publications.data].sort(
        (a, b) => a.reference.sequence - b.reference.sequence,
      )
    : [];
  const decisions = useQuery({
    ...localQuery,
    queryKey: ['guest-answer-decisions', id],
    enabled: open && answers.length > 0,
    refetchInterval: refreshMs,
    queryFn: ({ signal }) =>
      read(signal, (options) =>
        fetchSharedAnswerDecisions(apiBase, task, options),
      ),
  });
  const keyOf = (ref: SharedResultRef) =>
    JSON.stringify([
      ref.conversationId,
      ref.originSessionId,
      ref.sessionId,
      ref.turnId,
      ref.sequence,
      ref.proposalDigest,
      ref.contentDigest,
    ]);
  // The fragment only selects among decisions returned for this account.
  // Never use it to fetch a result or fall back to a different revision.
  const review = decisions.isSuccess ? decisions.data : undefined;
  const linked =
    entry.accepted &&
    review?.accepted.find(
      ({ reference }) => reference.proposalDigest === entry.accepted,
    );
  const selection = chosen ?? (linked ? keyOf(linked.reference) : undefined);
  const source = answers.find(
    ({ reference }) => keyOf(reference) === selection,
  );
  const selected = source?.reference;
  const threadClosed =
    !!selected && closedThreads.includes(selected.conversationId);
  const versions = answers.filter(
    ({ reference }) =>
      reference.conversationId === selected?.conversationId &&
      reference.originSessionId === selected?.originSessionId,
  );
  const revision = versions.findIndex((item) => item.reference === selected);
  const originalModel =
    source &&
    models.find(
      (item) =>
        item.agentId === source.agentId && item.modelId === source.modelId,
    );
  const answer = useQuery({
    ...localQuery,
    queryKey: ['guest-agent-answer', id, selection],
    enabled: open && !!selected,
    queryFn: ({ signal }) =>
      read(signal, (options) =>
        fetchSharedTaskRoomResult(apiBase, task, selected!, options),
      ),
  });
  const refining =
    refine &&
    refine === selection &&
    !threadClosed &&
    selected &&
    answer.isSuccess &&
    originalModel &&
    originalModel.key === selectedModel?.key
      ? selected
      : undefined;
  const status = useQuery({
    ...localQuery,
    queryKey: [
      'guest-agent-status',
      id,
      pending?.intent.operationId,
      pending?.uncertain,
      pending?.status,
    ],
    enabled: open && !!pending && !terminal(pending.status),
    queryFn: ({ signal }) =>
      read(
        signal,
        (options) =>
          fetchSharedTaskRoomRequests(apiBase, task, pending!.intent, options),
        true,
      ),
    refetchInterval: (query) =>
      terminal(query.state.data?.[0]?.state) ? false : refreshMs,
  });
  const state = status.isSuccess
    ? (status.data[0]?.state ?? pending?.status)
    : pending?.status;
  const recoveryAction =
    state === 'waiting'
      ? 'withdraw'
      : !state && pending?.uncertain === 'send' && status.isSuccess
        ? 'send'
        : undefined;
  const locked = busy || (!!pending && !terminal(state));

  function selectAnswer(key: string) {
    if (key === selection) return;
    editor.change({ kind: 'comment' }, () => {
      setSelection(key);
      if (!draft.trim()) setRefine(undefined);
    });
  }

  async function dispatch(
    intent: SharedAgentRequest,
    action: 'send' | 'withdraw',
  ) {
    if (sending.current) return false;
    sending.current = true;
    setBusy(true);
    setNotice('');
    try {
      const command =
        action === 'send'
          ? submitSharedTaskRoomAgentRequest
          : withdrawSharedTaskRoomRequest;
      const response = await read(undefined, (options) =>
        command(apiBase, task, intent, options),
      );
      if (response.kind === 'not-sent') {
        // A local preflight failure cannot resolve a previous lost reply.
        if (
          action === 'send' &&
          (response.reason === 'context' ||
            response.reason === 'capacity' ||
            response.reason === 'thread' ||
            response.reason === 'definition')
        ) {
          if (pending?.intent.operationId === intent.operationId) {
            const [answer] = intent.context.results;
            if (intent.review) {
              if (answer)
                setReturnedFeedback({
                  answer: keyOf(answer),
                  request: { prompt: intent.prompt, review: intent.review },
                });
            } else {
              setDraft(intent.prompt);
              if (answer) {
                const key = keyOf(answer);
                setSelection(key);
                setRefine(key);
              }
            }
          }
          setPending(undefined);
          if (response.reason === 'thread' && intent.target.kind === 'thread') {
            const { conversationId } = intent.target.thread;
            setClosedThreads((previous) => [...previous, conversationId]);
          } else if (response.reason === 'definition') {
            setModel('');
          } else {
            setNotice(
              response.reason === 'context'
                ? 'Review the latest Brief and answers before sending again.'
                : 'Request limit reached. Try a shorter question or ask the host.',
            );
          }
          recheck();
          return false;
        }
        setNotice(
          action === 'withdraw'
            ? 'Check the request. It may have started.'
            : 'Check the current brief and agent before trying again.',
        );
        recheck();
        if (pending) void status.refetch();
        return false;
      }
      if (action === 'send' && !intent.review) {
        setDraft('');
        setRefine(undefined);
      }
      if (response.kind === 'accepted') {
        setPending({ intent, status: response.record.state });
        void publications.refetch();
      } else {
        setPending({ intent, uncertain: action });
      }
    } catch {
      setPending({ intent, uncertain: action });
    } finally {
      sending.current = false;
      setBusy(false);
    }
    return true;
  }

  async function send(request?: ReviewRequest) {
    const chosen = request ? originalModel : selectedModel;
    const prompt = request?.prompt ?? draft.trim();
    const answerRef = request ? selected : refining;
    if (
      !chosen ||
      !prompt ||
      locked ||
      (request
        ? !answerRef || !answer.isSuccess || threadClosed
        : refine && !refining)
    )
      return false;
    const intent: SharedAgentRequest = {
      version: TASK_ROOM_SHARED_WORK_VERSION,
      operationId: randomCorrelationId(),
      expectedActorId: principalId,
      taskCreatedAt: task.taskCreatedAt,
      agentId: chosen.agentId,
      modelId: chosen.modelId,
      expectedDefinitionFingerprint: chosen.expectedDefinitionFingerprint,
      prompt,
      ...(request ? { review: request.review } : {}),
      context: {
        version: TASK_ROOM_SHARED_CONTEXT_VERSION,
        brief: {
          documentRevision: brief.documentRevision,
          digest: brief.digest,
        },
        results: answerRef ? [answerRef] : [],
      },
      target: answerRef
        ? {
            kind: 'thread',
            thread: {
              ...task,
              conversationId: answerRef.conversationId,
              originSessionId: answerRef.originSessionId,
            },
          }
        : { kind: 'new-thread' },
    };
    return dispatch(intent, 'send');
  }

  return (
    <>
      <section className="guest-agent" hidden={!open} aria-label="Task agent">
        <div className="guest-agent__row">
          <StatusChip>Text only · This Station</StatusChip>
          {models.length === 1 && selectedModel ? (
            <span>
              {models[0].agentId} · {models[0].modelId}
            </span>
          ) : (
            <Select
              aria-label="Agent and model"
              disabled={locked || !!refine}
              value={selectedModel?.key ?? ''}
              onChange={(event) => {
                setModel(event.target.value);
                setNotice('');
              }}
            >
              {!selectedModel && (
                <option value="">Choose an agent and model</option>
              )}
              {models.map((option) => (
                <option key={option.key} value={option.key}>
                  {option.agentId} · {option.modelId}
                </option>
              ))}
            </Select>
          )}
        </div>
        <details>
          <summary>Task brief · Shared with contributors</summary>
          <strong>{brief.title}</strong>
          {brief.description && <p>{brief.description}</p>}
          <pre>{brief.text}</pre>
        </details>
        {publications.isError && (
          <Button onClick={() => void publications.refetch()}>
            Retry answers
          </Button>
        )}
        {entry.accepted &&
          !chosen &&
          !selected &&
          publications.isSuccess &&
          (!answers.length || decisions.isSuccess) && (
            <p role="status">
              The accepted answer in this link is unavailable.
            </p>
          )}
        {!!answers.length && (
          <fieldset className="guest-agent__row" aria-label="Published answers">
            {answers.map(({ reference, requesterId }, index) => {
              const key = keyOf(reference);
              return (
                <Button
                  key={key}
                  aria-pressed={selection === key}
                  disabled={editor.busy}
                  variant={selection === key ? 'secondary' : 'ghost'}
                  onClick={() => selectAnswer(key)}
                >
                  Answer {index + 1} ·{' '}
                  {requesterId === principalId ? 'You' : 'Teammate'}
                </Button>
              );
            })}
          </fieldset>
        )}
        {decisions.isError && answers.length > 0 && (
          <Button onClick={() => void decisions.refetch()}>
            Retry decisions
          </Button>
        )}
        {review?.accepted.map((decision) => {
          const key = keyOf(decision.reference);
          const index = answers.findIndex(
            (item) => keyOf(item.reference) === key,
          );
          if (index < 0 || key === selection) return null;
          return (
            <Button
              key={key}
              variant="ghost"
              disabled={editor.busy}
              onClick={() => selectAnswer(key)}
            >
              Open accepted answer {index + 1}
            </Button>
          );
        })}
        {selected &&
          source &&
          (answer.isSuccess ? (
            <>
              <PublishedAnswer
                key={selection}
                text={answer.data}
                root={root}
                revision={versions.length > 1 ? revision : undefined}
              />
              {review && (
                <GuestAnswerDecision
                  key={`decision-${selection}`}
                  shareId={shared.shareId}
                  apiBase={apiBase}
                  principalId={principalId}
                  source={source}
                  review={review}
                  read={read}
                  latest={
                    !answers.some(
                      ({ reference }) =>
                        reference.conversationId === selected.conversationId &&
                        reference.sequence > selected.sequence,
                    )
                  }
                  refresh={async () => {
                    await Promise.all([
                      publications.refetch(),
                      decisions.refetch(),
                    ]);
                  }}
                />
              )}
              <GuestAnswerReview
                key={`review-${selection}`}
                apiBase={apiBase}
                principalId={principalId}
                task={task}
                reference={selected}
                open={open}
                read={read}
                root={root}
                text={answer.data}
                editor={editor}
                agent={
                  originalModel && {
                    ...originalModel,
                    brief,
                    locked,
                    threadClosed,
                    send,
                    recovery:
                      returnedFeedback && returnedFeedback.answer === selection
                        ? {
                            request: returnedFeedback.request,
                            clear: () => setReturnedFeedback(undefined),
                          }
                        : undefined,
                  }
                }
                locate={({ reference, agentId, requesterId }) => {
                  const key = keyOf(reference);
                  const index = answers.findIndex(
                    (item) =>
                      item.agentId === agentId &&
                      item.requesterId === requesterId &&
                      keyOf(item.reference) === key,
                  );
                  return index < 0
                    ? undefined
                    : { number: index + 1, open: () => selectAnswer(key) };
                }}
              >
                {threadClosed ? (
                  <p role="status">This answer can no longer be refined.</p>
                ) : originalModel ? (
                  <Button
                    variant="ghost"
                    tone="link"
                    disabled={locked || (!!refine && !refining)}
                    onClick={() => {
                      if (!refining) setModel(originalModel.key);
                      setRefine(refining ? undefined : selection);
                      field.current?.focus();
                    }}
                  >
                    {refining ? 'Detach answer' : 'Refine'}
                  </Button>
                ) : (
                  <p role="status">
                    The original agent or model is unavailable.
                  </p>
                )}
              </GuestAnswerReview>
            </>
          ) : answer.isError ? (
            <Button onClick={() => void answer.refetch()}>Retry answer</Button>
          ) : (
            <SkeletonBlock label="Opening answer" />
          ))}
        {refine && !refining && (
          <div className="guest-agent__row guest-agent__actions">
            <p role="status">
              {threadClosed && refine === selection
                ? 'Detach to ask a new question.'
                : 'Return to the attached answer or detach it.'}
            </p>
            <Button onClick={() => setRefine(undefined)}>Detach</Button>
          </div>
        )}
        <GuestPendingRequests
          id={id}
          open={open}
          apiBase={apiBase}
          task={task}
          principalId={principalId}
          localOperation={pending?.intent.operationId}
          read={read}
        />
        {pending && (
          <div className="guest-agent__row guest-agent__actions">
            <StatusChip role="status" running={!terminal(state)}>
              {state
                ? states[state]
                : pending.uncertain === 'withdraw'
                  ? 'Withdrawal unconfirmed'
                  : 'Request unconfirmed'}
            </StatusChip>
            {!terminal(state) && (
              <Button
                variant="ghost"
                onClick={() => void status.refetch()}
                disabled={busy || status.isFetching}
              >
                Check status
              </Button>
            )}
            {recoveryAction && (
              <Button
                disabled={busy}
                onClick={() => void dispatch(pending.intent, recoveryAction)}
              >
                {recoveryAction === 'withdraw' ? 'Withdraw' : 'Retry'}
              </Button>
            )}
          </div>
        )}
        {!locked && (
          <RoomComposer
            id={fieldId}
            textareaRef={field}
            label="Ask about this Task"
            placeholder={
              refining ? 'What should change?' : 'Ask about this Task…'
            }
            above={
              refining &&
              source && (
                <StatusChip>
                  Refining answer {answers.indexOf(source) + 1}
                </StatusChip>
              )
            }
            value={draft}
            onValueChange={setDraft}
            onSend={() => void send()}
            canSend={
              !!draft.trim() && !!selectedModel && (!refine || !!refining)
            }
            sendOnEnter={false}
            sendLabel="Send to agent"
            inputProps={{ maxLength: 12000 }}
          />
        )}
        {busy && <p role="status">Sending…</p>}
        {notice && <p role="status">{notice}</p>}
      </section>
      <editor.DiscardModal />
      <DiscardModal />
    </>
  );
}
