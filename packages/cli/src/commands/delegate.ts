import type { StagedAttachmentReference } from '@kontourai/station-contracts/attachment-staging';
/**
 * `station delegate` — hand Station a Task (create) and headlessly supervise
 * it (status, events, continue, respond, interrupt), or discover ready
 * targets (targets), entirely from the CLI (#977).
 *
 * Built on the canonical `client/delegations.ts` fetchers (#977 Wave 2), the
 * six new thin HTTP routes those fetchers call (#977 Wave 1), and the
 * already-wired `POST /delegations` / `POST /delegations/options` routes.
 *
 * Verbs:
 *   station delegate --agent=<slug> [--model=<id>]
 *     [--project=<slug> | --project-path=<path>] [--on=<environment>]
 *     [--parent-task=<task-id>] [--json] <prompt|--file|stdin>
 *   station delegate attempt <attempt-id> [--station=<receiver>] [--json]
 *   station delegate status <task-id> [--on=<environment>] [--json]
 *   station delegate events <task-id> [--after=<cursor>] [--on=<environment>] [--json]
 *   station delegate --session=<conversation-id> <message> [--on=<environment>] [--model=<id>] [--json]
 *   station delegate continue <legacy-id> <message> [--on=<environment>] [--model=<id>] [--json] (deprecated alias)
 *   station delegate respond <task-id> <request-id> <decision> [--on=<environment>] [--json]
 *   station delegate interrupt <task-id> [--on=<environment>] [--json]
 *   station delegate wait <task-id> [--on=<environment>] [--timeout=<seconds>]
 *     [--interval=<seconds>] [--json]
 *   station delegate targets [--on=<environment>] [--project=<slug> | --project-path=<path>] [--json]
 *   station delegate list [--on=<environment>] [--limit=<1-100>] [--json]
 *
 * `--on=<environment>` is accepted on task supervision sub-verbs and
 * create/targets; `attempt` instead requires the executing receiver directly.
 * The task service
 * functions accept it to address a task living on a non-current SSH
 * environment — omitting it would silently restrict status/events/continue/
 * respond/interrupt to the current environment only, a real functional gap.
 * Deliberate, disclosed scope decision (plan Wave 3, Task: `station delegate`
 * command module).
 *
 * `--after=<cursor>` is the opaque `nextCursor` string a previous `events`
 * page returned (`station-task-events:v1:<n>`), never a raw sequence number —
 * see `client/delegations.ts`'s module docblock.
 *
 * Dispatch: the sub-verb names (`attempt`, `status`, `events`, `continue`,
 * `respond`, `interrupt`, `targets`, `wait`, `list`) are only treated as an action
 * word when `--agent` is not present. `create` is the only verb
 * that takes a target flag, so a bare `station delegate --agent=<slug>
 * status ...` prompt (whose text happens to start with a reserved word) is
 * unambiguously a create call, not a mis-dispatch to `delegate status`. A
 * `--agent`-less create call whose prompt's first word is
 * exactly one of the reserved words is a known, narrow, and disclosed
 * ambiguity (the CLI reads it as the sub-verb) — not solved here.
 *
 * `wait` (#2264) is OBSERVATION ONLY. It polls the same secret-minimized
 * status snapshot `status` reads (`observeDelegatedTask`) until the task
 * reaches an honest outcome or the caller's wait budget expires, and it can
 * never dispatch another turn: there is no code path from `wait` to
 * `delegateTask`, `continueDelegatedTask`, `respondToDelegatedTaskRequest`,
 * or `interruptDelegatedTask`. The caller's wait budget (`--timeout`/
 * `--interval`) is the CLI's own waiting budget and is entirely separate
 * from the delegated engine's execution budget (`DelegatedTaskSnapshot`'s
 * server-forwarded `supervision`): expiring one says nothing about the
 * other. A wait deadline, Ctrl-C, or a polling failure leaves the delegated
 * task untouched and running — see `waitOnDelegatedTask` below.
 */

import { agentId } from '@kontourai/station-contracts/agent-identity';
import { EXECUTION_PREPARATION_PROTOCOL } from '@kontourai/station-contracts/execution-preparation';
import type { WorkspaceTarget } from '@kontourai/station-contracts/execution-target';
import {
  type ApprovalDecision,
  type ContinueForegroundMessageInput,
  continueDelegatedTask,
  continueExecutionMessage,
  type DelegatedCapabilityDelivery,
  type DelegatedTaskDecision,
  type DelegatedTaskEventPage,
  type DelegatedTaskFollowUpHandle,
  type DelegatedTaskHandle,
  type DelegatedTaskInterruptResult,
  type DelegatedTaskInventory,
  type DelegatedTaskReason,
  type DelegatedTaskRequestResponseHandle,
  type DelegatedTaskSnapshot,
  type DelegationAttemptView,
  type DelegationOptions,
  type DelegationProjectSlugJoin,
  delegateTask,
  discoverDelegationOptions,
  type ForegroundMessageReceipt,
  interruptDelegatedTask,
  listDelegatedTasks,
  lookupDelegationAttempt,
  observeDelegatedTask,
  observeDelegatedTaskEvents,
  respondToDelegatedTaskRequest,
  sentTurnKey,
} from '@kontourai/station-sdk/client';
import { listPendingForThread } from './approvals.js';
import {
  getResolvedApiBase,
  loadTextInput,
  optionalValueFlag,
  type ParsedCoreArgs,
  type ResolvedApiBase,
  requirePositional,
} from './core-api.js';
import {
  cancelDelegateAttachmentStages,
  loadDelegateAttachments,
  stageDelegateAttachments,
} from './delegate-attachments.js';
import {
  type DelegateWaitResult,
  formatDurationMs,
  formatWaitOutcomeLine,
  parseWaitSeconds,
  WAIT_DEFAULT_INTERVAL_SECONDS,
  WAIT_DEFAULT_TIMEOUT_SECONDS,
  WAIT_MAX_INTERVAL_SECONDS,
  WAIT_MAX_TIMEOUT_SECONDS,
  waitOnDelegatedTask,
} from './delegate-wait.js';
import { explainFullAccessRefusal, explainRequestFailure } from './errors.js';
import {
  executionEnvironment,
  rejectRetiredExecutionSelectors,
} from './execution-target.js';
import {
  collectModelOptions,
  EXIT_ON_REQUEST_FAIL,
  type OnRequestMode,
  resolveOnRequestMode,
} from './model-options.js';
import {
  type PublishedApprovalChoices,
  terminalApprovalDecisions,
} from './operate/keys.js';
import {
  approvalDecisionPlaceholder,
  buildApprovalsRespondCommand,
  shellQuote,
} from './session-client.js';

const VALID_DECISIONS = terminalApprovalDecisions().map(
  ({ decision }) => decision,
);

