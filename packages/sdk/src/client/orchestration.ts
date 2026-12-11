/**
 * Canonical orchestration fetchers (archive#165, archive#173), inside the
 * shared client layer (archive#167). One HTTP-call implementation per
 * operation, shared by the CLI's `approvals` verb (`packages/cli/src/commands/approvals.ts`) and the
 * repointed `acp commands`/`acp command-options` verbs
 * (`packages/cli/src/commands/surfaces.ts`).
 *
 * Routes:
 * - `POST /api/orchestration/commands` `{type:'respondToRequest',...}` —
 *   `src-server/routes/orchestration/orchestration.ts:48-52` (schema), `:297-317` (handler).
 * - `GET /api/orchestration/sessions/:threadId` — `orchestration.ts:248-254`.
 * - `GET /api/orchestration/sessions/read-model` — `orchestration.ts:121-146`
 *   region (session-list endpoints).
 * - `GET /api/orchestration/providers/:provider/commands` —
 *   `orchestration.ts:126-130`.
 * - `GET /api/orchestration/sessions/:threadId/flow-run` —
 *   `src-server/routes/orchestration/orchestration.ts:216-231` (route),
 *   `OrchestrationService.readSessionFlowRun`
 *   (`src-server/services/orchestration/orchestration-service.ts:797-809`). Added for
 *   archive#168 (`station operate`'s gate-verdicts pane); zero new server routes
 *   (the route already shipped, this is the missing SDK client fetcher).
 *
 * `respondToRequest` deliberately does not use `http.ts`'s
 * `readEnvelopeOrThrow`: the `/commands` route's envelope is
 * `{success, data, receipt}`, not the bare `{success,data}` `JsonEnvelope<T>`
 * shape `readEnvelopeOrThrow` assumes, and `receipt` must reach the caller
 * (the CLI prints it) on *both* the success path (returned alongside
 * `result`) and the failure path (server-side
 * `OrchestrationCommandDispatchError` can attach a `receipt` too — preserved
 * as a property on the thrown `Error`, archive#165) — so this function
 * parses the body itself instead of using the generic helper. All four
 * fetchers here parse-then-check (parse the JSON body before checking
 * `response.ok`) per the archive#167 convention documented in
 * `client/runs.ts`'s `unwrapRunsResponse`, so a non-2xx
 * `{success:false,error}` body's `error` text is preserved instead of being
 * replaced with a generic status message.
 */
import type { AutomationChatHold } from '@kontourai/station-contracts/automation';
import type {
  ChildWorkInstructionPage,
  ChildWorkTranscriptPage,
} from '@kontourai/station-contracts/child-work';
import type { HarnessQuestionAnswers } from '@kontourai/station-contracts/harness-questions';
import type { InputRequestContent } from '@kontourai/station-contracts/input-request';
import type {
  AdoptedSessionResult,
  OrchestrationSessionEventWindow,
  OrchestrationSessionSummary,
  SteerChildWorkResult,
  SteerInputInspectionResult,
  SteerTurnResult,
} from '@kontourai/station-contracts/orchestration';
import type { SkillExperienceIdentityV1 } from '@kontourai/station-contracts/skill-experience';
import type { ThreadUsageTree } from '@kontourai/station-contracts/thread-usage-tree';
import { envelopeError } from './api-error-message';
import { hasCapability } from './capability';
import { ChatHttpError } from './chatHttpError';
import {
  authenticatedFetch,
  type ClientRequestOptions,
  getJson,
  mutateJson,
  type StationHttpError,
} from './http';
import { fetchPublicStationCapabilities } from './publicStationCapabilities';
import { rethrowDeadline } from './request-deadline';
import { chooseSentTurnKey, rememberSentTurnKey } from './sent-turn-key';
import { isStationAnswer } from './station-envelope';

interface OrchestrationEnvelope<T> {
  success: boolean;
  data?: T;
  error?: string;
  receipt?: unknown;
}

