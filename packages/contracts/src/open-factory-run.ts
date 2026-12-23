/**
 * #6584: run a supported Open Factory Spec 0.2.0 Blueprint from a Project's
 * checkout, behind the off-by-default `open-factory-runs` Feature Preview.
 *
 * These are the HTTP shapes of `/api/open-factory-runs`. The flow is
 * preview → grant → launch, then human responses, resume or cancel. A preview
 * is never permission: launch needs a separate, unrevoked grant bound to the
 * exact review digest, and every later step re-reads the definition at the
 * bound commit and re-plans it before the run moves.
 *
 * Rehearsals record facts. Local execution additionally requires a reviewed
 * Project Agent, an installed Ollama model and an explicit launch grant.
 * Both hosts refuse tools, repository code and autonomous gate decisions.
 *
 * Pure shapes and boundary parsers only (see packages/contracts/AGENTS.md).
 */

import { assertCleanIdentity } from './agent-identity.js';

export const OPEN_FACTORY_RUNS_API_PATH = '/api/open-factory-runs';
export const OPEN_FACTORY_RUNS_PREVIEW_ID = 'open-factory-runs';
export const OPEN_FACTORY_LOCAL_ENGINE = 'station.local-ollama';
export const OPEN_FACTORY_READ_ONLY_REVIEW_ENGINE = 'station.read-only-review';
export const OPEN_FACTORY_RUN_PREVIEW_FORMAT =
  'station.open-factory-run-preview.v1';
export const OPEN_FACTORY_RUN_VIEW_FORMAT = 'station.open-factory-run.v1';
export const OPEN_FACTORY_STAGE_OUTPUT_FORMAT =
  'station.open-factory-stage-output.v1';
/** Request bodies are small JSON documents. */
export const OPEN_FACTORY_RUN_REQUEST_MAX_BYTES = 64 * 1024;
export const OPEN_FACTORY_RUN_NOTE_MAX_CHARS = 4000;
export const OPEN_FACTORY_RUN_REASON_MAX_CHARS = 500;
const MAX_ANSWERS = 16;
const MAX_ANSWER_CHARS = 64;
const MAX_WORKERS = 16;
const MAX_GATES = 64;
const MAX_NAME_CHARS = 128;

/** Typed refusals; `feature_preview_disabled` is the Feature Preview 404. */
export const OPEN_FACTORY_RUN_REFUSAL_CODES = [
  'open_factory_operator_required',
  'open_factory_invalid_request',
  'open_factory_project_not_found',
  'open_factory_checkout_unavailable',
  'open_factory_review_stale',
  'open_factory_blocked',
  'open_factory_grant_not_found',
  'open_factory_grant_unusable',
  'open_factory_idempotency_conflict',
  'open_factory_run_not_found',
  'open_factory_task_not_permitted',
  'open_factory_stale',
  'open_factory_definition_changed',
  'open_factory_terminal',
  'open_factory_note_required',
  'open_factory_answer_refused',
  'open_factory_unavailable',
] as const;
export type OpenFactoryRunRefusalCode =
  (typeof OPEN_FACTORY_RUN_REFUSAL_CODES)[number];

export interface OpenFactoryRunRefusal {
  success: false;
  code: OpenFactoryRunRefusalCode;
  error: string;
  /** Present for `open_factory_stale`: the run's current revision. */
  revision?: number;
  /** Present for `open_factory_blocked`. */
  diagnostics?: OpenFactoryRunDiagnostic[];
}

// ---------------------------------------------------------------- requests

/** Closed answer vocabulary for one gate, chosen by the operator. */
export interface OpenFactoryGateBinding {
  answers: string[];
  /** Answers that need a non-empty note (for example `revise`). */
  notesRequired?: string[];
}

export interface OpenFactoryLocalMapping {
  agentId: string;
  modelId: string;
  /** Optionally review a Task for a Project dispatch and resume policy. */
  subject?: { taskId: string; requiredAnswer: string };
}

export interface OpenFactoryAgentReceipt extends OpenFactoryLocalMapping {
  connectionId: string;
  configurationDigest: string;
  modelDigest: string;
  taskDigest?: string;
  taskTitle?: string;
}

