/**
 * Per-call labeling for work activities: classify a tool name into a small
 * verb taxonomy and derive a verb-first, human label for ONE call — "Read
 * app.tsx", "Ran npm run build:ui", "Searched anchor contract".
 *
 * Split out of `tool-call-groups.ts` (archive#2652 redesign) because the
 * collapsed activity ROW is eager — every settled and streaming tool call
 * renders one — while the multi-call batch summary machinery
 * (`summarizeCalls`, the plural-noun phrasing) stays inside the lazily
 * loaded `ToolCallBatch` chunk. This module is the smallest piece the eager
 * path needs; `tool-call-groups.ts` composes it.
 *
 * Labels are phrased by VERB, not by internal tool name (`Ran <command>`,
 * not `shell_exec`) — `formatToolName` (from `chat-progress.ts`, the same
 * module the streaming progress indicator uses) is the shared fallback so
 * this doesn't invent a second naming scheme.
 */
import {
  type EngineToolActivity,
  engineToolPhrase,
  externalServerLabel,
  externalToolOf,
  externalToolPhrase,
  isEngineBuiltinTool,
  type ToolPhrasePhase,
} from '@kontourai/station-contracts/engine-tool-phrases';
import {
  stationControlRefusalView,
  stationControlResult,
} from '@kontourai/station-contracts/station-control-refusal';
import {
  type StationToolPhase,
  stationToolOf,
  stationToolPhrase,
} from '@kontourai/station-contracts/station-tool-phrases';
import {
  displayLines,
  displayText,
  hiddenLinesMarker,
  truncateDisplay,
} from '@kontourai/station-shared/display-text';
import {
  formatToolName,
  isProgrammaticToolName,
} from '../../utils/chat-progress';
import { WORK_STATUS_WORDS } from '../../utils/work-status-words';
import { toolDisplayView } from './tool-display-view';

export type ToolCallKind =
  | 'read'
  | 'write'
  | 'delete'
  | 'exec'
  | 'search'
  /** #3418: one of Station's own tools, worded by its phrase. */
  | 'station'
  | 'other';

interface KindVerbs {
  /** Sentence-initial past-tense verb, e.g. "Read". */
  verb: string;
  /** Sentence-initial present-progressive verb, e.g. "Reading". */
  progressiveVerb: string;
  /** Bare-infinitive form for a call whose work is NOT known to have
   * happened, e.g. "Edit" — past tense would claim work that has not
   * happened, and the progressive would claim work in flight. Used for a
   * proposed call awaiting approval and for an unresolved one alike. */
  pendingVerb: string;
}

/** Kinds whose completed verb claims only that the call ran ("Ran npm
 * test", "Read a.ts", "Searched x") — true of a call that ran and then
 * reported an error. For a write, delete or unknown tool the completed verb
 * claims the change itself ("Edited a.ts"), which a failed call may never
 * have made. */
export const RAN_EVEN_WHEN_FAILED: ReadonlySet<ToolCallKind> = new Set([
  'exec',
  'read',
  'search',
]);

const KIND_VERBS: Record<ToolCallKind, KindVerbs> = {
  read: { verb: 'Read', progressiveVerb: 'Reading', pendingVerb: 'Read' },
  write: { verb: 'Edited', progressiveVerb: 'Editing', pendingVerb: 'Edit' },
  delete: {
    verb: 'Deleted',
    progressiveVerb: 'Deleting',
    pendingVerb: 'Delete',
  },
  exec: { verb: 'Ran', progressiveVerb: 'Running', pendingVerb: 'Run' },
  search: {
    verb: 'Searched',
    progressiveVerb: 'Searching',
    pendingVerb: 'Search',
  },
  // Only reached for a Station tool the phrase table does not word.
  station: { verb: 'Used', progressiveVerb: 'Using', pendingVerb: 'Use' },
  other: { verb: 'Used', progressiveVerb: 'Using', pendingVerb: 'Use' },
};

/**
 * How far the call has actually got — decides the verb tense.
 *
 * `'done'` is the only phase that claims the work SUCCEEDED, so it is derived
 * from an OBSERVED successful completion, never used as a fallback.
 *
 * `'failed'` is a plain failure: the tool was invoked and reported an error.
 * For a command, a read or a search the row keeps the completed tense ("Ran
 * npm test") beside its Failed badge: that verb only claims the call ran,
 * which it did. A failed write, delete or unknown tool takes the bare verb
 * ("Edit a.ts"): "Edited" would claim a change that may never have landed
 * (`callLabel`). The batch summary applies the same split per kind
 * (`summarizeCalls` in `tool-call-groups.ts`).
 *
 * Anything else that did not complete — denied by the user, blocked by
 * Station, cancelled, or started and never resolved (a replayed
 * `state: 'call'` after a reconnect) — is `'unresolved'` and takes the bare
 * infinitive: nothing observed the tool run at all.
 */
export type ToolCallPhase =
  | 'done'
  | 'running'
  | 'proposed'
  | 'failed'
  | 'unresolved';

export interface ToolCallPhaseInput {
  needsApproval?: boolean;
  error?: unknown;
  errorText?: unknown;
  result?: unknown;
  output?: unknown;
  cancelled?: unknown;
  state?: unknown;
  approvalStatus?: unknown;
  approvalDecidedBy?: unknown;
}

/**
 * Whether a tool part is still waiting on an explicit grant. One predicate
 * for the collapsed batch and the expanded row — a second copy eventually
 * disagrees about `state: 'error'` with no text, `unresolved` that still
 * carries `needsApproval`, or `result: null`.
 *
 * `runtime-event-projection.ts` stamps `state: 'awaiting-approval'` on
 * `request.opened`; matching `needsApproval` alone is not enough to claim
 * the work is only proposed.
 */
export function isToolCallAwaitingApproval(part: ToolCallPhaseInput): boolean {
  if (part.needsApproval !== true) return false;
  const { error, result } = toolDisplayView(part);
  const cancelled = part.cancelled === true || part.state === 'cancelled';
  const failed = Boolean(error) || part.state === 'error';
  const unresolved = part.state === 'unresolved';
  return !failed && !unresolved && result === undefined && !cancelled;
}