async function unwrapOrchestrationResponse<T>(response: Response): Promise<T> {
  const fallback = `Orchestration API error: ${response.status}`;
  let result: OrchestrationEnvelope<T> | null = null;
  try {
    result = (await response.json()) as OrchestrationEnvelope<T>;
  } catch (error) {
    rethrowDeadline(error);
    // A body that is not JSON says nothing about the STATUS, and the status is
    // what a caller's retry classification reads. Throwing a bare Error here
    // made an intermediary's non-JSON 401/403 — a reverse proxy, a tunnel, an
    // access gateway — indistinguishable from a transient failure, so a
    // consumer classifying terminality by `instanceof StationHttpError`
    // retried a request that could never clear (station#3378 review, HIGH).
    // An unreadable 2xx is a protocol failure: there is no failure status.
    if (!response.ok) throw envelopeError(response, undefined, fallback);
    // The cause keeps why the body was unreadable (a byte ceiling, say).
    // Assigned rather than passed: this package's lib predates ES2022's
    // `ErrorOptions`.
    throw Object.assign(new Error(fallback), { cause: error });
  }
  if (!response.ok || !result.success) {
    // #2708: status, `code` (a station-control authority refusal, #2377),
    // `details` and `Retry-After` survive. A 2xx `success:false` is a refusal
    // too and keeps its observed status (200); every classifier here branches
    // on the status as well as the class, so a 200 is never read as terminal.
    throw envelopeError(response, result, fallback);
  }
  return result.data as T;
}

export type ApprovalDecision =
  | 'accept'
  | 'acceptForSession'
  | 'decline'
  | 'cancel';

export interface RespondToRequestInput {
  expectedSkillExperience?: {
    identity: SkillExperienceIdentityV1;
    eventId: string;
  };
  threadId: string;
  requestId: string;
  expectedRequestEventId?: string;
  decision: ApprovalDecision;
  /**
   * With `acceptForSession`: `server` grants the whole Station browser
   * server; `rule` only the Bash command prefixes the engine suggested;
   * `all` every later request in the session a grant may answer.
   * Honoured only where the request offered that scope (an engine without
   * the session-wide grant takes the per-tool grant for `all`).
   */
  sessionGrantScope?: 'server' | 'rule' | 'all';
  /**
   * #3390: accepted content for a form input request, keyed by field name;
   * validated server-side against the exact opened event.
   */
  content?: InputRequestContent;
  /**
   * @deprecated since 0.9.0; retained for compatibility. A pre-#3390 harness
   * answer; send `content` instead.
   */
  answers?: HarnessQuestionAnswers;
  /**
   * docs/design/event-content-spill.md: required to allow a request whose
   * content was stored out of line; see `computeViewedContentDigest`.
   */
  viewedContentDigest?: string;
}

export interface RespondToRequestResult {
  result: unknown;
  receipt: unknown;
}

/**
 * `POST /api/orchestration/commands` with `{type:'respondToRequest',...}` —
 * resolves an open `request.opened` (approval/permission/confirmation/input)
 * with one of the four decisions the server's zod schema accepts. See the
 * module docblock for why this does not use `readEnvelopeOrThrow`.
 */
export async function respondToRequest(
  apiBase: string,
  input: RespondToRequestInput,
  opts?: ClientRequestOptions,
): Promise<RespondToRequestResult> {
  const response = await mutateJson(
    `${apiBase}/api/orchestration/commands`,
    'POST',
    opts,
    { type: 'respondToRequest', ...input },
  );
  const fallback = `Orchestration API error: ${response.status}`;
  let payload: OrchestrationEnvelope<unknown> | null = null;
  try {
    payload = (await response.json()) as OrchestrationEnvelope<unknown>;
  } catch (error) {
    rethrowDeadline(error);
    // Same shape as `unwrapOrchestrationResponse` above (station#3437,
    // mirrors #3378): a body that is not JSON says nothing about the
    // STATUS, and the status is what a caller's terminal/transient
    // classification reads. Message text unchanged.
    if (!response.ok) throw envelopeError(response, undefined, fallback);
    throw new Error(fallback);
  }
  if (!response.ok || !payload.success) {
    // The dispatch failure path can still carry a `receipt` (server-side
    // `OrchestrationCommandDispatchError`, `src-server/routes/
    // orchestration.ts:297-314`) — preserved as a property on the thrown
    // error rather than dropped, so a caller that cares (e.g. an
    // audit/governance-facing surface) can still reach it (archive#165). The
    // error is the envelope helper's (#2708): status, `code` and `details`
    // survive, a 2xx `success:false` included (archive#3437: a parsed JSON
    // error body stays classifiable by `instanceof StationHttpError`).
    const error: StationHttpError & { receipt?: unknown } = envelopeError(
      response,
      payload,
      fallback,
    );
    if (payload.receipt !== undefined) {
      error.receipt = payload.receipt;
    }
    throw error;
  }
  return { result: payload.data ?? null, receipt: payload.receipt };
}