export interface OpenFactoryRunPreviewRequest {
  local?: OpenFactoryLocalMapping;
  projectId: string;
  /**
   * The commit whose Factory files are read: `HEAD` (default), a full object
   * id or a ref name. The preview answers the resolved commit; grant and
   * launch bind that commit, never the ref.
   */
  revision?: string;
  /** Optional change under review, as two revisions in the same checkout. */
  change?: { base: string; head: string } | null;
  /** Every planned worker mapped explicitly to a local stage host. */
  mapping: { workers: Record<string, string> };
  /** Every gate of every planned stage needs a closed vocabulary. */
  gates: Record<string, Record<string, OpenFactoryGateBinding>>;
}

export interface OpenFactoryRunGrantRequest
  extends OpenFactoryRunPreviewRequest {
  /** The `reviewDigest` of the preview the operator read. */
  reviewDigest: string;
}

export interface OpenFactoryRunLaunchRequest {
  grantId: string;
  reviewDigest: string;
  /** Client-chosen; a retry with the same key and grant returns the same run. */
  idempotencyKey: string;
}

export interface OpenFactoryRunResponseRequest {
  /** Client-chosen; a replay with the same id and body returns the same result. */
  requestId: string;
  expectedRevision: number;
  stage: string;
  attempt: number;
  gate: string;
  answer: string;
  note?: string | null;
}

export interface OpenFactoryRunResumeRequest {
  expectedRevision: number;
}

export interface OpenFactoryRunCancelRequest {
  expectedRevision: number;
  reason: string;
}

// ------------------------------------------------------------------- views

export interface OpenFactoryRunDiagnostic {
  source: 'station' | 'planner' | 'inspection';
  category: string;
  code: string;
  message: string;
  hint: string;
  subject?: string;
  file?: string;
  pointer?: string;
}

/** What Station's stage host guarantees, as enforced by its implementation. */
export interface OpenFactoryStageHostView {
  id: string;
  version: string;
  label: string;
  runsModel: boolean;
  guarantees: {
    network: 'none' | 'local-ollama';
    filesystem: 'git-objects-read-only';
    executesRepositoryCode: false;
    tools: 'none';
  };
  limitations: readonly string[];
}

export interface OpenFactoryPlannedStageView {
  name: string;
  displayName: string | null;
  description: string | null;
  worker: string;
  execution: 'inline' | 'child-run';
  inputs: string | null;
  outputs: string | null;
  prompt:
    | { source: 'inline'; text: string }
    | { source: 'file'; file: string; sha256: string; bytes: number };
  pauses: Array<{
    gate: string;
    order: number;
    prompt: string;
    outputs: string;
    answers: string[] | null;
    notesRequired: string[];
  }>;
  route: { kind: 'always'; target: string } | { kind: 'decision' };
}

export interface OpenFactoryPlanView {
  factory: { name: string; description: string | null };
  rootWorker: string;
  entry: string;
  workers: Array<{
    name: string;
    file: string;
    bodySha256: string;
    selection: { kind: string; model: string | null; source: string };
    networkPolicy: { mode: string; source: string };
    mappedHost: string | null;
  }>;
  stages: OpenFactoryPlannedStageView[];
  unreachableStages: string[];
  bounds: { maxStageAttempts: number; maxTransitions: number };
}

export interface OpenFactoryDefinitionView {
  commit: string;
  /** Factory root inside the repository; `''` is the repository root. */
  root: string;
  factoryDigest: string | null;
  files: Array<{ path: string; bytes: number; sha256: string }>;
  specVersion: string;
  specRevision: string;
  inspectionStatus: string;
}

export interface OpenFactoryChangeView {
  base: string;
  head: string;
  digest: string;
  totalPaths: number;
  truncated: boolean;
  paths: Array<{
    path: string;
    status: string;
    added: number | null;
    deleted: number | null;
  }>;
}