/**
 * THE rule for "this call is executing right now". The row verb, the row's
 * text highlight, the batch summary's tense and count, and the batch's live
 * child rows all read this one predicate; none restates it.
 *
 * The live stream and the history projection both require evidence for the
 * individual call before writing `state: 'running'`.
 */
export function isToolCallActive(part: ToolCallPhaseInput): boolean {
  if (part.state !== 'running') return false;
  if (part.cancelled === true) return false;
  if (part.error ?? part.errorText) return false;
  return !isToolCallAwaitingApproval(part);
}

type ToolContentPart = ToolCallPhaseInput & {
  type: string;
  activityAt?: string;
  name?: string;
  toolName?: string;
  toolKind?: unknown;
  server?: unknown;
  toolTitle?: unknown;
  args?: unknown;
  input?: unknown;
  progressMessage?: string;
};

/** Whether any tool call in `parts` is executing ({@link isToolCallActive}). */
export function hasActiveToolCall(
  parts: readonly ToolContentPart[] | undefined,
): boolean {
  return Boolean(
    parts?.some(
      (part) => part.type === 'tool-invocation' && isToolCallActive(part),
    ),
  );
}

export interface ToolProgressSummary {
  label: string;
  toolName: string;
}

function activityTimestamp(part: ToolContentPart): number {
  const timestamp = part.activityAt ? Date.parse(part.activityAt) : NaN;
  return Number.isNaN(timestamp) ? Number.NEGATIVE_INFINITY : timestamp;
}

/**
 * The streaming row's tool status: the most recently active call that
 * {@link isToolCallActive} says is executing, by its progress text or
 * "Running <tool>". A call waiting on approval or already failed is not
 * running here either, so this line and the tool rows agree.
 */
export function deriveToolProgressSummary(
  parts: readonly ToolContentPart[] | undefined,
): ToolProgressSummary | null {
  const running = (parts ?? []).filter(
    (part) => part.type === 'tool-invocation' && isToolCallActive(part),
  );
  if (running.length === 0) return null;
  const latest = running.reduce((newest, candidate) =>
    activityTimestamp(candidate) >= activityTimestamp(newest)
      ? candidate
      : newest,
  );
  const toolName = formatToolName(latest.toolName ?? latest.name);
  const progressMessage =
    typeof latest.progressMessage === 'string'
      ? latest.progressMessage.trim()
      : '';
  if (progressMessage) return { label: progressMessage, toolName };
  // The same words as the running row: "Updating the plan", "Running npm
  // test", never a bare tool name.
  const view = toolDisplayView(latest);
  const identity = {
    toolName: view.toolName,
    toolKind: latest.toolKind,
    args: view.args,
    server: latest.server,
  };
  const label = view.toolName
    ? callLabel(
        classifyToolCall(identity),
        view.toolName,
        view.args,
        'running',
        {
          server: latest.server,
          title: latest.toolTitle,
        },
      )
    : `${WORK_STATUS_WORDS.working} · ${toolName}`;
  return { label, toolName };
}

/**
 * Same derivation `ToolCallDisplay` uses for the row verb. `done` is only
 * returned when a successful completion was observed — never as the
 * leftover of "not running".
 */
export function toolCallPhase(part: ToolCallPhaseInput): ToolCallPhase {
  const error = part.error ?? part.errorText;
  const result = part.result ?? part.output;
  const cancelled = part.cancelled === true || part.state === 'cancelled';
  const failed = Boolean(error) || part.state === 'error';
  const sessionUnresolved = part.state === 'unresolved';
  const denied =
    part.approvalStatus === 'user-denied' ||
    part.approvalStatus === 'policy-denied';
  if (isToolCallAwaitingApproval(part)) return 'proposed';
  if (isToolCallActive(part)) return 'running';
  const completed =
    !failed &&
    !cancelled &&
    !denied &&
    !sessionUnresolved &&
    (part.state === 'completed' ||
      part.state === 'result' ||
      result !== undefined);
  if (completed) return 'done';
  return failed && !cancelled && !denied && !sessionUnresolved
    ? 'failed'
    : 'unresolved';
}

/**
 * How a call's outcome is worded and toned: the ONE place both are decided.
 * The collapsed row's flag and the expanded status line read these, so one
 * outcome is never two phrases. `negative` is a failure or a refusal by a
 * person, `caution` a refusal by Station's own gate, `neutral` an outcome that
 * is simply not known.
 */
export const TOOL_CALL_OUTCOME_WORDS = {
  failed: 'Failed',
  cancelled: 'Canceled',
  noResult: 'No result recorded',
  unknown: 'Outcome unknown',
  userDenied: 'User denied',
  allowed: 'Allowed',
  expired: 'Expired',
  blocked: 'Blocked by Station',
  truncated: 'Output truncated',
  success: 'Success',
} as const;

export type ToolCallOutcomeTone = 'negative' | 'caution' | 'neutral';

export interface ToolCallOutcome {
  word: (typeof TOOL_CALL_OUTCOME_WORDS)[keyof typeof TOOL_CALL_OUTCOME_WORDS];
  tone: ToolCallOutcomeTone;
  /** The person whose decision it was; a refusal then reads "Denied by …". */
  by?: string;
}

/** The words of an outcome as they are read. */
export function toolCallOutcomeText({ word, by }: ToolCallOutcome): string {
  if (!by) return word;
  return `${word === TOOL_CALL_OUTCOME_WORDS.userDenied ? 'Denied' : word} by ${by}`;
}

/**
 * The flags a call's row shows beside its label, in order. A completed or
 * running call has none of its own: its verb is its outcome. One a person
 * allowed says so, and one nobody decided in time says that instead of
 * Canceled, so a chat opened later shows what became of a request, and by whom
 * where Station recorded it. More than one can apply
 * (a cancelled call that was also denied), and each says one thing.
 */
