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
import {
  ArchiveGlyph,
  MessageGlyph,
  SparkleGlyph,
} from '../../components/icons/Glyph';
import { RoomComposer } from '../../components/room/RoomComposer';
import { StatusChip } from '../../components/StatusChip';
import { Empty, SkeletonBlock } from '../../components/state';
import { useUnsavedGuard } from '../../hooks/useUnsavedGuard';
import { AnswerHistory, PublishedAnswer } from './GuestAgentAnswers';
import { GuestAnswerDecision } from './GuestAnswerDecision';
import { GuestAnswerReview, useAnswerReviewDraft } from './GuestAnswerReview';
import { GuestPendingRequests } from './GuestPendingRequests';
import type { ReviewRequest } from './GuestReviewSelection';
import {
  GuestAccountRequired,
  requireGuestAccount,
} from './guest-account-authority';
import { resolveDiscussion } from './guest-review-link';
import './GuestTaskAgent.css';

type Entry = {
  accepted?: string;
  apiBase: string;
  principalId: string;
  shared: ProjectSharedTaskSummary;
  discussion?: string;
  checkingRole: boolean;
  recheckRoom(): void;
};
type Available = Extract<SharedWorkCapability, { kind: 'available' }>;

// Only a current capability response can open history. The SDK maps 404,
// transport errors and unsupported hosts to 'unsupported', never to 'agent'.
function panelOffer(capability: SharedWorkCapability) {
  if (capability.kind === 'unavailable')
    return capability.reason === 'agent' ? 'history' : undefined;
  return capability.context && capability.agents.length
    ? capability
    : undefined;
}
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
  const [asking, setAsking] = useState(
    !!entry.discussion || !!entry.accepted,
  );
  const opened = useRef(!!entry.discussion);
  const [lost, setLost] = useState(false);
  const active = useRef<AbortController | null>(null);
  const allowed = enabled && !lost;
  useLayoutEffect(() => {
    if (!allowed) {
      // The role is still unknown on first mount. Preserve a member link
      // until the role is known, then close on denial or grant loss.
      if (!entry.checkingRole) setAsking(false);
      return;
    }
    if (entry.accepted) opened.current = true;
    const controller = new AbortController();
    active.current = controller;
    return () => {
      active.current = null;
      controller.abort();
    };
  }, [allowed, entry.checkingRole, entry.accepted]);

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
    allowed && capability.isSuccess ? panelOffer(capability.data) : undefined;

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
                if (!next.isSuccess || !panelOffer(next.data)) return;
              }
              opened.current = true;
              setAsking(true);
            }}
          >
            {offer === 'history' ? (
              <>
                <ArchiveGlyph /> Past answers
              </>
            ) : (
              <>
                <SparkleGlyph /> Ask agent
              </>
            )}
          </button>
        </fieldset>
      )}
      {entry.discussion && !offer && !lost && !entry.checkingRole && (
        <p role="status">
          {allowed && capability.isPending
            ? 'Checking discussion…'
            : 'This discussion is unavailable.'}
        </p>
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
      <div
        hidden={!!offer && asking}
        onFocusCapture={() => {
          if (!offer && asking) setAsking(false);
        }}
      >
        {children}
      </div>
      {offer && (
        <AgentPanel
          entry={entry}
          id={id}
          offer={offer === 'history' ? undefined : offer}
          open={asking}
          read={read}
          recheck={() => void capability.refetch()}
        />
      )}
    </>
  );
}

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
  offer?: Available;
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
  const history = useRef<HTMLFieldSetElement>(null);
  const [manual, setManual] = useState<{
    key: string;
    from?: { key: string; threadId: string };
    threadId?: string;
  }>();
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
  const models = (offer?.agents ?? []).flatMap((agent) =>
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
  // A refreshed offer must never redirect a draft to a different model or
  // agent definition, even when only one choice remains.
  const [model, setModel] = useState(() => models[0]?.key);
  const selectedModel = models.find((option) => option.key === model);
  const brief = offer?.context;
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
  const answers = publications.isSuccess
    ? publications.data
        .map((item) => ({ ...item, key: keyOf(item.reference) }))
        .sort((a, b) => a.reference.sequence - b.reference.sequence)
    : [];
  const answerNumber = (reference: SharedResultRef) => {
    const key = keyOf(reference);
    const index = answers.findIndex((answer) => answer.key === key);
    return index < 0 ? undefined : index + 1;
  };
  const following = !!entry.discussion && !manual;
  const linked = useQuery({
    ...localQuery,
    queryKey: ['guest-linked-discussion', id, entry.discussion],
    enabled: following && open && publications.isSuccess,
    // Resolve once per visit. Subsequent publication and review reads own
    // access changes. A late link must never override an explicit selection.
    staleTime: Infinity,
    queryFn: ({ signal }) =>
      resolveDiscussion(entry, task, entry.discussion!, answers, read, signal),
  });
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
  const review = decisions.isSuccess ? decisions.data : undefined;
  // The fragment only selects among decisions returned for this account.
  // Never use it to fetch a result or fall back to a different revision.
  const acceptedLink =
    entry.accepted &&
    review?.accepted.find(
      ({ reference }) => reference.proposalDigest === entry.accepted,
    );
  const location: typeof manual = manual ?? linked.data ?? undefined;
  const selection =
    location?.key ??
    (acceptedLink ? keyOf(acceptedLink.reference) : undefined);
  const source = answers.find((item) => item.key === selection);
  const origin = location?.from;
  const originIndex = origin
    ? answers.findIndex((item) => item.key === origin.key)
    : -1;
  const selected = source?.reference;
  const threadClosed =
    !!selected && closedThreads.includes(selected.conversationId);
  const versions = answers.filter(
    ({ reference }) =>
      reference.conversationId === selected?.conversationId &&
      reference.originSessionId === selected?.originSessionId,
  );
  const revision = versions.findIndex((item) => item.reference === selected);
  const attached = answers.findIndex((item) => item.key === refine);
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
    enabled: !!offer && open && !!pending && !terminal(pending.status),
    queryFn: async ({ signal, client, queryKey }) => {
      const records = await read(
        signal,
        (options) =>
          fetchSharedTaskRoomRequests(apiBase, task, pending!.intent, options),
        true,
      );
      // An empty read after acceptance cannot authorize another send. Keep
      // only the known state in this visit's operation-scoped status cache.
      return (
        records[0]?.state ??
        client.getQueryData<SharedWorkState>(queryKey) ??
        null
      );
    },
    refetchInterval: (query) =>
      terminal(query.state.data ?? undefined) ? false : refreshMs,
  });
  const state = status.data ?? pending?.status;
  const recoveryAction =
    state === 'waiting'
      ? 'withdraw'
      : !state && pending?.uncertain === 'send' && status.isSuccess
        ? 'send'
        : undefined;
  const locked = busy || (!!pending && !terminal(state));

  function selectAnswer(next: NonNullable<typeof location>) {
    if (next.key === selection) return;
    editor.change({ kind: 'comment' }, () => {
      setManual(next);
      // A typed refinement stays attached to the exact published answer.
      if (!draft.trim()) setRefine(undefined);
    });
  }
  useLayoutEffect(() => {
    if (
      location?.from ||
      (location?.threadId &&
        (manual || document.activeElement === document.body))
    )
      history.current
        ?.querySelector<HTMLElement>('select, button[aria-pressed="true"]')
        ?.focus();
  }, [location, manual]);

  async function dispatch(
    intent: SharedAgentRequest,
    action: 'send' | 'withdraw',
  ) {
    if (!offer || !open || sending.current) return false;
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
                setManual({ key });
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
      !brief ||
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
        {brief ? (
          <>
            <div className="guest-agent__row">
              <StatusChip>Text only · This Station</StatusChip>
              {models.length === 1 && selectedModel ? (
                <span>
                  {selectedModel.agentId} · {selectedModel.modelId}
                </span>
              ) : (
                <Select
                  aria-label="Agent and model"
                  disabled={locked || !!refine}
                  value={selectedModel?.key ?? ''}
                  onChange={(event) => {
                    setModel(event.target.value);
                    setNotice('');
                    if (models.length === 1) field.current?.focus();
                  }}
                >
                  {!selectedModel && (
                    <option value="" disabled>
                      Choose an agent and model
                    </option>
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
          </>
        ) : (
          <div className="guest-agent__row">
            <StatusChip>Read only</StatusChip>
            {publications.isPending && !following && (
              <SkeletonBlock label="Loading answers" />
            )}
            {publications.isSuccess && !answers.length && !following && (
              <Empty variant="compact" label="Nothing published yet" />
            )}
          </div>
        )}
        {following &&
          !publications.isError &&
          (publications.isPending || linked.isPending ? (
            <SkeletonBlock label="Finding discussion" />
          ) : linked.isError || !source || answer.isError ? (
            <p role="status">This discussion is unavailable.</p>
          ) : null)}
        {publications.isError && (
          <Button onClick={() => void publications.refetch()}>
            Retry answers
          </Button>
        )}
        {entry.accepted &&
          !manual &&
          !selected &&
          publications.isSuccess &&
          (!answers.length || decisions.isSuccess) && (
            <p role="status">
              The accepted answer in this link is unavailable.
            </p>
          )}
        {!!answers.length && (
          <div className="guest-agent__row guest-agent__publication">
            <AnswerHistory
              answers={answers}
              principalId={principalId}
              history={history}
              selected={source?.key}
              revision={versions.length > 1 ? revision : undefined}
              disabled={editor.busy}
              onSelect={(key) => selectAnswer({ key })}
              back={
                origin && originIndex >= 0 && source
                  ? {
                      number: originIndex + 1,
                      open: () => selectAnswer(origin),
                    }
                  : undefined
              }
            />
            {selected && answer.isSuccess && (
              <PublishedAnswer key={selection} text={answer.data} root={root} />
            )}
          </div>
        )}
        {decisions.isError && answers.length > 0 && (
          <Button onClick={() => void decisions.refetch()}>
            Retry decisions
          </Button>
        )}
        {review?.accepted.map((decision) => {
          const key = keyOf(decision.reference);
          const number = answerNumber(decision.reference);
          if (!number || key === selection) return null;
          return (
            <Button
              key={key}
              variant="ghost"
              disabled={editor.busy}
              onClick={() => selectAnswer({ key })}
            >
              Open accepted answer {number}
            </Button>
          );
        })}
        {selected &&
          source &&
          (answer.isSuccess ? (
            <>
              {review && (
                <GuestAnswerDecision
                  key={`decision-${selection}`}
                  shareId={shared.shareId}
                  apiBase={apiBase}
                  principalId={principalId}
                  source={source}
                  review={offer ? review : { ...review, canApprove: false }}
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
                shared={shared}
                restoreThread={
                  location?.threadId
                    ? { threadId: location.threadId, history }
                    : undefined
                }
                apiBase={apiBase}
                principalId={principalId}
                task={task}
                reference={selected}
                open={open}
                read={read}
                root={root}
                text={answer.data}
                editor={editor}
                readOnly={!offer}
                agent={
                  originalModel && brief
                    ? {
                        ...originalModel,
                        brief,
                        locked,
                        threadClosed,
                        send,
                        recovery:
                          returnedFeedback &&
                          returnedFeedback.answer === selection
                            ? {
                                request: returnedFeedback.request,
                                clear: () => setReturnedFeedback(undefined),
                              }
                            : undefined,
                      }
                    : undefined
                }
                locate={({ reference, agentId, requesterId }) => {
                  const key = keyOf(reference);
                  const index = answers.findIndex(
                    (item) =>
                      item.agentId === agentId &&
                      item.requesterId === requesterId &&
                      item.key === key,
                  );
                  return index < 0
                    ? undefined
                    : {
                        number: index + 1,
                        open: (threadId) =>
                          selectAnswer({
                            key,
                            from: { key: source.key, threadId },
                          }),
                      };
                }}
              >
                {offer && threadClosed ? (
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
                ) : offer ? (
                  <p role="status">
                    The original agent or model is unavailable.
                  </p>
                ) : null}
              </GuestAnswerReview>
            </>
          ) : answer.isError ? (
            <Button onClick={() => void answer.refetch()}>Retry answer</Button>
          ) : (
            <SkeletonBlock label="Opening answer" />
          ))}
        {offer && (
          <>
            {refine && !refining && (
              <div className="guest-agent__row guest-agent__actions">
                <span role="status">
                  {threadClosed && refine === selection
                    ? 'Detach to ask a new question.'
                    : attached < 0
                      ? 'Attached answer unavailable'
                      : `Draft for answer ${attached + 1}`}
                </span>
                <Button onClick={() => setRefine(undefined)}>
                  Detach answer
                </Button>
              </div>
            )}
            <GuestPendingRequests
              id={id}
              open={open}
              apiBase={apiBase}
              task={task}
              principalId={principalId}
              answerNumber={answerNumber}
              read={read}
              local={
                pending && {
                  operationId: pending.intent.operationId,
                  agentId: pending.intent.agentId,
                  modelId: pending.intent.modelId,
                  target:
                    pending.intent.target.kind === 'thread'
                      ? (pending.intent.context.results[0] ?? 'thread')
                      : 'new-thread',
                  state,
                  uncertain: pending.uncertain,
                  check: !terminal(state) && (
                    <Button
                      variant="ghost"
                      onClick={() => void status.refetch()}
                      disabled={busy || status.isFetching}
                    >
                      Check status
                    </Button>
                  ),
                  action: recoveryAction
                    ? () => (
                        <Button
                          disabled={
                            busy ||
                            (recoveryAction === 'send' && status.isFetching)
                          }
                          onClick={() =>
                            void dispatch(pending.intent, recoveryAction)
                          }
                        >
                          {recoveryAction === 'withdraw' ? 'Withdraw' : 'Retry'}
                        </Button>
                      )
                    : undefined,
                }
              }
            />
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
          </>
        )}
      </section>
      <editor.DiscardModal />
      <DiscardModal />
    </>
  );
}