export interface OpenFactoryRequiredGrant {
  kind:
    | 'read-checkout-objects'
    | 'map-worker'
    | 'human-gate'
    | 'create-task'
    | 'network';
  subject: string;
  text: string;
}

export interface OpenFactoryRunPreview {
  local?: OpenFactoryAgentReceipt;
  format: typeof OPEN_FACTORY_RUN_PREVIEW_FORMAT;
  approval: 'not-granted';
  status: 'ready' | 'blocked';
  project: { id: string; slug: string; name: string };
  definition: OpenFactoryDefinitionView;
  change: OpenFactoryChangeView | null;
  host: {
    name: string;
    version: string;
    stageHosts: OpenFactoryStageHostView[];
    /** The capability declaration handed to the planner, verbatim. */
    capabilities: unknown;
  };
  plan: OpenFactoryPlanView | null;
  diagnostics: OpenFactoryRunDiagnostic[];
  /** Declared automations are listed only; Station never creates them here. */
  automationDrafts: Array<{
    name: string;
    file: string;
    authoredEnabled: boolean;
    triggers: number;
    state: 'draft-not-created';
  }>;
  requiredGrants: OpenFactoryRequiredGrant[];
  planDigest: string | null;
  reviewDigest: string | null;
}

export interface OpenFactoryRunGrantView {
  id: string;
  projectId: string;
  reviewDigest: string;
  planDigest: string;
  commit: string;
  change: { base: string; head: string } | null;
  grantedBy: string;
  grantedAt: string;
  expiresAt: string;
  revokedAt: string | null;
  runId: string | null;
  requiredGrants: OpenFactoryRequiredGrant[];
}

/** What a stage attempt received and produced, as the stage host recorded it. */
export interface OpenFactoryStageOutput {
  format: typeof OPEN_FACTORY_STAGE_OUTPUT_FORMAT;
  host: { id: string; version: string };
  runsModel: boolean;
  /** Legacy field. Station cannot attest to model compliance. */
  promptFollowed: boolean;
  promptSent?: boolean;
  inference?: {
    agentId: string;
    modelId: string;
    sessionId: string;
    turnId: string;
    inputDigest: string;
    text: string;
  };
  stage: string;
  attempt: number;
  worker: string;
  received: {
    definition: { commit: string; factoryDigest: string };
    prompt: { sha256: string; bytes: number };
    workerBodySha256: string;
    declaredInputs: string | null;
    change: { base: string; head: string; digest: string } | null;
    priorOutputs: Array<{ stage: string; attempt: number; digest: string }>;
    humanResponses: Array<{
      stage: string;
      attempt: number;
      gate: string;
      answer: string;
      responder: string;
      note: string | null;
    }>;
  };
  produced: {
    kind: 'change-facts' | 'no-change-range';
    changeDigest: string | null;
    pathCount: number;
  };
}

export type OpenFactoryRunStatus =
  | 'active'
  | 'completed'
  | 'failed'
  | 'blocked'
  | 'canceled';

export interface OpenFactoryRunView {
  local?: OpenFactoryAgentReceipt;
  /** Run that established the active Project policy, if any. */
  policyRunId?: string;
  format: typeof OPEN_FACTORY_RUN_VIEW_FORMAT;
  id: string;
  revision: number;
  status: OpenFactoryRunStatus;
  project: { id: string };
  task: { id: string; createdAt: string };
  grantId: string;
  grantRevokedAt: string | null;
  launchedBy: string;
  launchedAt: string;
  updatedAt: string;
  provenance: {
    commit: string;
    root: string;
    factoryDigest: string;
    planDigest: string;
    configurationDigest: string;
    reviewDigest: string;
    specVersion: string;
    specRevision: string;
    host: { name: string; version: string };
    stageHost: { id: string; version: string };
  };
  definition: OpenFactoryDefinitionView;
  change: OpenFactoryChangeView | null;
  plan: OpenFactoryPlanView;
  cursor: {
    stage: string;
    attempt: number;
    phase: 'work' | 'evidence' | 'pause';
    index: number;
  } | null;
  /** Why the run is not moving, when it is waiting on a person. */
  pending: {
    kind: 'human-response';
    stage: string;
    attempt: number;
    gate: string;
    prompt: string;
    outputs: string;
    answers: string[];
    notesRequired: string[];
  } | null;
  /** A recheck that refused to move the run (it stays where it was). */
  attention: { code: string; message: string; at: string } | null;
  stages: Array<{
    name: string;
    attempts: Array<{
      attempt: number;
      worker: string;
      status: 'running' | 'completed' | 'failed';
      outputDigest: string | null;
      output: OpenFactoryStageOutput | null;
    }>;
  }>;
  /** The planner's append-only run history, verbatim. */
  history: Array<Record<string, unknown> & { type: string }>;
  responses: Array<{
    requestId: string;
    expectedRevision: number;
    stage: string;
    attempt: number;
    gate: string;
    answer: string;
    note: string | null;
    responder: string;
    at: string;
  }>;
  cancellation: { by: string; reason: string; at: string } | null;
  taskStatus: { state: 'synced' | 'failed'; status: string; message?: string };
}