/**
 * `GET /api/orchestration/sessions/:threadId` — one orchestration session's
 * detail (`session` summary + full `events` list). Throws the server's own
 * `'Session not found'` text on 404.
 */
export async function getOrchestrationSession<
  T = { session: unknown; events: unknown[] },
>(apiBase: string, threadId: string, opts?: ClientRequestOptions): Promise<T> {
  const response = await getJson(
    `${apiBase}/api/orchestration/sessions/${encodeURIComponent(threadId)}`,
    opts,
  );
  return unwrapOrchestrationResponse<T>(response);
}

export async function readSessionWorkspaceCollisions(
  apiBase: string,
  threadId: string,
  request: ClientRequestOptions,
) {
  const response = await getJson(
    `${apiBase}/api/orchestration/sessions/${encodeURIComponent(threadId)}?view=workspace-collisions-v1`,
    request,
  );
  return unwrapOrchestrationResponse<
    Required<Pick<OrchestrationSessionSummary, 'workspaceFileCollisions'>>
  >(response);
}

/**
 * `GET /api/orchestration/sessions/:threadId/automation-hold` (#5869):
 * whether an automation rule started this chat's Task (`ruleStarted`), and
 * whether the chat's content stays in it (`held`). A held chat is not
 * forked, opened as a side chat, resent from an edit, turned into a new chat
 * or Task, added to another Task, saved to a Project, or shared by link: the
 * rule's approval and budget apply to that one conversation. A host from
 * before this read answers 404; read that as "neither".
 */
export async function readSessionAutomationHold(
  apiBase: string,
  threadId: string,
  request: ClientRequestOptions,
): Promise<AutomationChatHold> {
  const response = await getJson(
    `${apiBase}/api/orchestration/sessions/${encodeURIComponent(threadId)}/automation-hold`,
    request,
  );
  if (response.status === 404) return { ruleStarted: false, held: false };
  return unwrapOrchestrationResponse<AutomationChatHold>(response);
}

/**
 * The Station answered a bounded session-detail read with something other
 * than a `window-v1` page: an older host that ignores `view=window-v1`. Its
 * own class so callers tell it apart without reading the message.
 */
export class SessionDetailWindowUnsupportedError extends Error {
  constructor() {
    super('Station does not support bounded session detail');
    this.name = 'SessionDetailWindowUnsupportedError';
  }
}

/** Bounded session detail using the existing newest-turn cursor protocol. */
export async function getOrchestrationSessionDetailWindow(
  apiBase: string,
  threadId: string,
  input: { cursor?: string; turnLimit?: number } = {},
  opts?: ClientRequestOptions,
): Promise<OrchestrationSessionEventWindow> {
  const query = new URLSearchParams({ view: 'window-v1' });
  if (input.cursor !== undefined) query.set('cursor', input.cursor);
  if (input.turnLimit !== undefined)
    query.set('turnLimit', String(input.turnLimit));
  const response = await getJson(
    `${apiBase}/api/orchestration/sessions/${encodeURIComponent(threadId)}?${query}`,
    opts,
  );
  const window =
    await unwrapOrchestrationResponse<OrchestrationSessionEventWindow>(
      response,
    );
  if (
    window.protocolVersion !== 1 ||
    !Array.isArray(window.events) ||
    typeof window.hasMore !== 'boolean' ||
    !Number.isSafeInteger(window.watermark)
  )
    throw new SessionDetailWindowUnsupportedError();
  return window;
}