export function toolCallOutcomes(
  part: ToolCallPhaseInput & { outputTruncated?: boolean },
): ToolCallOutcome[] {
  const error = part.error ?? part.errorText;
  const failed = Boolean(error) || part.state === 'error';
  const cancelled = part.cancelled === true || part.state === 'cancelled';
  const sessionUnresolved = part.state === 'unresolved';
  const userDenied = part.approvalStatus === 'user-denied';
  const policyDenied = part.approvalStatus === 'policy-denied';
  const expired = part.approvalStatus === 'expired';
  const by =
    typeof part.approvalDecidedBy === 'string' && part.approvalDecidedBy
      ? { by: part.approvalDecidedBy }
      : {};
  const outcomes: ToolCallOutcome[] = [];
  if (failed && !userDenied && !policyDenied)
    outcomes.push({ word: TOOL_CALL_OUTCOME_WORDS.failed, tone: 'negative' });
  if (cancelled && !failed && !expired)
    outcomes.push({ word: TOOL_CALL_OUTCOME_WORDS.cancelled, tone: 'neutral' });
  // Reported by the engine (the session ended with the call open), or only
  // noticed (a call that started and never ended): one phrase for both.
  // A call a person or Station refused is not "no result": the refusal is
  // its outcome, whether the engine then closed it open, failed or not at all.
  const noResult =
    !userDenied &&
    !policyDenied &&
    !expired &&
    ((sessionUnresolved && !failed && !cancelled) ||
      (toolCallPhase(part) === 'unresolved' &&
        !failed &&
        !cancelled &&
        !sessionUnresolved));
  if (noResult)
    outcomes.push({
      word:
        part.state === 'outcome-unknown'
          ? TOOL_CALL_OUTCOME_WORDS.unknown
          : TOOL_CALL_OUTCOME_WORDS.noResult,
      tone: 'neutral',
    });
  if (userDenied)
    outcomes.push({
      word: TOOL_CALL_OUTCOME_WORDS.userDenied,
      tone: 'negative',
      ...by,
    });
  if (part.approvalStatus === 'user-approved')
    outcomes.push({
      word: TOOL_CALL_OUTCOME_WORDS.allowed,
      tone: 'neutral',
      ...by,
    });
  if (expired)
    outcomes.push({ word: TOOL_CALL_OUTCOME_WORDS.expired, tone: 'neutral' });
  if (policyDenied)
    outcomes.push({ word: TOOL_CALL_OUTCOME_WORDS.blocked, tone: 'caution' });
  if (part.outputTruncated === true)
    outcomes.push({ word: TOOL_CALL_OUTCOME_WORDS.truncated, tone: 'caution' });
  return outcomes;
}

/**
 * Whether a batch containing this call must not claim flight or completion.
 * Proposed, session-unresolved, denied, and cancelled suppress the live
 * headline. A plain failure does not — its `failedCount` badge is the
 * disclosure, and a running sibling should still headline.
 */
export function isToolCallBatchPending(part: ToolCallPhaseInput): boolean {
  if (isToolCallAwaitingApproval(part)) return true;
  if (part.state === 'unresolved') return true;
  if (
    part.approvalStatus === 'user-denied' ||
    part.approvalStatus === 'policy-denied'
  ) {
    return true;
  }
  return part.cancelled === true || part.state === 'cancelled';
}

const READ_TOKENS = new Set(['read', 'cat', 'view', 'list', 'ls']);
/** Calls that change or move a file without deleting it. */
const WRITE_TOKENS = new Set([
  'write',
  'edit',
  'patch',
  'move',
  'mv',
  'rename',
  'copy',
  'cp',
  'mkdir',
  'touch',
  'append',
  'insert',
  'replace',
  'overwrite',
  'chmod',
  'chown',
]);
/** Calls that destroy something. Labelled "Deleting", never as a read. */
const DELETE_TOKENS = new Set([
  'delete',
  'remove',
  'rm',
  'rmdir',
  'unlink',
  'erase',
  'trash',
  'destroy',
  'purge',
]);
const EXEC_TOKENS = new Set([
  'bash',
  'shell',
  'exec',
  'run',
  'execute',
  'command',
]);
const SEARCH_TOKENS = new Set(['search', 'grep', 'find', 'glob', 'query']);
/** Words that reverse or abandon a deletion (`undo_delete`,
 * `restore_from_trash`): the name mentions a delete that does not happen. */
const DELETE_NEGATIONS = new Set([
  'undo',
  'undelete',
  'restore',
  'recover',
  'cancel',
  'revert',
  'untrash',
]);
/** Things whose "removal" edits content rather than deleting a file
 * (`remove_background` on an image). No honest verb is known, so these stay
 * neutral. */
const NON_DELETION_OBJECTS = new Set([
  'background',
  'watermark',
  'noise',
  'whitespace',
  'duplicates',
]);
/** A leading listing verb keeps the call a read when what it lists is
 * only NAMED by a delete word (`list_trash`, `list_deleted_items`) — but
 * never over a real delete or write verb (`list_and_delete`, `ls_rm`). */
const LEADING_READ_TOKENS = new Set(['list', 'ls']);
/** Delete-class words that are also nouns for a place things go. Only a
 * noun as the listing verb's direct object (`list_trash`, `ls_trash_items`);
 * anywhere else it is the verb (`list_and_trash`). */
const DELETE_NOUNS = new Set(['trash']);