/**
 * station#979 review r1 LOW fix: mirrors `session-client.ts`'s
 * `buildApprovalsRespondCommand` — dedupes the three identical
 * `station delegate respond ...` templates that used to be hand-built
 * independently in `formatStatusSummary` and `checkOnRequestFail`, and quotes
 * the ids through the same platform-aware `shellQuote` the chat/runtime
 * notice uses.
 */
function buildDelegateRespondCommand(
  taskId: string,
  requestId: string,
  source?: PublishedApprovalChoices,
  environmentId?: string,
): string {
  const choices = approvalDecisionPlaceholder({
    allowedDecisions: source?.allowedDecisions?.filter(
      (choice) => choice.decision === 'cancel' || !choice.requiresApprovalMode,
    ),
  });
  return choices
    ? `station delegate respond ${shellQuote(taskId)} ${shellQuote(requestId)} ${choices}${environmentId ? ` --on=${shellQuote(environmentId)}` : ''}`
    : 'Open the request in Station.';
}

/**
 * The supervision and discovery sub-verbs. A `--session` follow-up that
 * starts with one is refused as ambiguous; see {@link RESERVED_ACTIONS}.
 */
const SUPERVISION_ACTIONS = new Set([
  'attempt',
  'status',
  'events',
  'continue',
  'respond',
  'interrupt',
  'targets',
  'wait',
]);

/**
 * Every word read as a sub-verb without `--agent`. `list` is not refused
 * after `--session`: it was never ambiguous there, and "list the files" is an
 * ordinary follow-up.
 */
const RESERVED_ACTIONS = new Set([...SUPERVISION_ACTIONS, 'list']);

function delegateContinuationCommand(conversationId: string): string {
  return `station delegate --session=${shellQuote(conversationId)} "<message>"`;
}

/**
 * The one shared `--json` helper every delegate verb calls (AC10): emits
 * `{ ok: true, kind: 'delegate.<verb>', data }` under `--json` — a shape the
 * future #621 envelope (`{version, ok, kind, data}`) can wrap without a
 * breaking change — and a short human summary otherwise.
 */
function printDelegateResult(
  kind: string,
  data: unknown,
  jsonMode: boolean,
): void {
  if (jsonMode) {
    console.log(JSON.stringify({ ok: true, kind: `delegate.${kind}`, data }));
    return;
  }
  console.log(formatDelegateSummary(kind, data));
}

function formatDelegateSummary(kind: string, data: unknown): string {
  switch (kind) {
    case 'create':
      return formatCreateSummary(data as DelegatedTaskHandle);
    case 'status':
      return formatStatusSummary(data as DelegatedTaskSnapshot);
    case 'events':
      return formatEventsSummary(data as DelegatedTaskEventPage);
    case 'continue': {
      const handle = data as {
        conversationId: string;
        currentSessionId: string;
        status: string;
      };
      return `Conversation ${handle.conversationId} continued in Session ${handle.currentSessionId} (status: ${handle.status})`;
    }
    case 'respond': {
      const handle = data as DelegatedTaskRequestResponseHandle;
      return `Resolved request ${handle.requestId} on task ${handle.taskId}: ${handle.decision}`;
    }
    case 'interrupt':
      return formatInterruptSummary(data as DelegatedTaskInterruptResult);
    case 'targets':
      return formatTargetsSummary(data as DelegationOptions);
    case 'list':
      return formatListSummary(data as DelegatedTaskInventory);
    default:
      return JSON.stringify(data, null, 2);
  }
}

/**
 * Internal target kinds are not user-facing vocabulary: the glossary terms are
 * "Station agent" and "External agent" ("Agent app"/"runtime" are retired).
 * Every human-readable summary must render through this mapper; `--json`
 * deliberately keeps the raw contract values.
 */
function displayTargetKind(kind: string): string {
  switch (kind) {
    case 'agent':
      return 'Agent';
    case 'station-agent':
      return 'Station agent';
    case 'agent-app':
      return 'External agent';
    default:
      return kind;
  }
}

/**
 * station#1463 fix round: the disclosure has to reach the DEFAULT output.
 *
 * `slugJoin` travelled in the handle and was rendered by `--json` only, so
 * `station delegate` printed a bare `Project: station` for an unverified
 * cross-machine join — the settled-binding reading the whole change exists to
 * prevent, on the surface a human actually reads. Same class as station#977
 * (internal enums in default CLI output, invisible because every test passed
 * `--json`); the non-`--json` assertions in `delegate.test.ts` exist so it
 * cannot regress the same way twice.
 *
 * An unrecognised value renders no note rather than a raw enum: a newer
 * Station's join state is not a claim this CLI can describe.
 */
function projectJoinNote(
  slugJoin: DelegationProjectSlugJoin | undefined,
): string {
  switch (slugJoin) {
    case 'unverified-cross-machine':
      return ' (unverified name match)';
    case 'directory-corroborated':
      return ' (unverified name match, directory corroborated)';
    default:
      return '';
  }
}

/**
 * Delivery-honesty disclosure for the delegate surface: when the resolved
 * Agent authored a setting the engine's channels could not carry, the default
 * human output names the dropped setting — never a silent drop, and never a
 * refusal (the task dispatched; the setting did not travel). A delivered (or
 * first-turn pending) prompt gets its one-line positive summary because it is
 * cheap and answers the natural next question.
 */
function capabilityDeliveryLines(
  delivery: DelegatedCapabilityDelivery | undefined,
  provider: string | undefined,
): string[] {
  if (!delivery) return [];
  const engine = provider ?? 'this engine';
  const lines: string[] = [];
  if (delivery.prompt) {
    if (delivery.prompt.status === 'not-delivered') {
      lines.push(
        delivery.prompt.reason === 'engine-unsupported'
          ? `prompt not delivered: engine has no system-prompt channel (${engine})`
          : `prompt not delivered: ${delivery.prompt.reason ?? 'unknown reason'}`,
      );
    } else if (delivery.prompt.channel === 'first-turn') {
      lines.push(
        delivery.prompt.status === 'delivered'
          ? `agent prompt delivered (first-turn instructions, ${engine})`
          : `agent prompt delivers with the first turn (${engine})`,
      );
    } else {
      lines.push(`agent prompt delivered (${engine} system prompt)`);
    }
  }
  for (const drop of delivery.dropped) {
    // systemPrompt drops are covered by the prompt line above.
    if (drop.capability === 'systemPrompt') continue;
    const subject =
      drop.capability === 'toolServers'
        ? `tool server '${drop.id ?? '?'}'`
        : `skill '${drop.id ?? '?'}'`;
    lines.push(`${subject} not delivered: ${droppedReasonText(drop.reason)}`);
  }
  return lines;
}