/** Read a bounded, stable-sequence page from one orchestration session. */
export async function getOrchestrationSessionEventPage<T>(
  apiBase: string,
  threadId: string,
  input: { afterSequence: number; limit: number },
  opts?: ClientRequestOptions,
): Promise<T> {
  const query = new URLSearchParams({
    afterSequence: String(input.afterSequence),
    limit: String(input.limit),
  });
  const response = await getJson(
    `${apiBase}/api/orchestration/sessions/${encodeURIComponent(threadId)}/event-page?${query}`,
    opts,
  );
  return unwrapOrchestrationResponse<T>(response);
}

/** Versioned, bounded newest-turn snapshot with keyset pagination. */
export async function getOrchestrationSessionEventWindow<T>(
  apiBase: string,
  threadId: string,
  input?: { cursor?: string; turnLimit?: number; direction?: 'newest' },
  opts?: ClientRequestOptions,
): Promise<T> {
  const query = new URLSearchParams();
  if (input?.cursor) query.set('cursor', input.cursor);
  if (input?.direction) query.set('direction', input.direction);
  if (input?.turnLimit !== undefined) {
    query.set('turnLimit', String(input.turnLimit));
  }
  const response = await getJson(
    `${apiBase}/api/orchestration/sessions/${encodeURIComponent(threadId)}/event-window${query.size ? `?${query}` : ''}`,
    opts,
  );
  return unwrapOrchestrationResponse<T>(response);
}

/** Bounded durable-conversation transcript; child events remain session-keyed. */
export async function getOrchestrationConversationEventWindow<T>(
  apiBase: string,
  conversationId: string,
  input?: { cursor?: string; turnLimit?: number; direction?: 'newest' },
  opts?: ClientRequestOptions,
): Promise<T> {
  const query = new URLSearchParams();
  if (input?.cursor) query.set('cursor', input.cursor);
  if (input?.direction) query.set('direction', input.direction);
  if (input?.turnLimit !== undefined)
    query.set('turnLimit', String(input.turnLimit));
  const response = await getJson(
    `${apiBase}/api/orchestration/conversations/${encodeURIComponent(conversationId)}/event-window${query.size ? `?${query}` : ''}`,
    opts,
  );
  return unwrapOrchestrationResponse<T>(response);
}

/**
 * A conversation's usage tree: its own turns, each child (engine subagent or
 * delegated task) with how its usage relates to the parent, and a roll-up
 * total marked partial where it leaves something out. A conversation the
 * caller cannot read is a 404; a tree past its bound is a 422. Both throw
 * `StationHttpError` with that status.
 */
export async function getConversationUsageTree(
  apiBase: string,
  conversationId: string,
  opts?: ClientRequestOptions,
): Promise<ThreadUsageTree> {
  const response = await getJson(
    `${apiBase}/api/orchestration/conversations/${encodeURIComponent(conversationId)}/usage-tree`,
    opts,
  );
  return unwrapOrchestrationResponse<ThreadUsageTree>(response);
}

/**
 * `GET /api/orchestration/sessions/read-model` — the session read-model list.
 * `query.limit` asks for only the newest N sessions (1–1,000), still oldest
 * first; a Station that predates it ignores it and answers every session.
 */
export async function listOrchestrationSessions<T = unknown[]>(
  apiBase: string,
  opts?: ClientRequestOptions,
  query?: { limit?: number },
): Promise<T> {
  const limit = query?.limit;
  if (
    limit !== undefined &&
    (!Number.isSafeInteger(limit) || limit < 1 || limit > 1_000)
  )
    throw new RangeError('Session limit must be an integer from 1 to 1,000');
  const search = limit !== undefined ? `?limit=${limit}` : '';
  const response = await getJson(
    `${apiBase}/api/orchestration/sessions/read-model${search}`,
    opts,
  );
  return unwrapOrchestrationResponse<T>(response);
}