function tokenize(value: string): string[] {
  return value
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

/** MCP tool calls are often named `server/tool` or `mcp__server__tool` —
 * classify on the tool half. */
function baseToolName(toolName: string): string {
  const tail = toolName.slice(toolName.lastIndexOf('/') + 1);
  if (!tail.startsWith('mcp__')) return tail;
  const scopeIndex = tail.lastIndexOf('__');
  return scopeIndex > 3 ? tail.slice(scopeIndex + 2) : tail;
}

export function classifyToolName(toolName: string | undefined): ToolCallKind {
  if (!toolName?.trim()) return 'other';
  // Whole words only (`readme_remove` is a delete, not a read), and the
  // destructive classes first: a name with both a read and a write word
  // shown as a read is the unsafe direction.
  const tokens = tokenize(baseToolName(toolName));
  if (
    LEADING_READ_TOKENS.has(tokens[0] ?? '') &&
    !tokens.some(
      (t, index) =>
        (DELETE_TOKENS.has(t) && !(index === 1 && DELETE_NOUNS.has(t))) ||
        WRITE_TOKENS.has(t),
    )
  ) {
    return 'read';
  }
  if (tokens.some((t) => DELETE_TOKENS.has(t))) {
    if (tokens.some((t) => NON_DELETION_OBJECTS.has(t))) return 'other';
    if (!tokens.some((t) => DELETE_NEGATIONS.has(t))) return 'delete';
  }
  if (tokens.some((t) => WRITE_TOKENS.has(t))) return 'write';
  if (tokens.some((t) => READ_TOKENS.has(t))) return 'read';
  if (tokens.some((t) => EXEC_TOKENS.has(t))) return 'exec';
  if (tokens.some((t) => SEARCH_TOKENS.has(t))) return 'search';
  return 'other';
}

/**
 * The engine's own category (ACP `ToolKind`) in this row taxonomy. `fetch`,
 * `think` and `switch_mode` have no verb of their own here and stay `other`.
 */
const ENGINE_KIND: Readonly<Record<string, ToolCallKind>> = {
  read: 'read',
  edit: 'write',
  delete: 'delete',
  move: 'write',
  search: 'search',
  execute: 'exec',
  fetch: 'other',
  think: 'other',
  switch_mode: 'other',
  other: 'other',
};

function stringField(args: Record<string, unknown>, keys: string[]) {
  for (const key of keys) {
    const value = args[key];
    if (typeof value === 'string' && value.trim()) return value;
  }
  return undefined;
}

/** The argument names the engines use for the one file a call acts on. */
const FILE_PATH_KEYS = [
  'file_path',
  'path',
  'Path',
  'filePath',
  'filepath',
  'notebook_path',
  'filename',
];

function filePathArgument(args: Record<string, unknown>): string | undefined {
  return stringField(args, FILE_PATH_KEYS);
}

const MAX_TARGET_LENGTH = 60;

/** Every label target is untrusted engine or model text. It is shown in
 * its `displayText` form (shared with the approval toast and inbox preview):
 * bidi controls removed, so it cannot reorder what the row shows ("Trojan
 * source"); control characters turned into spaces; one line. Only the label
 * changes; the call's arguments, and the details view that shows them, keep
 * the raw text. */
function safeName(value: string): string {
  return displayText(value);
}

/** The shown name of one file: its sanitised basename. */
function fileName(path: string): string {
  return safeName(basename(safeName(path)));
}

function listTarget(first: string, count: number): string {
  const name = fileName(first);
  return count > 1 ? `${name} +${count - 1} more` : name;
}

/** A `paths` entry that looks like a file: it has a directory separator or
 * a file extension. `doc-1` or `github` is an id, not a file. */
function isPathLike(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const name = safeName(value);
  return /[/\\]/.test(name) || /^[^\s/\\]+\.[A-Za-z0-9]{1,10}$/.test(name);
}

/** Each end of a move gets half the room, so a long source cannot push the
 * destination out of the collapsed row. */
const MOVE_END_LENGTH = Math.floor(MAX_TARGET_LENGTH / 2) - 2;

const PATCH_ENVELOPE = '*** Begin Patch';
const PATCH_FILE_HEADER = /^\*\*\* (?:Add|Update|Delete) File: (.+)$/gm;

/** A patch body: OpenCode's `patch {patchText}`, or Codex's `apply_patch`
 * envelope in `input`/`patch`. */
function patchBody(a: Record<string, unknown>): string | undefined {
  if (typeof a.patchText === 'string' && a.patchText.trim()) {
    return a.patchText;
  }
  for (const key of ['input', 'patch']) {
    const value = a[key];
    if (
      typeof value === 'string' &&
      value.trimStart().startsWith(PATCH_ENVELOPE)
    ) {
      return value;
    }
  }
  return undefined;
}

/**
 * What a file call acts on, for its row: a file path, a patch's change list
 * (`apply_patch {changes:[{path}]}`, the Codex shape), several `paths`, a
 * `source`/`destination` pair, or a patch body's file headers.
 *
 * `undefined` means the call names no target at all. Then a read/write/
 * delete word in the tool's name says nothing about FILES — `delete_agent
 * {slug}` deletes an agent — so the row must not claim a file and must not
 * repeat the verb in front of the name. `null` means a target exists but has
 * no short name (a patch body with no file headers); the tool's name is shown.
 *
 * A raw STRING argument (an ACP engine's unstringified pass-through, see
 * archive#3559) counts as a target and is shown as its first line. It is not
 * known to be a file: `read_url 'https://…'` reads "Read https://…" and is
 * counted as a file in a batch. That predates #3364 and is left as is.
 */
function fileCallTarget(args: unknown): string | null | undefined {
  if (typeof args === 'string') {
    const line = safeName(firstLine(args));
    return line ? withHiddenLines(truncate(line), args) : undefined;
  }
  if (!args || typeof args !== 'object' || Array.isArray(args)) {
    return undefined;
  }
  const a = args as Record<string, unknown>;
  const single = filePathArgument(a);
  if (single && fileName(single)) return fileName(single);
  if (Array.isArray(a.changes) && a.changes.length > 0) {
    const first = a.changes[0];
    const path =
      first && typeof first === 'object'
        ? stringField(first as Record<string, unknown>, [
            'path',
            'file_path',
            'filePath',
          ])
        : undefined;
    if (path && fileName(path)) return listTarget(path, a.changes.length);
  }
  if (Array.isArray(a.paths)) {
    // One path-like entry says these are files; then every named entry is
    // one (`['Makefile', 'src/a.ts']` is two files).
    if (a.paths.some(isPathLike)) {
      const paths = a.paths.filter(
        (p): p is string => typeof p === 'string' && Boolean(fileName(p)),
      );
      if (paths.length > 0) return listTarget(paths[0]!, paths.length);
    }
  }
  // A move or copy names both ends. A `source` alone is as often an id
  // (`delete_agent {source: 'github'}`) as a file, so it is no target.
  const source = stringField(a, ['source']);
  const destination = stringField(a, ['destination']);
  if (source && destination && fileName(source) && fileName(destination)) {
    return `${truncate(fileName(source), MOVE_END_LENGTH)} → ${truncate(
      fileName(destination),
      MOVE_END_LENGTH,
    )}`;
  }
  const patch = patchBody(a);
  if (patch !== undefined) {
    const files = [...patch.matchAll(PATCH_FILE_HEADER)]
      .map((m) => m[1]!)
      .filter((name) => fileName(name));
    return files.length > 0 ? listTarget(files[0]!, files.length) : null;
  }
  return undefined;
}

function hasCallTarget(args: unknown): boolean {
  return fileCallTarget(args) !== undefined;
}

/**
 * Classify by the arguments' SHAPE, for a call whose name is display text.
 * The field names are the ones the engines actually send: OpenCode's shell
 * tool `{command, description}`, its file tools `{filePath, ...}` with
 * `content`/`oldString`/`newString` for a write, `{pattern, path}` for
 * grep/glob.
 */
function hasCommandArgument(args: unknown): boolean {
  if (!args || typeof args !== 'object' || Array.isArray(args)) return false;
  const a = args as Record<string, unknown>;
  const command = a.command ?? a.cmd ?? a.cmdline ?? a.CommandLine;
  return (
    (typeof command === 'string' && command.trim().length > 0) ||
    (Array.isArray(command) && command.length > 0)
  );
}

function classifyToolArgs(args: unknown): ToolCallKind {
  if (!args || typeof args !== 'object' || Array.isArray(args)) return 'other';
  const a = args as Record<string, unknown>;
  if (hasCommandArgument(a)) return 'exec';
  const path = filePathArgument(a);
  if (
    path &&
    ['content', 'oldString', 'newString', 'old_string', 'new_string', 'patch']
      .map((key) => a[key])
      .some((value) => typeof value === 'string')
  )
    return 'write';
  if (stringField(a, ['pattern', 'query', 'glob'])) return 'search';
  // A path alone does not say what the call does to it (`delete_file
  // {path}` has the same shape as a read), so the kind stays neutral and the
  // label names the tool and its target.
  return 'other';
}

export interface ToolCallIdentity {
  toolName?: string;
  toolKind?: unknown;
  args?: unknown;
  /** The MCP server, when the engine reports it apart from a bare name. */
  server?: unknown;
}

/** The Station tool a call is, by its name and the engine's server field. */
function stationToolOfCall(call: { toolName?: unknown; server?: unknown }) {
  return stationToolOf(
    typeof call.toolName === 'string' ? call.toolName : undefined,
    typeof call.server === 'string' ? call.server : undefined,
  );
}

/**
 * The row kind for one call, most authoritative evidence first:
 *
 * 1. a command argument: whatever the call is called, if it carries a
 *    command it runs one, and the row must say so and show it — a `read`
 *    kind on `bash {command: 'rm -rf ~'}` must never read "Read bash";
 * 2. the engine's own specific `toolKind` (ACP engines report one per call);
 * 3. a tool NAME — any single token, including dotted or colon-scoped MCP
 *    names (`fs.write_file`, `filesystem:edit_file`, `shell.exec`) — by its
 *    words; a write shown as a read on an approval card is the unsafe
 *    direction, so these keep name classification;
 * 4. the shape of the arguments, when the name says nothing or is display
 *    text with spaces (an ACP title: a command line).
 *
 * Titles with spaces never go through step 3: tokenizing `cd /tmp && gh api …
 * > gsd.mjs` guessed a read in one render and a search in another.
 */
export function classifyToolCall(call: ToolCallIdentity): ToolCallKind {
  // #3418: Station tools first, so `terminal_run` (#3994) reads "Asked to
  // run …", never "Ran …".
  if (stationToolOfCall(call)) return 'station';
  if (hasCommandArgument(call.args)) return 'exec';
  // An engine built-in whose name a generic verb reads as jargon (TodoWrite,
  // update_plan, WebFetch, Skill, ToolSearch) is worded by its phrase.
  if (isEngineBuiltinTool(call.toolName, call.server)) return 'other';
  const engineKind =
    typeof call.toolKind === 'string' &&
    Object.hasOwn(ENGINE_KIND, call.toolKind)
      ? ENGINE_KIND[call.toolKind]
      : undefined;
  if (engineKind && call.toolKind !== 'other') return engineKind;
  const name = call.toolName?.trim();
  if (name && !/\s/.test(name)) {
    const byName = classifyToolName(name);
    if (byName === 'read' || byName === 'write' || byName === 'delete') {
      // A file verb with no file: the name ("Used delete agent") says what
      // happened, and the batch counts a tool, never a file.
      return hasCallTarget(call.args) ? byName : 'other';
    }
    if (byName !== 'other') return byName;
  }
  return engineKind ?? classifyToolArgs(call.args);
}

/** Every displayed target passes through here: sanitised (`displayText`)
 * and cut by code point, so an emoji at the cut is never split into a lone
 * surrogate. */
function truncate(value: string, max = MAX_TARGET_LENGTH): string {
  return truncateDisplay(displayText(value), max);
}

function basename(path: string): string {
  const segments = path.split(/[/\\]+/).filter(Boolean);
  return segments.length > 0 ? segments[segments.length - 1] : path;
}

/** The first line that shows anything, split the way every approval
 * surface splits (`displayLines`: LF, CR, CRLF, U+2028, U+2029). */
function firstLine(value: string): string {
  return displayLines(value)[0] ?? '';
}

/**
 * A row that shows only the first line of a multi-line value says how many
 * it does not show: "Run echo a (+1 line)". Without it, `echo a` followed by
 * `rm -rf /` read as a harmless `echo a` on an approval card.
 */
function withHiddenLines(shown: string, value: string): string {
  const marker = hiddenLinesMarker(displayLines(value).length - 1);
  return marker ? `${shown} ${marker}` : shown;
}

/** An argv array as the one string a label shows: its elements joined by a
 * space, as before #3382. */
function argvText(command: readonly unknown[]): string {
  return command.map(String).join(' ');
}

/** One leading `NAME=value ` whose value is a plain literal: no `$`,
 * backtick, quote, parenthesis, or other shell expansion. */
const LITERAL_ENV_ASSIGNMENT =
  /^([A-Za-z_][A-Za-z0-9_]*)=([A-Za-z0-9_@%+,.:/-]*)\s+/;

/**
 * The only variables a collapsed row may drop: ones that change how output
 * looks or how much is logged, never what runs, what it loads, where it
 * connects or which credentials it uses. An allow-list, not a deny-list —
 * the set of variables that change what a command does (`LD_PRELOAD`,
 * `JAVA_TOOL_OPTIONS`, `npm_config_script_shell`, `EDITOR`, `HTTPS_PROXY`,
 * `KUBECONFIG`, …) is open-ended, so anything not named here stays visible.
 */
const INERT_ENV =
  /^(?:CI|FORCE_COLOR|NO_COLOR|CLICOLOR|CLICOLOR_FORCE|NODE_ENV|DEBUG|VERBOSE|LANG|LANGUAGE|LC_[A-Z]+|TZ|TERM|COLUMNS|LINES|RUST_LOG|RUST_BACKTRACE|PYTHONUNBUFFERED|PYTHONDONTWRITEBYTECODE|STATION_DOCS_[A-Z0-9_]+)$/;

/**
 * The collapsed row's form of a shell command: its first line, and how many
 * more it has ("(+1 line)", `withHiddenLines`). For a call
 * that already ran, leading environment assignments are dropped so the
 * command itself is what fits (`STATION_DOCS_FRESHNESS=scoped npm run
 * docs:check` → `npm run docs:check`) — but only when every one of them is a
 * plain literal of an inert variable (`INERT_ENV`); anything else keeps the whole
 * line. A call awaiting approval is never trimmed: what the user is asked to
 * allow is the whole command. The expanded row prints it verbatim.
 */
function commandTarget(command: string, trimEnv: boolean): string {
  // #4266: a call that already ran leads with what it ran. The shell wrapper
  // an engine puts around every command (`/bin/bash -lc '…'`) says nothing,
  // and an interpreter fed a heredoc is named with its script's size. What a
  // user is asked to allow keeps the whole command (see above).
  if (trimEnv) {
    const inner = unwrapShellCommand(command) ?? command;
    const script = heredocScriptTarget(inner);
    if (script) return script;
    if (inner !== command) return commandTarget(inner, trimEnv);
  }
  return withHiddenLines(firstLineTarget(command, trimEnv), command);
}

// Codex rollouts can store the source of an exec tool call as its argument.
// Recognize literal shell calls in that source without interpreting the script.
const CODE_MODE_SHELL_CALL =
  /(?<![\w$.])tools\.exec_command\s*\(\s*\{\s*(?:cmd|"cmd"|'cmd')\s*:\s*("(?:\\.|[^"\\\r\n])*"|'[^'\\\r\n]*'|`[^`\\]*`)\s*(?=[,}])|\/\/[^\r\n]*|\/\*[\s\S]*?\*\/|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`/g;

function codeModeCommandTarget(source: string): string | undefined {
  const commands: string[] = [];
  for (const [, literal] of source.matchAll(CODE_MODE_SHELL_CALL)) {
    if (!literal) continue;
    let command: string;
    if (literal.startsWith('"')) {
      try {
        command = JSON.parse(literal);
      } catch {
        continue;
      }
    } else {
      if (literal.startsWith('`') && literal.includes('${')) continue;
      command = literal.slice(1, -1);
    }
    if (command.trim()) commands.push(command);
  }
  const [first, ...rest] = commands;
  if (!first) return undefined;
  const target = commandTarget(first, true);
  if (!rest.length) return target;
  return `${target} (+${rest.length} ${rest.length === 1 ? 'command' : 'commands'})`;
}

const SHELL_PROGRAM = /^(?:\S*\/)?(?:bash|sh|zsh|dash)$/;
/** The flag right before the script: `-c`, `-lc`. */
const SHELL_SCRIPT_FLAG = /^-[a-zA-Z]*c[a-zA-Z]*$/;
const SHELL_FLAG = /^-[a-zA-Z]+$/;

/**
 * One shell word from the start of `text` (single quotes, double quotes,
 * backslash escapes, concatenated) and what follows it. Undefined when a
 * quote is not closed.
 */
function readShellWord(
  text: string,
): { word: string; rest: string } | undefined {
  let word = '';
  let index = 0;
  while (index < text.length && !/\s/.test(text[index]!)) {
    const char = text[index]!;
    if (char === "'") {
      const end = text.indexOf("'", index + 1);
      if (end < 0) return undefined;
      word += text.slice(index + 1, end);
      index = end + 1;
    } else if (char === '"') {
      index += 1;
      while (text[index] !== '"') {
        if (index >= text.length) return undefined;
        const next = text[index + 1] ?? '';
        if (text[index] === '\\' && '"\\$`\n'.includes(next) && next) {
          if (next !== '\n') word += next;
          index += 2;
        } else {
          word += text[index];
          index += 1;
        }
      }
      index += 1;
    } else if (char === '\\') {
      if (index + 1 >= text.length) return undefined;
      word += text[index + 1];
      index += 2;
    } else {
      word += char;
      index += 1;
    }
  }
  return { word, rest: text.slice(index) };
}

/**
 * The script inside `bash|sh|zsh -lc '<script>'` when the command is exactly
 * that: the wrapper, its flags, and one script word with nothing after it.
 * Anything else is undefined and shown as written.
 */
function unwrapShellCommand(command: string): string | undefined {
  let rest = command.trim();
  const words: string[] = [];
  while (rest) {
    const read = readShellWord(rest);
    if (!read) return undefined;
    words.push(read.word);
    rest = read.rest.trimStart();
    if (words.length === 1 && !SHELL_PROGRAM.test(read.word)) return undefined;
    if (words.length > 1 && !SHELL_FLAG.test(read.word)) return undefined;
    if (words.length > 1 && SHELL_SCRIPT_FLAG.test(read.word)) break;
  }
  if (!rest || words.length < 2) return undefined;
  const script = readShellWord(rest);
  if (!script || script.rest.trim() || !script.word.trim()) return undefined;
  return script.word;
}

/** The script of an argv shell wrapper (`['/bin/bash', '-lc', '<script>']`). */
function unwrapShellArgv(command: readonly unknown[]): string | undefined {
  const words = command.map(String);
  const flags = words.slice(1, -1);
  const script = words[words.length - 1] ?? '';
  return words.length >= 3 &&
    SHELL_PROGRAM.test(words[0]!) &&
    flags.every((flag) => SHELL_FLAG.test(flag)) &&
    SHELL_SCRIPT_FLAG.test(flags[flags.length - 1]!) &&
    script.trim()
    ? script
    : undefined;
}

const HEREDOC_INTERPRETER =
  /^((?:\S*\/)?(?:python[0-9.]*|node|deno|bun|ruby|perl|php|bash|sh|zsh))(?:\s+-)?\s*<<(-?)\s*(['"]?)([A-Za-z_][A-Za-z0-9_]*)\3\s*$/;

/**
 * "python3 script (8 lines)" for an interpreter fed one heredoc and nothing
 * else: the first line names the program and the body is the script.
 */
function heredocScriptTarget(command: string): string | undefined {
  const lines = displayLines(command.trim());
  const match = HEREDOC_INTERPRETER.exec(lines[0]?.trim() ?? '');
  if (!match) return undefined;
  const terminator = match[4]!;
  const end = lines.findIndex(
    (line, index) =>
      index > 0 && (match[2] ? line.replace(/^\t+/, '') : line) === terminator,
  );
  if (end < 0 || lines.slice(end + 1).some((line) => line.trim()))
    return undefined;
  const count = end - 1;
  return `${truncate(basename(match[1]!))} script (${count} ${count === 1 ? 'line' : 'lines'})`;
}

/**
 * What the engine says a command does (Claude's Bash `description`), the
 * label of a call that is not awaiting approval. The expanded row still
 * prints the command verbatim.
 */
function commandDescription(args: unknown): string | undefined {
  if (!args || typeof args !== 'object' || Array.isArray(args))
    return undefined;
  const description = (args as Record<string, unknown>).description;
  if (typeof description !== 'string') return undefined;
  const line = firstLine(description).trim();
  return line ? truncate(line) : undefined;
}

function firstLineTarget(command: string, trimEnv: boolean): string {
  const line = firstLine(command).trim();
  if (!trimEnv) return truncate(line);
  let rest = line;
  for (;;) {
    const match = LITERAL_ENV_ASSIGNMENT.exec(rest);
    if (!match) break;
    if (!INERT_ENV.test(match[1]!)) return truncate(line);
    rest = rest.slice(match[0].length);
  }
  // Something still looks like an assignment: it was not a plain literal
  // (`FOO=$(rm -rf /) ls`), so nothing is trimmed.
  if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(rest)) return truncate(line);
  return truncate(rest || line);
}

/** A concise, human target for one call — "app.tsx" for a Read, a truncated
 * command for a Bash/shell_exec call. Falls back to the change list on
 * patch-style edits that carry no top-level path. A raw STRING argument (an
 * ACP engine's unstringified pass-through — see archive#3559) is shown as
 * its truncated first line rather than dropped, so a shell command stays
 * visible in the collapsed row on that path too. */
function extractTarget(
  kind: ToolCallKind,
  args: unknown,
  trimEnv: boolean,
): string | null {
  if (typeof args === 'string') {
    if (!args.trim()) return null;
    return kind === 'exec'
      ? commandTarget(args, trimEnv)
      : withHiddenLines(truncate(safeName(firstLine(args))), args);
  }
  if (!args || typeof args !== 'object') return null;
  const a = args as Record<string, unknown>;

  if (kind === 'read' || kind === 'write' || kind === 'delete') {
    return fileCallTarget(a) ?? null;
  }

  if (kind === 'exec') {
    const command = a.command ?? a.cmd ?? a.cmdline ?? a.CommandLine;
    if (typeof command === 'string' && command.trim()) {
      return commandTarget(command, trimEnv);
    }
    if (Array.isArray(command) && command.length > 0) {
      // An argv array (`['bash', '-c', 'echo a\nrm -rf /']`) can carry a
      // multi-line script in one element, so it gets the same first line and
      // line count. Never env-trimmed: in an argv, `FOO=1` is the program.
      // A shell wrapper's script is a command line again.
      const script = trimEnv ? unwrapShellArgv(command) : undefined;
      if (script) return commandTarget(script, trimEnv);
      return commandTarget(argvText(command), false);
    }
    return null;
  }

  if (kind === 'search') {
    const query = a.pattern ?? a.query ?? a.search;
    if (typeof query === 'string' && query.trim()) {
      return truncate(query);
    }
    return null;
  }

  // An unrecognised tool: its path is the target, its name says what it did.
  const pathValue = filePathArgument(a);
  return pathValue && fileName(pathValue) ? fileName(pathValue) : null;
}

/**
 * A running call's label split into its verb and target ("Running" and
 * "npm run build"), when the label is exactly the two; undefined otherwise
 * (no target, or a label that names the tool too). A live row whose pulse
 * already says it is running can show the target alone.
 */
/**
 * A command label led by the engine's own description ("Show system
 * information · uname -a"), split so a row can show the command quieter than
 * the description. `undefined` for any other label. The text is unchanged:
 * the description and the command still both show (#4266).
 */
export function describedCommandParts(
  kind: ToolCallKind,
  args: unknown,
  label: string,
): { description: string; command: string } | undefined {
  if (kind !== 'exec') return undefined;
  const description = commandDescription(args);
  const lead = description ? `${description} · ` : '';
  return description && label.startsWith(lead) && label.length > lead.length
    ? { description, command: label.slice(lead.length) }
    : undefined;
}

export function runningCallLabelParts(
  kind: ToolCallKind,
  args: unknown,
  label: string,
): { verb: string; target: string } | undefined {
  // A Station phrase is not a verb and a target.
  if (kind === 'station') return undefined;
  const target = extractTarget(kind, args, true);
  const verb = KIND_VERBS[kind].progressiveVerb;
  return target && label === `${verb} ${target}` ? { verb, target } : undefined;
}

/** What a Station call's phrase may read beyond the call itself (#3418). */
export interface StationCallNaming {
  error?: unknown;
  result?: unknown;
  refusal?: unknown;
  /** The MCP server, when the engine reports it apart from a bare name. */
  server?: unknown;
  /** The engine's own display name for the tool (`MessagePart.toolTitle`),
   * used for another server's tool whose name has no known verb. */
  title?: unknown;
  /** A Session's title by its id, when the reader knows it. */
  sessionTitle?: (sessionId: string) => string | undefined;
}

/** Only an observed success takes the past tense; anything unsettled is bare. */
const STATION_PHASE: Record<ToolCallPhase, StationToolPhase> = {
  done: 'done',
  running: 'running',
  proposed: 'pending',
  failed: 'pending',
  unresolved: 'pending',
};

/** e.g. "Read app.tsx" (done), "Running npm run build:ui" (in flight),
 * "Edit approved.txt" (proposed, awaiting approval), "Edit config.json"
 * (unresolved — denied, cancelled, or never resolved), "Ran npm test" /
 * "Edit config.json" (failed: completed verb only for non-mutating kinds). */
export function callLabel(
  kind: ToolCallKind,
  toolName: string,
  args: unknown,
  phase: ToolCallPhase | boolean,
  station?: StationCallNaming,
): string {
  const cfg = KIND_VERBS[kind];
  // Boolean form kept for the batch classifier's in-progress flag.
  const resolved: ToolCallPhase =
    typeof phase === 'boolean' ? (phase ? 'running' : 'done') : phase;
  if (kind === 'station') {
    const tool = stationToolOfCall({ toolName, server: station?.server });
    if (tool?.server === 'station-control') {
      if (tool.tool === 'list_conversations' && resolved === 'done') {
        const body = stationControlResult(station?.result);
        if (
          body &&
          typeof body === 'object' &&
          'success' in body &&
          body.success === true &&
          'data' in body &&
          Array.isArray(body.data) &&
          body.data.every((row) => typeof row?.id === 'string')
        ) {
          const count = body.data.length;
          return `Checked ${count} ${count === 1 ? 'chat' : 'chats'}`;
        }
      }
      if (
        tool.tool === 'read_conversation' &&
        (resolved === 'failed' || resolved === 'done')
      ) {
        const refusal =
          stationControlRefusalView(station?.refusal) ??
          stationControlRefusalView(stationControlResult(station?.error)) ??
          stationControlRefusalView(stationControlResult(station?.result));
        if (refusal?.code === 'conversation_out_of_scope')
          return 'Read access needed';
      }
    }
    const phrase =
      tool &&
      stationToolPhrase(tool.tool, STATION_PHASE[resolved], {
        args,
        ...(station?.sessionTitle
          ? { sessionTitle: station.sessionTitle }
          : {}),
      });
    if (phrase) return phrase;
  }
  const verb =
    resolved === 'running'
      ? cfg.progressiveVerb
      : resolved === 'proposed' ||
          resolved === 'unresolved' ||
          (resolved === 'failed' && !RAN_EVEN_WHEN_FAILED.has(kind))
        ? cfg.pendingVerb
        : cfg.verb;
  if (kind === 'other') {
    // The same three forms as the verb above, so a failed or proposed call
    // never reads as done.
    const phrasePhase: ToolPhrasePhase =
      verb === cfg.progressiveVerb
        ? 'running'
        : verb === cfg.pendingVerb
          ? 'pending'
          : 'done';
    const server = station?.server;
    const builtin = engineToolPhrase(toolName, phrasePhase, { args, server });
    if (builtin) return builtin.text;
    const external = externalToolOf(toolName, server);
    if (external)
      return externalToolPhrase(external, phrasePhase, args, {
        title: station?.title,
      });
  }
  // What a user is asked to allow is shown whole (see `commandTarget`).
  const trimEnv = resolved !== 'proposed';
  const codeModeTarget =
    kind === 'exec' &&
    trimEnv &&
    baseToolName(toolName) === 'exec' &&
    typeof args === 'string'
      ? codeModeCommandTarget(args)
      : undefined;
  const target = codeModeTarget ?? extractTarget(kind, args, trimEnv);
  // #4266: the engine's own description of a command leads, as written (it
  // is already a verb phrase), and the command follows it on the same line:
  // a terse description ("Gate") still shows what ran.
  const description =
    kind === 'exec' && trimEnv ? commandDescription(args) : undefined;
  if (description) return target ? `${description} · ${target}` : description;
  if (target && kind === 'other') {
    // No verb is known, so the tool's own name carries it: "Used delete
    // file on secret.txt", never a guessed "Read secret.txt". Display text
    // (an ACP title) already names its target and is shown as written below.
    if (isProgrammaticToolName(toolName)) {
      return `${verb} ${formatToolName(toolName)} on ${target}`;
    }
  } else if (target) {
    return `${verb} ${target}`;
  }
  // No argument named a target, so the name is the target. Display text (an
  // ACP title: the command line, the path) is shown as the engine wrote it,
  // env-trimmed for a command exactly like an argument would be.
  if (toolName.trim() && !isProgrammaticToolName(toolName)) {
    // A multi-line name keeps the same first line and count as a command.
    return `${verb} ${
      kind === 'exec'
        ? commandTarget(toolName, trimEnv)
        : withHiddenLines(truncate(firstLine(toolName)), toolName)
    }`;
  }
  return `${verb} ${formatToolName(toolName)}`;
}

/**
 * The other MCP server a call belongs to, as a person would name it
 * ("GitHub"), for the chip beside its row. Station's own tools and engine
 * built-ins have none.
 */
export function toolCallServerLabel(
  toolName: string | undefined,
  server?: unknown,
  /** The engine's own name for the server (`MessagePart.toolServerTitle`). */
  serverTitle?: unknown,
): string | undefined {
  const external = externalToolOf(toolName, server);
  if (!external) return undefined;
  const title = typeof serverTitle === 'string' ? displayText(serverTitle) : '';
  return title
    ? truncateDisplay(title, 32)
    : externalServerLabel(external.server);
}

/** What an engine built-in call does ("plan", "web-fetch"), if it is one. */
export function engineToolActivityOf(
  toolName: string | undefined,
  server?: unknown,
  /** The call's arguments: some built-ins are worded only for some calls
   * (an `http_request` that reads, not one that deletes). */
  args?: unknown,
): EngineToolActivity | undefined {
  return engineToolPhrase(toolName, 'done', { server, args })?.activity;
}