function droppedReasonText(reason: string): string {
  switch (reason) {
    case 'engine-unsupported':
      return 'engine has no channel for it';
    case 'not-found':
      return 'not found on this Station';
    case 'disabled':
      return 'disabled';
    case 'secret-boundary-env':
      return 'its env crosses the secret boundary';
    default:
      return reason;
  }
}

function formatCreateSummary(handle: DelegatedTaskHandle): string {
  // Older target Stations can still return the pre-lineage create handle.
  // Keep the compatibility alias at this last presentation seam too, so a
  // human never receives an unusable `--session=undefined` hint.
  const conversationId = handle.conversationId || handle.taskId;
  const lines = [
    `Delegated task ${handle.taskId} to ${displayTargetKind(handle.target.kind)} '${handle.target.id}'`,
    `Environment: ${handle.environment.name} (${handle.environment.kind})`,
  ];
  if (handle.project) {
    lines.push(
      `Project: ${handle.project.slug ?? handle.project.path}${projectJoinNote(
        handle.project.slugJoin,
      )}`,
    );
  }
  if (handle.model) lines.push(`Model: ${handle.model}`);
  if (handle.parentTaskId) lines.push(`Parent task: ${handle.parentTaskId}`);
  lines.push(
    ...capabilityDeliveryLines(handle.capabilityDelivery, handle.provider),
  );
  // station#3409: this used to read `dispatched (resumable)`, printed
  // unconditionally at the moment of dispatch. It described a window that
  // closes when the task finishes — which is exactly when a supervisor has
  // read the result and has a follow-up — and nothing here could see that
  // window close. The command is what is true and useful; when it stops
  // working, `station delegate status` now says so.
  lines.push(`Status: ${handle.status}`);
  // #764: dispatch output cannot know the follow-up window is still open —
  // it is closed while the task is running or waiting on a supervisor
  // (running / needs_input / review_pending / blocked) and only reopens once
  // the task has ended (a stopped child is replaced by continuation) or is
  // still queued. Say so instead of implying the command always works;
  // `station delegate status` is the surface that knows.
  lines.push(
    `Continue this conversation (while it still accepts follow-up turns — 'station delegate status ${handle.taskId}' says when it stops): ${delegateContinuationCommand(conversationId)}`,
  );
  return lines.join('\n');
}

/**
 * #2269: renders the serving Station's forwarded supervision facts — the
 * effective absolute budget, remaining time, and idle window for the current
 * turn. No forwarded supervision renders nothing (honest unknown, never a
 * client-side invention); a bound the turn did not declare renders as "none
 * declared for this turn".
 */
function supervisionLines(
  supervision: DelegatedTaskSnapshot['supervision'],
): string[] {
  if (!supervision) return [];
  const { totalLimitMs, remainingMs, deadlineAt } = supervision;
  const lines = [
    totalLimitMs !== undefined &&
    remainingMs !== undefined &&
    deadlineAt !== undefined
      ? `Turn budget (this turn only, not the whole task): ${formatDurationMs(totalLimitMs)} total ` +
        `(${formatDurationMs(remainingMs)} remaining, ` +
        `deadline ${deadlineAt})`
      : 'Turn budget: none declared for this turn',
    `${
      supervision.idleLimitMs !== undefined
        ? `Idle limit: ${formatDurationMs(supervision.idleLimitMs)} with no verified protocol activity`
        : 'Idle limit: none declared for this turn'
    }${
      supervision.lastProgressEventAt
        ? ` (watchdog last observed activity at ${supervision.lastProgressEventAt}; ` +
          `no progress observed since — the turn may be working quietly)`
        : ''
    }`,
  ];
  return lines;
}

/**
 * #2265: renders the serving Station's re-validated provider-plan quota
 * facts beneath the reason line. The reset text is provider-reported civil
 * time with no timezone — it is repeated verbatim for display and never
 * turned into a countdown or an interpreted instant. Rendered only for the
 * allowlisted quota code with well-shaped fields; anything else renders
 * nothing (honest unknown, never a client-side invention).
 */
function providerQuotaLines(reason: DelegatedTaskReason): string[] {
  if (reason.code !== 'provider-plan-quota-exhausted') return [];
  const lines: string[] = [];
  if (
    typeof reason.quotaWindow === 'string' &&
    /^[1-9][0-9]{0,2} hours?$/.test(reason.quotaWindow)
  ) {
    lines.push(`Provider limit window: ${reason.quotaWindow}`);
  }
  if (
    typeof reason.resetReported === 'string' &&
    /^[0-9]{4}-[0-9]{2}-[0-9]{2} [0-9]{2}:[0-9]{2}:[0-9]{2}$/.test(
      reason.resetReported,
    )
  ) {
    lines.push(
      `Provider-reported reset: ${reason.resetReported} (no timezone given; wait before continuing)`,
    );
  }
  if (
    typeof reason.retryAfterMs === 'number' &&
    Number.isInteger(reason.retryAfterMs) &&
    reason.retryAfterMs > 0
  ) {
    lines.push(
      `Provider retry-after: ${formatDurationMs(reason.retryAfterMs)}`,
    );
  }
  return lines;
}

/**
 * #2880: the recorded decision and its delivery, stated separately and never
 * stronger than the engine reported. "Acknowledged" is the engine closing the
 * request after Station's reply; it is not a claim the decision was applied.
 */
function formatDecisionLine(decision: DelegatedTaskDecision): string {
  const recorded = `Decision on ${decision.requestId}: ${decision.status} (recorded)`;
  const waited =
    decision.waitedMs !== undefined
      ? ` after ${formatDecisionWait(decision.waitedMs)}`
      : '';
  switch (decision.delivery) {
    case 'acknowledged':
      return `${recorded}, acknowledged by the engine${waited}${
        decision.engineStatus && decision.engineStatus !== decision.status
          ? `; the engine reported: ${decision.engineStatus}`
          : ''
      }`;
    case 'awaiting-acknowledgement':
      return `${recorded}, not yet acknowledged by the engine`;
    case 'unacknowledged':
      return decision.reason === 'invalid-reply'
        ? `${recorded}, not sent: Station refused a reply the engine would not accept; the engine is still waiting`
        : `${recorded}, not yet acknowledged by the engine${waited}; Station has not re-sent it`;
    case 'in-process':
      return `${recorded}, consumed by Station's own engine`;
    case 'closed-by-engine':
      // No decision was recorded: the engine closed the request first.
      return `Request ${decision.requestId}: closed by the engine before Station answered`;
    default:
      return `${recorded}; this engine does not report delivery`;
  }
}

function formatDecisionWait(ms: number): string {
  return ms < 1000 ? `${ms} ms` : `${Math.round(ms / 1000)} s`;
}