/**
 * `GET /api/orchestration/providers/:provider/commands` — the given
 * provider's slash-command list (dispatches server-side to that provider
 * adapter's `getCommands()`). Consumed by both `approvals` (indirectly, via
 * the CLI's `acp commands` repoint) and directly by
 * `surfaces.ts`'s `runAcpCommand`.
 */
export async function getProviderCommands<T = unknown[]>(
  apiBase: string,
  provider: string,
  opts?: ClientRequestOptions,
): Promise<T> {
  const response = await getJson(
    `${apiBase}/api/orchestration/providers/${encodeURIComponent(provider)}/commands`,
    opts,
  );
  return unwrapOrchestrationResponse<T>(response);
}

/**
 * The slim shape `OrchestrationService.readSessionFlowRun` returns
 * (`src-server/services/orchestration/orchestration-service.ts:797-809`):
 * `SessionFlowBinding & {run: FlowRunStatus}`. Declared locally rather than
 * imported from server-side types (SDK package boundary) — matches
 * `FlowRunStatus`'s shape at `src-server/services/flow/flow-run-service.ts:94-100`.
 */
export interface SessionFlowRunView {
  runId: string;
  definitionId: string;
  cwd: string;
  run: {
    runId: string;
    dir: string;
    definition: unknown;
    state: unknown;
    manifest: unknown;
    openGates: Array<{ id: string; step: string }>;
  };
  /**
   * Freshness of the run's gate evaluation (station#189 S1), flattened onto
   * the view by `readSessionFlowRun`. `run.state.updated_at` is NOT freshness:
   * it moves on every write to the run, so a run that has never had a gate
   * evaluated still looks recent. Optional here because a caller may be
   * talking to an older server that does not send these fields.
   */
  lastEvaluatedAt?: string | null;
  blockedReason?: 'ungated-step';
  gateOutcomeCount?: number;
  evidenceCount?: number;
}

/**
 * `GET /api/orchestration/sessions/:threadId/flow-run` — the Flow run bound
 * to a session, or `null` when the session is not Flow-bound. Route:
 * `src-server/routes/orchestration/orchestration.ts:216-231`. Consumed by `station
 * operate`'s (archive#168) gate-verdicts pane (`packages/cli/src/commands/
 * operate/shell.ts`), pulled once on focus-change and on manual
 * refresh (`r` key) — never polled continuously.
 *
 * Per the archive#167 parse-then-check convention (see this file's
 * module docblock), this checks `response.status === 404` *before* the
 * generic envelope unwrap and returns `null` — mirrors
 * `session-client.ts`'s `readRuntimeSessionOrNull` 404-as-null precedent
 * (`session-client.ts:497-515`): a 404 here means "no Flow run bound to
 * this session," not an error. Any other non-2xx still throws via
 * `unwrapOrchestrationResponse`.
 */
export async function getSessionFlowRun<T = SessionFlowRunView>(
  apiBase: string,
  threadId: string,
  opts?: ClientRequestOptions,
): Promise<T | null> {
  const response = await getJson(
    `${apiBase}/api/orchestration/sessions/${encodeURIComponent(threadId)}/flow-run`,
    opts,
  );
  if (response.status === 404) {
    return null;
  }
  return unwrapOrchestrationResponse<T>(response);
}

/**
 * #3163: one page of an engine subagent's own read-only transcript, by
 * message offset. The server resolves the transcript from the reporting
 * session's persisted child-work facts; no path is sent. A 404 (no such
 * transcript for a session you can read) and a 503 (the engine no longer has
 * it) both throw `StationHttpError` with that status.
 */
export async function getChildWorkTranscript(
  apiBase: string,
  threadId: string,
  childId: string,
  /** `tail` reads the latest `limit` messages and names no offset. */
  page: { offset?: number; limit?: number; tail?: boolean } = {},
  opts?: ClientRequestOptions,
): Promise<ChildWorkTranscriptPage> {
  const query = new URLSearchParams();
  if (page.offset !== undefined) query.set('offset', String(page.offset));
  if (page.limit !== undefined) query.set('limit', String(page.limit));
  if (page.tail) query.set('tail', '1');
  const suffix = query.size > 0 ? `?${query}` : '';
  const response = await getJson(
    `${apiBase}/api/orchestration/sessions/${encodeURIComponent(threadId)}/child-work/${encodeURIComponent(childId)}/transcript${suffix}`,
    opts,
  );
  return unwrapOrchestrationResponse<ChildWorkTranscriptPage>(response);
}