export interface OpenFactoryRunSummary {
  id: string;
  revision: number;
  status: OpenFactoryRunStatus;
  projectId: string;
  taskId: string;
  taskCreatedAt: string;
  factoryName: string;
  commit: string;
  waitingOn: string | null;
  launchedAt: string;
  updatedAt: string;
}

// ----------------------------------------------------------------- parsers

export class InvalidOpenFactoryRunRequestError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidOpenFactoryRunRequestError';
  }
}

const TOKEN = /^[A-Za-z0-9_-]{8,128}$/;
// These names are keys in ordinary JSON maps, including after a restart.
// Assignment to __proto__ would silently discard the operator's binding.
const NAME = /^(?!__proto__$)[A-Za-z0-9_.-]{1,128}$/;
const DIGEST = /^sha256:[0-9a-f]{64}$/;
// `HEAD`, a full object id, or a plain ref name. Never an option, a range,
// a revision expression or a path with `..`.
const REVISION =
  /^(?:HEAD|[0-9a-f]{40}|[0-9a-f]{64}|(?!-)(?!.*\.\.)(?!.*[@^~:?*[\\\s])[A-Za-z0-9._/-]{1,200})$/;

function fail(message: string): never {
  throw new InvalidOpenFactoryRunRequestError(message);
}

function record(value: unknown, at: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    fail(`${at} must be an object.`);
  return value as Record<string, unknown>;
}

function onlyKeys(
  value: Record<string, unknown>,
  keys: readonly string[],
  at: string,
) {
  for (const key of Object.keys(value))
    if (!keys.includes(key)) fail(`${at}.${key} is not accepted.`);
}

function string(value: unknown, at: string, max = MAX_NAME_CHARS): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > max)
    fail(`${at} must be a non-empty string of at most ${max} characters.`);
  return value;
}

function revision(value: unknown, at: string): string {
  const text = string(value, at, 200);
  if (!REVISION.test(text))
    fail(`${at} must be HEAD, a full commit id or a plain ref name.`);
  return text;
}

function token(value: unknown, at: string): string {
  if (typeof value !== 'string' || !TOKEN.test(value))
    fail(`${at} must be 8-128 letters, digits, '-' or '_'.`);
  return value;
}

function digest(value: unknown, at: string): string {
  if (typeof value !== 'string' || !DIGEST.test(value))
    fail(`${at} must be a sha256: digest.`);
  return value;
}

function revisionNumber(value: unknown, at: string): number {
  if (!Number.isSafeInteger(value) || (value as number) < 0)
    fail(`${at} must be a non-negative integer.`);
  return value as number;
}