function formatStatusSummary(snapshot: DelegatedTaskSnapshot): string {
  const lines = [
    `Task ${snapshot.taskId}: ${snapshot.status}${
      snapshot.resumable ? '' : ' (no longer accepts follow-up turns)'
    }`,
    `Target: ${displayTargetKind(snapshot.target.kind)} '${snapshot.target.id}'`,
    `Environment: ${snapshot.environment.name} (${snapshot.environment.kind})`,
  ];
  if (snapshot.provider) lines.push(`Provider: ${snapshot.provider}`);
  if (snapshot.model) lines.push(`Model: ${snapshot.model}`);
  lines.push(
    ...capabilityDeliveryLines(snapshot.capabilityDelivery, snapshot.provider),
  );
  if (snapshot.lastEvent) {
    lines.push(
      `Last event: ${snapshot.lastEvent.method}${
        snapshot.lastEvent.createdAt
          ? ` at ${snapshot.lastEvent.createdAt}`
          : ''
      }`,
    );
  }
  lines.push(...supervisionLines(snapshot.supervision));
  if (snapshot.reason) {
    lines.push(
      `Reason: ${snapshot.reason.code}${
        snapshot.reason.detail ? ` — ${snapshot.reason.detail}` : ''
      }`,
    );
    lines.push(...providerQuotaLines(snapshot.reason));
  }
  if (snapshot.transitionReason) {
    lines.push(`Transition: ${snapshot.transitionReason}`);
  }
  for (const decision of snapshot.earlierUnacknowledgedDecisions ?? []) {
    lines.push(formatDecisionLine(decision));
  }
  if (snapshot.lastDecision) {
    lines.push(formatDecisionLine(snapshot.lastDecision));
  }
  if (snapshot.pendingRequest) {
    lines.push(
      `Pending request: ${snapshot.pendingRequest.id}${
        snapshot.pendingRequest.title
          ? ` — ${snapshot.pendingRequest.title}`
          : ''
      }`,
    );
    lines.push(
      `Respond: ${buildDelegateRespondCommand(snapshot.taskId, snapshot.pendingRequest.id, snapshot.pendingRequest)}`,
    );
  }
  lines.push(`Can interrupt: ${snapshot.canInterrupt}`);
  // station#3409: say what is still possible, not only what is not. The
  // continue window has closed for good here, so the next honest step is a
  // new task that keeps this one as its parent.
  lines.push(
    snapshot.resumable
      ? `Continue this conversation: ${delegateContinuationCommand(snapshot.conversationId)}`
      : `Carry forward: station delegate create --parent-task=${snapshot.taskId} "<follow-up>"`,
  );
  return lines.join('\n');
}

function formatEventsSummary(page: DelegatedTaskEventPage): string {
  const lines = [
    `Task ${page.taskId} (${page.status}) — ${page.events.length} event(s)`,
  ];
  for (const event of page.events) {
    const detail = event.text ?? event.status ?? event.toolName ?? '';
    // The event method is the informative identifier; the internal `kind`
    // bucket (e.g. 'runtime') is retired user-facing vocabulary and stays
    // `--json`-only.
    lines.push(
      `  [${event.sequence}] ${event.method}${detail ? `: ${detail}` : ''}`,
    );
  }
  lines.push(`Next cursor: ${page.nextCursor} (hasMore: ${page.hasMore})`);
  return lines.join('\n');
}

function formatInterruptSummary(result: DelegatedTaskInterruptResult): string {
  return `Interrupt requested for task ${result.taskId} (status: ${result.status})`;
}

function formatListSummary(inventory: DelegatedTaskInventory): string {
  const lines = [
    `Delegated tasks on ${inventory.environment.name} (${inventory.environment.kind})`,
  ];
  if (inventory.tasks.length === 0) lines.push('  (none)');
  for (const task of inventory.tasks) {
    const project = task.projectSlug ? ` in ${task.projectSlug}` : '';
    lines.push(
      `  ${task.taskId} — ${task.status} — ${displayTargetKind(task.target.kind)} '${task.target.id}'${project}`,
    );
  }
  // The server bounds the inventory; say so rather than imply it is whole.
  if (inventory.truncated)
    lines.push('More tasks exist than shown; raise --limit (at most 100).');
  return lines.join('\n');
}

function formatTargetsSummary(options: DelegationOptions): string {
  const lines = [
    `Targets on ${options.environment.name} (${options.environment.kind})`,
  ];
  for (const target of options.targets) {
    // Not answered yet is no refusal: handing work over asks its engine first.
    const wait =
      target.readiness === 'checking'
        ? 'still being checked'
        : target.readiness === 'no-answer'
          ? 'no answer yet'
          : undefined;
    const mark = target.ready ? '✓' : wait ? '…' : '✗';
    const why = wait ?? (target.ready ? undefined : target.unavailableReason);
    const reason = why ? ` (${why})` : '';
    lines.push(
      `  ${mark} ${displayTargetKind(target.kind)} ${target.id} — ${target.name}${reason}`,
    );
  }
  return lines.join('\n');
}

/**
 * The exit-code classifier AC9 requires, scoped to `delegate.ts`'s own
 * try/catch around each verb's request — never the global `cli.ts` catch or
 * any other command's exit behavior. Transport failure (server unreachable
 * or timed out) exits 2; a received-but-unsuccessful response (the 503
 * deps-unavailable case, a 400 business rejection) exits 3. A usage error
 * (missing/invalid argument) is thrown before any request is attempted by
 * every action below, so it is never routed through this function and keeps
 * the CLI's ordinary exit-1 behavior via the top-level catch in `cli.ts`.
 */
function handleDelegateFailure(
  error: unknown,
  resolvedApiBase: ResolvedApiBase | undefined,
  options?: {
    jsonMode: boolean;
    clientTurnId?: string;
    conversationId?: string;
  },
): never {
  const message = error instanceof Error ? error.message : String(error);
  const transportMessage = explainRequestFailure(error, resolvedApiBase);
  const outward =
    transportMessage ??
    explainFullAccessRefusal(error, resolvedApiBase) ??
    message;
  const clientTurnId = sentTurnKey(error) ?? options?.clientTurnId;
  if (options?.jsonMode && clientTurnId)
    console.error(
      JSON.stringify({
        success: false,
        error: outward,
        clientTurnId,
        ...(options.conversationId
          ? { conversationId: options.conversationId }
          : {}),
      }),
    );
  else {
    console.error('Error:', outward);
    if (clientTurnId)
      console.error('Request key:', JSON.stringify(clientTurnId));
  }
  process.exit(transportMessage ? 2 : 3);
}