/** Station-owned instructions are paged separately from the provider transcript. */
export async function getChildWorkInstructions(
  apiBase: string,
  threadId: string,
  childId: string,
  page: { offset?: number; limit?: number } = {},
  opts?: ClientRequestOptions,
): Promise<ChildWorkInstructionPage> {
  await requireChildWorkSteering(apiBase);
  const query = new URLSearchParams();
  if (page.offset !== undefined) query.set('offset', String(page.offset));
  if (page.limit !== undefined) query.set('limit', String(page.limit));
  const suffix = query.size ? `?${query}` : '';
  const response = await getJson(
    `${apiBase}/api/orchestration/sessions/${encodeURIComponent(threadId)}/child-work/${encodeURIComponent(childId)}/instructions${suffix}`,
    opts,
  );
  return unwrapOrchestrationResponse<ChildWorkInstructionPage>(response);
}

export interface SteerChildWorkInput {
  threadId: string;
  childId: string;
  turnId: string;
  input: import('@kontourai/station-contracts/child-work').ChildSteerMessage;
  clientInputId: string;
}

async function requireChildWorkSteering(apiBase: string): Promise<void> {
  const handshake = await fetchPublicStationCapabilities(apiBase);
  if (!handshake)
    throw new Error('Station capabilities are unavailable. Try again.');
  if (!hasCapability(handshake, 'childWorkSteering'))
    throw new Error(
      'This Station does not support subagent instructions. Update Station to use them.',
    );
}

/** The distinct command cannot be interpreted by an older host as a parent steer. */
export async function steerChildWork(
  apiBase: string,
  input: SteerChildWorkInput,
  opts?: ClientRequestOptions,
): Promise<SteerChildWorkResult> {
  await requireChildWorkSteering(apiBase);
  const response = await mutateJson(
    `${apiBase}/api/orchestration/commands`,
    'POST',
    opts,
    {
      type: 'steerChildWork',
      threadId: input.threadId,
      childId: input.childId,
      turnId: input.turnId,
      input: input.input,
      clientInputId: input.clientInputId,
    },
  );
  return unwrapOrchestrationResponse<SteerChildWorkResult>(response);
}

/**
 * The Builder run joined to a session (station#189 S4) — mirrors
 * `SessionBuilderRunView` in `@kontourai/station-contracts/workflow`,
 * re-declared here for the same SDK-package-boundary reason
 * `SessionFlowRunView` is.
 *
 * `identityStatus` and `matchKind` are BOTH required reading: the first says
 * whether the joined run carries a runtime-session identity at all, the second
 * says what entitled Station to attach that run to this session. A surface
 * that renders one without the other is claiming more than was established.
 */
export interface SessionBuilderRunView {
  identityStatus: 'present' | 'unavailable' | 'unsupported';
  matchKind: 'started-by-station' | 'correlation-matched' | 'none';
  reason?: string;
  taskSlug?: string;
  /**
   * The binding named a task whose sidecar could not be read (a broken
   * binding). Absent means "not that" — the only thing a server predating
   * this field could have meant.
   */
  taskSidecarUnreadable?: true;
  runRef?: string;
  /** `state.json.updated_at` — when the sidecar FILE was last written. */
  sidecarUpdatedAt?: string;
  flowRun?: {
    run_id: string;
    definition_id: string;
    definition_version: string;
    status: string;
    current_step: string;
    run_ref: string;
    open_gate_ids: string[];
    route_back_attempt?: number;
    route_back_max_attempts?: number;
  };
}