function gateBinding(value: unknown, at: string): OpenFactoryGateBinding {
  const input = record(value, at);
  onlyKeys(input, ['answers', 'notesRequired'], at);
  if (
    !Array.isArray(input.answers) ||
    input.answers.length === 0 ||
    input.answers.length > MAX_ANSWERS
  )
    fail(`${at}.answers must list 1-${MAX_ANSWERS} answers.`);
  const answers = input.answers.map((answer, index) =>
    string(answer, `${at}.answers[${index}]`, MAX_ANSWER_CHARS),
  );
  if (new Set(answers).size !== answers.length)
    fail(`${at}.answers must not repeat an answer.`);
  const notesRequired =
    input.notesRequired === undefined
      ? []
      : Array.isArray(input.notesRequired)
        ? input.notesRequired.map((answer, index) =>
            string(answer, `${at}.notesRequired[${index}]`, MAX_ANSWER_CHARS),
          )
        : fail(`${at}.notesRequired must be a list.`);
  for (const answer of notesRequired)
    if (!answers.includes(answer))
      fail(`${at}.notesRequired names ${answer}, which is not an answer.`);
  return {
    answers,
    ...(notesRequired.length
      ? { notesRequired: [...new Set(notesRequired)] }
      : {}),
  };
}

function previewFields(
  input: Record<string, unknown>,
): OpenFactoryRunPreviewRequest {
  const projectId = string(input.projectId, 'projectId', 200);
  const rev =
    input.revision === undefined
      ? 'HEAD'
      : revision(input.revision, 'revision');
  let change: OpenFactoryRunPreviewRequest['change'] = null;
  if (input.change !== undefined && input.change !== null) {
    const value = record(input.change, 'change');
    onlyKeys(value, ['base', 'head'], 'change');
    change = {
      base: revision(value.base, 'change.base'),
      head: revision(value.head, 'change.head'),
    };
  }
  const mappingInput = record(input.mapping, 'mapping');
  onlyKeys(mappingInput, ['workers'], 'mapping');
  const workersInput = record(mappingInput.workers, 'mapping.workers');
  const workerEntries = Object.entries(workersInput);
  if (workerEntries.length > MAX_WORKERS)
    fail(`mapping.workers maps at most ${MAX_WORKERS} workers.`);
  const workers: Record<string, string> = {};
  for (const [name, host] of workerEntries) {
    if (!NAME.test(name)) fail(`mapping.workers has an invalid worker name.`);
    workers[name] = string(host, `mapping.workers.${name}`);
  }
  const gatesInput = record(input.gates ?? {}, 'gates');
  const gates: OpenFactoryRunPreviewRequest['gates'] = {};
  let count = 0;
  for (const [stage, stageGates] of Object.entries(gatesInput)) {
    if (!NAME.test(stage)) fail('gates has an invalid stage name.');
    const byGate = record(stageGates, `gates.${stage}`);
    gates[stage] = {};
    for (const [gate, binding] of Object.entries(byGate)) {
      if (!NAME.test(gate)) fail(`gates.${stage} has an invalid gate name.`);
      if (++count > MAX_GATES) fail(`gates binds at most ${MAX_GATES} gates.`);
      (gates[stage] as Record<string, OpenFactoryGateBinding>)[gate] =
        gateBinding(binding, `gates.${stage}.${gate}`);
    }
  }
  let local: OpenFactoryLocalMapping | undefined;
  if (input.local !== undefined) {
    const choice = record(input.local, 'local');
    onlyKeys(choice, ['agentId', 'modelId', 'subject'], 'local');
    const agentId = string(choice.agentId, 'local.agentId');
    const modelId = string(choice.modelId, 'local.modelId', 256);
    try {
      assertCleanIdentity(agentId);
    } catch {
      fail('Choose a local Agent.');
    }
    if (
      !/^[a-zA-Z0-9][a-zA-Z0-9._:/-]*$/.test(modelId) ||
      /[:-]cloud$/i.test(modelId)
    )
      fail('Choose a local Agent and model.');
    local = { agentId, modelId };
    if (choice.subject !== undefined) {
      const subject = record(choice.subject, 'local.subject');
      onlyKeys(subject, ['taskId', 'requiredAnswer'], 'local.subject');
      local.subject = {
        taskId: string(subject.taskId, 'local.subject.taskId'),
        requiredAnswer: string(
          subject.requiredAnswer,
          'local.subject.requiredAnswer',
          MAX_ANSWER_CHARS,
        ),
      };
    }
  }
  return {
    projectId,
    revision: rev,
    change,
    mapping: { workers },
    gates,
    ...(local ? { local } : {}),
  };
}