/**
 * station#979: `--on-request=fail`'s post-dispatch check for `create`/
 * `continue`. Unlike `station chat`, a delegated task's dispatch/continue
 * call is fire-and-forget (the server returns a `status: 'dispatched'`
 * handle immediately, before the target's turn necessarily even starts) —
 * there is no live event stream open at this call site to react to
 * mid-turn. This makes exactly ONE follow-up `observeDelegatedTask` call
 * right after dispatch: if that snapshot already shows a `pendingRequest`,
 * it prints the pending request (with the exact respond command) and exits
 * `EXIT_ON_REQUEST_FAIL` instead of the normal success output; otherwise it
 * does nothing and the caller prints success as usual. `--on-request=wait`
 * (default) skips this check entirely — today's behavior, unchanged.
 * Returns `true` when it fully handled the response (caller must not also
 * print the ordinary success output).
 */
async function checkOnRequestFail({
  apiBase,
  taskId,
  environmentId,
  onRequest,
  jsonMode,
  kind,
}: {
  apiBase: string;
  taskId: string;
  environmentId: string | undefined;
  onRequest: OnRequestMode;
  jsonMode: boolean;
  kind: string;
}): Promise<boolean> {
  if (onRequest !== 'fail') {
    return false;
  }
  const snapshot = await observeDelegatedTask(
    apiBase,
    taskId,
    environmentId ? { environmentId } : undefined,
  );
  if (!snapshot.pendingRequest) {
    return false;
  }
  const respondCommand = buildDelegateRespondCommand(
    taskId,
    snapshot.pendingRequest.id,
    snapshot.pendingRequest,
  );
  if (jsonMode) {
    console.log(
      JSON.stringify({
        ok: true,
        kind: `delegate.${kind}`,
        data: {
          taskId,
          pendingRequest: {
            requestId: snapshot.pendingRequest.id,
            requestType: snapshot.pendingRequest.type,
            title: snapshot.pendingRequest.title,
            respondCommand,
          },
        },
      }),
    );
  } else {
    console.log(
      `Task ${taskId} has a pending request: ${snapshot.pendingRequest.id}${
        snapshot.pendingRequest.title
          ? ` — ${snapshot.pendingRequest.title}`
          : ''
      }\nRespond: ${respondCommand}`,
    );
  }
  process.exit(EXIT_ON_REQUEST_FAIL);
  return true;
}

const PREPARED_DELEGATION_FLAGS = [
  'portable-project',
  'resource',
  'source-commit',
  'attempt-id',
] as const;

function preparedDelegation(parsed: ParsedCoreArgs):
  | {
      workspace: WorkspaceTarget;
      attemptId: string;
    }
  | undefined {
  if (
    !PREPARED_DELEGATION_FLAGS.some((name) => parsed.flags[name] !== undefined)
  ) {
    return undefined;
  }
  const portableProjectId = optionalValueFlag(parsed, 'portable-project');
  const resourceId = optionalValueFlag(parsed, 'resource');
  const commit = optionalValueFlag(parsed, 'source-commit');
  const attemptId = optionalValueFlag(parsed, 'attempt-id');
  if (!portableProjectId || !resourceId || !commit || !attemptId) {
    throw new Error(
      'Prepared delegation requires --portable-project, --resource, --source-commit and --attempt-id together.',
    );
  }
  if (portableProjectId.length > 512 || resourceId.length > 512) {
    throw new Error(
      'Portable Project and resource ids must be at most 512 characters.',
    );
  }
  if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(commit)) {
    throw new Error(
      '--source-commit requires a full lowercase Git object id (40 or 64 hex characters).',
    );
  }
  assertAttemptId(attemptId);
  if (
    ['project', 'project-path', 'cwd'].some(
      (name) => parsed.flags[name] !== undefined,
    )
  ) {
    throw new Error(
      'Prepared delegation cannot be combined with --project, --project-path or --cwd.',
    );
  }
  return {
    workspace: {
      kind: 'project-portable-prepared',
      portableProjectId,
      resourceId,
      preparation: {
        protocol: EXECUTION_PREPARATION_PROTOCOL,
        mode: 'existing-realization',
        version: { scheme: 'git-commit', value: commit },
        guarantees: ['version-matched-when-checked'],
      },
    },
    attemptId,
  };
}

function assertAttemptId(value: string): void {
  if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value)) {
    throw new Error(
      'Attempt id must be 1–128 characters: a letter or digit followed by letters, digits, dots, underscores, colons or hyphens.',
    );
  }
}

async function runDelegateAttempt(
  apiBase: string,
  parsed: ParsedCoreArgs,
  jsonMode: boolean,
): Promise<void> {
  if (parsed.flags.on !== undefined) {
    throw new Error(
      'Attempt lookup requires the executing receiver directly: use --station or --api-base, not --on.',
    );
  }
  const attemptId = requirePositional(parsed, 1, 'attempt id');
  assertAttemptId(attemptId);
  let view: DelegationAttemptView;
  try {
    view = await lookupDelegationAttempt(apiBase, attemptId);
  } catch (error) {
    return handleDelegateFailure(error, getResolvedApiBase());
  }
  if (jsonMode) {
    printDelegateResult('attempt', view, true);
    return;
  }
  console.log(`Attempt ${view.attemptId}: ${view.state}`);
  if (view.taskId) console.log(`Task: ${view.taskId}`);
  if (view.turnId) console.log(`Initial turn: ${view.turnId}`);
  if (view.refusalCode) console.log(`Refusal: ${view.refusalCode}`);
  console.log(
    'Observation only. This result does not authorize resending the request.',
  );
}