/**
 * `GET /api/orchestration/sessions/:threadId/builder-run` — the Builder run
 * joined to a session, or `null` when nothing could be joined and there was
 * nothing to disclose about why. Same 404-as-null convention (and the same
 * parse-then-check ordering) as `getSessionFlowRun` above.
 *
 * A separate call from `getSessionFlowRun` deliberately: the auto-attached
 * `station-delivery` run and the Builder run are different runs with
 * independent lifecycles, and merging them into one progress figure is the
 * exact misreading station#189 exists to remove.
 */
export async function getSessionBuilderRun<T = SessionBuilderRunView>(
  apiBase: string,
  threadId: string,
  opts?: ClientRequestOptions,
): Promise<T | null> {
  const response = await getJson(
    `${apiBase}/api/orchestration/sessions/${encodeURIComponent(threadId)}/builder-run`,
    opts,
  );
  if (response.status === 404) {
    return null;
  }
  return unwrapOrchestrationResponse<T>(response);
}

/** Continue a read-only attached session as a new Station-owned child. */
export async function adoptSession(
  apiBase: string,
  sourceThreadId: string,
  opts?: ClientRequestOptions,
): Promise<AdoptedSessionResult> {
  const response = await mutateJson(
    `${apiBase}/api/orchestration/commands`,
    'POST',
    opts,
    { type: 'adoptSession', sourceThreadId },
  );
  return unwrapOrchestrationResponse<AdoptedSessionResult>(response);
}

/** Interrupt the active turn while keeping the session available to resume. */
export async function interruptTurn(
  apiBase: string,
  input: { threadId: string; turnId?: string },
  opts?: ClientRequestOptions,
): Promise<unknown> {
  const response = await mutateJson(
    `${apiBase}/api/orchestration/commands`,
    'POST',
    opts,
    {
      type: 'interruptTurn',
      threadId: input.threadId,
      ...(input.turnId ? { turnId: input.turnId } : {}),
    },
  );
  return unwrapOrchestrationResponse<unknown>(response);
}

export interface SteerInput {
  threadId: string;
  text: string;
  turnId?: string;
  clientInputId?: string;
}

async function dispatchSteerCommand<T>(
  apiBase: string,
  command: {
    type: 'steerTurn' | 'steerTurnOnce' | 'inspectSteerInput';
    threadId: string;
    input: string;
    turnId?: string;
    clientInputId?: string;
  },
  opts?: ClientRequestOptions,
): Promise<T> {
  const response = await authenticatedFetch(
    `${apiBase}/api/orchestration/commands`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(command),
      ...opts,
    },
  );
  const result = (await response.json()) as {
    success: boolean;
    data?: T;
    error?: string;
    code?: string;
    details?: unknown;
  };
  if (!response.ok || !result.success) {
    const failure = envelopeError(response, result, `HTTP ${response.status}`);
    throw new ChatHttpError(failure, isStationAnswer(response, result));
  }
  return result.data as T;
}

/** Every call carries a receipt-protected key; older hosts refuse before invocation. */
export async function steerTurn(
  apiBase: string,
  input: SteerInput,
  opts?: ClientRequestOptions,
): Promise<SteerTurnResult & { clientInputId: string }> {
  const clientInputId = chooseSentTurnKey(input.clientInputId, {
    field: 'clientInputId',
    maxLength: 128,
  });
  try {
    const result = await dispatchSteerCommand<SteerTurnResult>(
      apiBase,
      {
        type: 'steerTurnOnce',
        threadId: input.threadId,
        input: input.text,
        clientInputId,
        ...(input.turnId ? { turnId: input.turnId } : {}),
      },
      opts,
    );
    return { ...result, clientInputId };
  } catch (error) {
    rememberSentTurnKey(error, clientInputId);
    throw error;
  }
}

/** Looks up a receipt without claiming an input or invoking an engine. */
export function inspectSteerInput(
  apiBase: string,
  input: SteerInput & { clientInputId: string },
  opts?: ClientRequestOptions,
): Promise<SteerInputInspectionResult> {
  return dispatchSteerCommand(
    apiBase,
    {
      type: 'inspectSteerInput',
      threadId: input.threadId,
      input: input.text,
      clientInputId: input.clientInputId,
      ...(input.turnId ? { turnId: input.turnId } : {}),
    },
    opts,
  );
}