const PREVIEW_KEYS = [
  'projectId',
  'revision',
  'change',
  'mapping',
  'gates',
  'local',
];

export function parseOpenFactoryPolicyRequest(value: unknown) {
  const input = record(value, 'body');
  onlyKeys(input, ['projectId', 'runId', 'expectedRunId'], 'body');
  return {
    projectId: string(input.projectId, 'projectId'),
    runId: input.runId === null ? null : string(input.runId, 'runId'),
    expectedRunId:
      input.expectedRunId === null
        ? null
        : string(input.expectedRunId, 'expectedRunId'),
  };
}

export function parseOpenFactoryRunPreviewRequest(
  value: unknown,
): OpenFactoryRunPreviewRequest {
  const input = record(value, 'body');
  onlyKeys(input, PREVIEW_KEYS, 'body');
  return previewFields(input);
}

export function parseOpenFactoryRunGrantRequest(
  value: unknown,
): OpenFactoryRunGrantRequest {
  const input = record(value, 'body');
  onlyKeys(input, [...PREVIEW_KEYS, 'reviewDigest'], 'body');
  return {
    ...previewFields(input),
    reviewDigest: digest(input.reviewDigest, 'reviewDigest'),
  };
}

export function parseOpenFactoryRunLaunchRequest(
  value: unknown,
): OpenFactoryRunLaunchRequest {
  const input = record(value, 'body');
  onlyKeys(input, ['grantId', 'reviewDigest', 'idempotencyKey'], 'body');
  return {
    grantId: token(input.grantId, 'grantId'),
    reviewDigest: digest(input.reviewDigest, 'reviewDigest'),
    idempotencyKey: token(input.idempotencyKey, 'idempotencyKey'),
  };
}

export function parseOpenFactoryRunResponseRequest(
  value: unknown,
): OpenFactoryRunResponseRequest {
  const input = record(value, 'body');
  onlyKeys(
    input,
    [
      'requestId',
      'expectedRevision',
      'stage',
      'attempt',
      'gate',
      'answer',
      'note',
    ],
    'body',
  );
  const attempt = input.attempt;
  if (!Number.isSafeInteger(attempt) || (attempt as number) < 1)
    fail('attempt must be a positive integer.');
  let note: string | null = null;
  if (input.note !== undefined && input.note !== null) {
    if (
      typeof input.note !== 'string' ||
      input.note.length > OPEN_FACTORY_RUN_NOTE_MAX_CHARS
    )
      fail(
        `note must be a string of at most ${OPEN_FACTORY_RUN_NOTE_MAX_CHARS} characters.`,
      );
    note = input.note;
  }
  return {
    requestId: token(input.requestId, 'requestId'),
    expectedRevision: revisionNumber(
      input.expectedRevision,
      'expectedRevision',
    ),
    stage: string(input.stage, 'stage'),
    attempt: attempt as number,
    gate: string(input.gate, 'gate'),
    answer: string(input.answer, 'answer', MAX_ANSWER_CHARS),
    note,
  };
}

export function parseOpenFactoryRunResumeRequest(
  value: unknown,
): OpenFactoryRunResumeRequest {
  const input = record(value, 'body');
  onlyKeys(input, ['expectedRevision'], 'body');
  return {
    expectedRevision: revisionNumber(
      input.expectedRevision,
      'expectedRevision',
    ),
  };
}

export function parseOpenFactoryRunCancelRequest(
  value: unknown,
): OpenFactoryRunCancelRequest {
  const input = record(value, 'body');
  onlyKeys(input, ['expectedRevision', 'reason'], 'body');
  const reason = string(
    input.reason,
    'reason',
    OPEN_FACTORY_RUN_REASON_MAX_CHARS,
  );
  if (reason.trim().length === 0) fail('reason must not be blank.');
  return {
    expectedRevision: revisionNumber(
      input.expectedRevision,
      'expectedRevision',
    ),
    reason,
  };
}