async function runDelegateCreate(
  apiBase: string,
  parsed: ParsedCoreArgs,
  jsonMode: boolean,
): Promise<void> {
  const clientTurnId = optionalValueFlag(parsed, 'client-turn-id');
  if (clientTurnId !== undefined && clientTurnId.length > 200)
    throw new Error('--client-turn-id must be at most 200 characters.');
  const agent = optionalValueFlag(parsed, 'agent');
  if (!agent) {
    throw new Error('An Agent selector is required.');
  }
  const prepared = preparedDelegation(parsed);
  const model = optionalValueFlag(parsed, 'model');
  const projectSlug = optionalValueFlag(parsed, 'project');
  const projectPath = optionalValueFlag(parsed, 'project-path');
  if (projectSlug && projectPath) {
    throw new Error('Use --project or --project-path, not both.');
  }
  const environment = executionEnvironment(parsed);
  const selectedEnvironmentId =
    environment.kind === 'saved' ? environment.id : undefined;
  const parentTaskId = optionalValueFlag(parsed, 'parent-task');
  const prompt = await loadTextInput(parsed, 0);
  // station#978 AC1/AC2/AC5/AC7: usage errors here (invalid --approval-mode,
  // malformed --model-option, ...) throw before any request, same as every
  // other flag check above.
  const { modelOptions, cwd } = collectModelOptions(parsed);
  if (cwd && (projectSlug || projectPath)) {
    throw new Error('Use --project/--project-path or --cwd, not both.');
  }
  // station#979: usage error before any request, same as every other flag
  // check above.
  const onRequest = resolveOnRequestMode(parsed);
  const attach = optionalValueFlag(parsed, 'attach');
  if (attach && (environment.kind !== 'current' || prepared))
    throw new Error(
      '--attach requires a new current-host delegation without prepared execution.',
    );
  const attachments = attach
    ? await loadDelegateAttachments(parsed.repeatedFlags.attach ?? [attach])
    : undefined;

  let data: DelegatedTaskHandle;
  let attachmentRefs: StagedAttachmentReference[] | undefined;
  try {
    attachmentRefs = attachments
      ? await stageDelegateAttachments(apiBase, attachments)
      : undefined;
    data = await delegateTask(apiBase, {
      prompt,
      ...(clientTurnId ? { clientTurnId } : {}),
      ...(attachmentRefs ? { attachmentRefs } : {}),
      target: {
        environment,
        agent: agentId(agent),
        ...(model || modelOptions
          ? {
              model: {
                ...(model ? { override: model } : {}),
                ...(modelOptions ? { options: modelOptions } : {}),
              },
            }
          : {}),
        ...(prepared
          ? { workspace: prepared.workspace }
          : projectSlug
            ? { workspace: { kind: 'project' as const, projectSlug } }
            : projectPath
              ? { workspace: { kind: 'directory' as const, cwd: projectPath } }
              : cwd
                ? { workspace: { kind: 'directory' as const, cwd } }
                : {}),
      },
      ...(parentTaskId ? { parentTaskId } : {}),
      ...(prepared ? { attemptId: prepared.attemptId } : {}),
    });
  } catch (error) {
    if (attachmentRefs?.length)
      await cancelDelegateAttachmentStages(
        apiBase,
        attachmentRefs.map(({ stageId }) => stageId),
      );
    // `return` here (not just a bare call) guards the on-request-fail
    // probe below from ever running with an unassigned `data` — relying on
    // `process.exit`'s real-world termination alone is fragile whenever a
    // caller (e.g. a test) mocks `process.exit` as a no-op.
    return handleDelegateFailure(error, getResolvedApiBase(), {
      jsonMode,
      clientTurnId,
    });
  }

  // station#979 review r1 HIGH fix: the dispatch above already succeeded
  // (the task IS created — `data.taskId` is real) — the `--on-request=fail`
  // follow-up probe below is a best-effort convenience check, not part of
  // the dispatch itself, and must never downgrade a genuine success into a
  // reported failure. A transient 5xx/reset/eventual-consistency 404 on
  // THIS status GET is caught and warned about, falling through to the
  // ordinary success output (taskId always visible) rather than exiting
  // 2/3 and silently orphaning the just-created task.
  try {
    const handledByOnRequestFail = await checkOnRequestFail({
      apiBase,
      taskId: data.taskId,
      environmentId: selectedEnvironmentId,
      onRequest,
      jsonMode,
      kind: 'create',
    });
    if (handledByOnRequestFail) {
      return;
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(
      `Warning: could not check for a pending request on task ${data.taskId} (${message}) — the task was dispatched successfully regardless.\n`,
    );
  }
  printDelegateResult('create', data, jsonMode);
}

async function runDelegateStatus(
  apiBase: string,
  parsed: ParsedCoreArgs,
  jsonMode: boolean,
): Promise<void> {
  const taskId = requirePositional(parsed, 1, 'task id');
  const environment = executionEnvironment(parsed);
  const environmentId =
    environment.kind === 'saved' ? environment.id : undefined;
  try {
    const data = await observeDelegatedTask(
      apiBase,
      taskId,
      environmentId ? { environmentId } : undefined,
    );
    printDelegateResult('status', data, jsonMode);
  } catch (error) {
    handleDelegateFailure(error, getResolvedApiBase());
  }
}

async function runDelegateEvents(
  apiBase: string,
  parsed: ParsedCoreArgs,
  jsonMode: boolean,
): Promise<void> {
  const taskId = requirePositional(parsed, 1, 'task id');
  const environment = executionEnvironment(parsed);
  const environmentId =
    environment.kind === 'saved' ? environment.id : undefined;
  const after = optionalValueFlag(parsed, 'after');
  try {
    const data = await observeDelegatedTaskEvents(apiBase, taskId, {
      ...(environmentId ? { environmentId } : {}),
      ...(after ? { cursor: after } : {}),
    });
    printDelegateResult('events', data, jsonMode);
  } catch (error) {
    handleDelegateFailure(error, getResolvedApiBase());
  }
}

async function runDelegateContinuation(
  apiBase: string,
  parsed: ParsedCoreArgs,
  jsonMode: boolean,
  options: {
    conversationId: string;
    messageIndex: number;
    deprecatedAlias?: boolean;
  },
): Promise<void> {
  const clientTurnId = optionalValueFlag(parsed, 'client-turn-id');
  if (clientTurnId !== undefined && clientTurnId.length > 200)
    throw new Error('--client-turn-id must be at most 200 characters.');
  const message = await loadTextInput(parsed, options.messageIndex);
  const environment = executionEnvironment(parsed);
  const environmentId =
    environment.kind === 'saved' ? environment.id : undefined;
  const model = optionalValueFlag(parsed, 'model');
  // station#978 AC3/AC6: no --cwd here — a follow-up turn resumes the
  // task's already-bound session, whose cwd was fixed at create time.
  // Rejected explicitly (not silently dropped) rather than accepted and
  // ignored.
  const { modelOptions, cwd } = collectModelOptions(parsed);
  if (
    cwd ||
    optionalValueFlag(parsed, 'project') ||
    optionalValueFlag(parsed, 'project-path')
  ) {
    throw new Error(
      'Workspace flags have no effect when continuing a conversation: its workspace is fixed when the conversation is created.',
    );
  }
  // station#979: usage error before any request, same as every other flag
  // check above.
  const onRequest = resolveOnRequestMode(parsed);
  if (!options.deprecatedAlias) {
    return runConversationContinuation(
      apiBase,
      options.conversationId,
      {
        environment,
        message,
        ...(clientTurnId ? { clientTurnId } : {}),
        ...(model || modelOptions
          ? {
              model: {
                ...(model ? { override: model } : {}),
                ...(modelOptions ? { options: modelOptions } : {}),
              },
            }
          : {}),
      },
      onRequest,
      jsonMode,
    );
  }
  if (options.deprecatedAlias) {
    process.stderr.write(
      "Deprecated: 'station delegate continue <id> <message>' remains available for one release; use 'station delegate --session=<conversation-id> <message>'.\n",
    );
  }
  let data: DelegatedTaskFollowUpHandle;
  try {
    data = await continueDelegatedTask(apiBase, options.conversationId, {
      message,
      ...(clientTurnId ? { clientTurnId } : {}),
      ...(environmentId ? { environmentId } : {}),
      ...(model ? { model } : {}),
      ...(modelOptions ? { modelOptions } : {}),
    });
  } catch (error) {
    // Same guard as `runDelegateCreate` above.
    return handleDelegateFailure(error, getResolvedApiBase(), {
      jsonMode,
      clientTurnId,
      conversationId: options.conversationId,
    });
  }

  // station#979 review r1 HIGH fix: same best-effort probe as create above —
  // see its comment for why this must not downgrade an already-succeeded
  // continue into a reported failure.
  try {
    const handledByOnRequestFail = await checkOnRequestFail({
      apiBase,
      taskId: data.conversationId,
      environmentId,
      onRequest,
      jsonMode,
      kind: 'continue',
    });
    if (handledByOnRequestFail) {
      return;
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(
      `Warning: could not check for a pending request on conversation ${data.conversationId} (${message}) — the conversation was continued successfully regardless.\n`,
    );
  }
  printDelegateResult('continue', data, jsonMode);
}

/** The selector names a Conversation; only the legacy alias requires a Task. */
async function runConversationContinuation(
  apiBase: string,
  conversationId: string,
  input: ContinueForegroundMessageInput,
  onRequest: OnRequestMode,
  jsonMode: boolean,
): Promise<void> {
  let receipt: ForegroundMessageReceipt;
  try {
    receipt = await continueExecutionMessage(apiBase, conversationId, input);
  } catch (error) {
    return handleDelegateFailure(error, getResolvedApiBase(), {
      jsonMode,
      clientTurnId: input.clientTurnId,
      conversationId,
    });
  }
  const data = {
    ...receipt,
    currentSessionId: receipt.sessionId,
    status: 'dispatched' as const,
  };
  // This is a best-effort snapshot after acceptance, like delegated create.
  // Observation failure must not cause a second provider invocation.
  if (onRequest === 'fail') {
    try {
      let pending:
        | {
            requestId: string;
            requestType: string;
            title: string;
            respondCommand: string;
          }
        | undefined;
      if (input.environment?.kind === 'saved') {
        // Existing remote Task supervision remains available. A remote
        // non-Task Conversation may refuse this probe; report that gap below
        // without inventing a Task or reading a same-named local Session.
        const observed = await observeDelegatedTask(
          apiBase,
          receipt.conversationId,
          { environmentId: input.environment.id },
        );
        if (observed.pendingRequest)
          pending = {
            requestId: observed.pendingRequest.id,
            requestType: observed.pendingRequest.type ?? 'unknown',
            title: observed.pendingRequest.title ?? '',
            respondCommand: buildDelegateRespondCommand(
              observed.taskId,
              observed.pendingRequest.id,
              observed.pendingRequest,
              input.environment.id,
            ),
          };
      } else {
        const observed = (
          await listPendingForThread(apiBase, receipt.sessionId)
        )[0];
        if (observed)
          pending = {
            requestId: observed.requestId,
            requestType: observed.requestType,
            title: observed.title,
            respondCommand: buildApprovalsRespondCommand(
              receipt.sessionId,
              observed.requestId,
              observed,
            ),
          };
      }
      if (pending) {
        if (jsonMode)
          printDelegateResult(
            'continue',
            { ...data, pendingRequest: pending },
            true,
          );
        else
          console.log(
            `Conversation ${receipt.conversationId} has a pending request in Session ${receipt.sessionId}: ${pending.requestId}\nRespond: ${pending.respondCommand}`,
          );
        process.exit(EXIT_ON_REQUEST_FAIL);
        return;
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      process.stderr.write(
        `Warning: could not check for a pending request on conversation ${receipt.conversationId} (${message}) — the conversation was continued successfully regardless.\n`,
      );
    }
  }
  printDelegateResult('continue', data, jsonMode);
}

async function runDelegateRespond(
  apiBase: string,
  parsed: ParsedCoreArgs,
  jsonMode: boolean,
): Promise<void> {
  const taskId = requirePositional(parsed, 1, 'task id');
  const requestId = requirePositional(parsed, 2, 'request id');
  const decision = requirePositional(parsed, 3, 'decision');
  if (!VALID_DECISIONS.includes(decision as ApprovalDecision)) {
    throw new Error(
      `Unknown decision: ${decision}. Use one of: ${VALID_DECISIONS.join(', ')}.`,
    );
  }
  const environment = executionEnvironment(parsed);
  const environmentId =
    environment.kind === 'saved' ? environment.id : undefined;
  try {
    const data = await respondToDelegatedTaskRequest(apiBase, taskId, {
      requestId,
      decision: decision as ApprovalDecision,
      ...(environmentId ? { environmentId } : {}),
    });
    printDelegateResult('respond', data, jsonMode);
  } catch (error) {
    handleDelegateFailure(error, getResolvedApiBase());
  }
}

async function runDelegateInterrupt(
  apiBase: string,
  parsed: ParsedCoreArgs,
  jsonMode: boolean,
): Promise<void> {
  const taskId = requirePositional(parsed, 1, 'task id');
  const environment = executionEnvironment(parsed);
  const environmentId =
    environment.kind === 'saved' ? environment.id : undefined;
  try {
    const data = await interruptDelegatedTask(
      apiBase,
      taskId,
      environmentId ? { environmentId } : undefined,
    );
    printDelegateResult('interrupt', data, jsonMode);
  } catch (error) {
    handleDelegateFailure(error, getResolvedApiBase());
  }
}

async function runDelegateTargets(
  apiBase: string,
  parsed: ParsedCoreArgs,
  jsonMode: boolean,
): Promise<void> {
  const environment = executionEnvironment(parsed);
  const environmentId =
    environment.kind === 'saved' ? environment.id : undefined;
  const projectSlug = optionalValueFlag(parsed, 'project');
  const projectPath = optionalValueFlag(parsed, 'project-path');
  if (projectSlug && projectPath) {
    throw new Error('Use --project or --project-path, not both.');
  }
  try {
    const data = await discoverDelegationOptions(apiBase, {
      ...(environmentId ? { environmentId } : {}),
      ...(projectSlug ? { projectSlug } : {}),
      ...(projectPath ? { projectPath } : {}),
    });
    printDelegateResult('targets', data, jsonMode);
  } catch (error) {
    handleDelegateFailure(error, getResolvedApiBase());
  }
}

/** The bounds `list_delegated_tasks` and the listing route accept. */
const LIST_MAX_LIMIT = 100;

/**
 * `station delegate list`: the person's own delegated tasks on one
 * Environment, over the same route and fetcher as Station Control's
 * `list_delegated_tasks` (`GET /api/orchestration/delegations`).
 */
async function runDelegateList(
  apiBase: string,
  parsed: ParsedCoreArgs,
  jsonMode: boolean,
): Promise<void> {
  const environment = executionEnvironment(parsed);
  const environmentId =
    environment.kind === 'saved' ? environment.id : undefined;
  const rawLimit = optionalValueFlag(parsed, 'limit');
  let limit: number | undefined;
  if (rawLimit !== undefined) {
    limit = Number(rawLimit);
    // A bound is a refusal, never a silent clamp.
    if (!Number.isInteger(limit) || limit < 1 || limit > LIST_MAX_LIMIT)
      throw new Error(
        `--limit must be a whole number from 1 to ${LIST_MAX_LIMIT}.`,
      );
  }
  try {
    const data = await listDelegatedTasks(apiBase, {
      ...(environmentId ? { environmentId } : {}),
      ...(limit !== undefined ? { limit } : {}),
    });
    printDelegateResult('list', data, jsonMode);
  } catch (error) {
    handleDelegateFailure(error, getResolvedApiBase());
  }
}

/**
 * #2264 — `station delegate wait` command seam. The observation loop,
 * outcome classification, and duration/flag validation live in
 * `./delegate-wait.ts`; this function owns the CLI seam: argument parsing,
 * `--on`/environment resolution, SIGINT wiring, and output.
 *
 * Ctrl-C is a cooperative observation abort, never a task interrupt: the
 * handler only flips an AbortSignal that both the wait loop and the
 * in-flight status read itself observe. The listener is always removed.
 */
async function runDelegateWait(
  apiBase: string,
  parsed: ParsedCoreArgs,
  jsonMode: boolean,
): Promise<void> {
  const taskId = requirePositional(parsed, 1, 'task id');
  const environment = executionEnvironment(parsed);
  const environmentId =
    environment.kind === 'saved' ? environment.id : undefined;
  const timeoutSeconds = parseWaitSeconds(
    parsed,
    'timeout',
    WAIT_DEFAULT_TIMEOUT_SECONDS,
    WAIT_MAX_TIMEOUT_SECONDS,
  );
  const intervalSeconds = parseWaitSeconds(
    parsed,
    'interval',
    WAIT_DEFAULT_INTERVAL_SECONDS,
    WAIT_MAX_INTERVAL_SECONDS,
  );

  const controller = new AbortController();
  const onSigint = () => controller.abort();
  process.on('SIGINT', onSigint);
  let result: DelegateWaitResult;
  try {
    result = await waitOnDelegatedTask({
      apiBase,
      taskId,
      environmentId,
      timeoutMs: timeoutSeconds * 1000,
      intervalMs: intervalSeconds * 1000,
      signal: controller.signal,
      deps: {
        onPoll: jsonMode
          ? undefined
          : (snapshot, elapsedMs) => {
              // Progress goes to stderr: stdout stays clean for the final
              // summary (and stays empty of chatter entirely under --json).
              process.stderr.write(
                `Task ${taskId}: ${snapshot.status} (elapsed ${formatDurationMs(elapsedMs)}, Session ${snapshot.currentSessionId})\n`,
              );
            },
      },
    });
  } finally {
    process.removeListener('SIGINT', onSigint);
  }

  if (jsonMode) {
    // One clean structured envelope on stdout; no human progress text was
    // mixed in. `ok` is true only when the task genuinely completed — every
    // other outcome is readable from `data.outcome` + the exit code.
    console.log(
      JSON.stringify({
        ok: result.outcome === 'completed',
        kind: 'delegate.wait',
        data: result,
      }),
    );
  } else {
    console.log(formatWaitOutcomeLine(result));
    // Reuse the status summary, including the engine budget and reason.
    if (result.lastSnapshot) {
      console.log(formatStatusSummary(result.lastSnapshot));
    }
  }
  process.exit(result.exitCode);
}

export async function runDelegateCommand(
  apiBase: string,
  parsed: ParsedCoreArgs,
): Promise<void> {
  rejectRetiredExecutionSelectors(parsed);
  const jsonMode = parsed.flags.json === true;
  // Only dispatch to a reserved sub-verb when the create-only target flag
  // is present — see the module docblock's "Dispatch" note.
  const hasCreateTarget = Boolean(optionalValueFlag(parsed, 'agent'));
  const conversationId = optionalValueFlag(parsed, 'session');
  if (conversationId) {
    if (parsed.flags.attach !== undefined)
      throw new Error('--attach is create-only.');
    if (
      PREPARED_DELEGATION_FLAGS.some((name) => parsed.flags[name] !== undefined)
    ) {
      throw new Error('Prepared delegation flags are create-only.');
    }
    if (hasCreateTarget) {
      throw new Error(
        'Use --agent to start a new delegation or --session to continue a conversation, not both.',
      );
    }
    if (
      parsed.positionals[0] &&
      SUPERVISION_ACTIONS.has(parsed.positionals[0])
    ) {
      throw new Error(
        '--session continues a conversation with a message; status, events, respond, and interrupt operate on the current Session/task by their positional id.',
      );
    }
    return runDelegateContinuation(apiBase, parsed, jsonMode, {
      conversationId,
      messageIndex: 0,
    });
  }
  const candidate = parsed.positionals[0];
  const action =
    !hasCreateTarget && candidate && RESERVED_ACTIONS.has(candidate)
      ? candidate
      : undefined;

  if (
    action &&
    PREPARED_DELEGATION_FLAGS.some((name) => parsed.flags[name] !== undefined)
  ) {
    throw new Error('Prepared delegation flags are create-only.');
  }

  if (action && parsed.flags.attach !== undefined)
    throw new Error('--attach is create-only.');

  switch (action) {
    case 'attempt':
      return runDelegateAttempt(apiBase, parsed, jsonMode);
    case 'status':
      return runDelegateStatus(apiBase, parsed, jsonMode);
    case 'events':
      return runDelegateEvents(apiBase, parsed, jsonMode);
    case 'continue':
      return runDelegateContinuation(apiBase, parsed, jsonMode, {
        conversationId: requirePositional(
          parsed,
          1,
          'legacy task or session id',
        ),
        messageIndex: 2,
        deprecatedAlias: true,
      });
    case 'respond':
      return runDelegateRespond(apiBase, parsed, jsonMode);
    case 'interrupt':
      return runDelegateInterrupt(apiBase, parsed, jsonMode);
    case 'targets':
      return runDelegateTargets(apiBase, parsed, jsonMode);
    case 'list':
      return runDelegateList(apiBase, parsed, jsonMode);
    case 'wait':
      return runDelegateWait(apiBase, parsed, jsonMode);
    default:
      return runDelegateCreate(apiBase, parsed, jsonMode);
  }
}
