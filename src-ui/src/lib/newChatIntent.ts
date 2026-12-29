import {
  AUTOPILOT_MAX_DURATION_SECONDS,
  AUTOPILOT_MIN_DURATION_SECONDS,
} from '@kontourai/station-contracts/autopilot';
import {
  type ApprovalMode,
  isApprovalMode,
} from '@kontourai/station-contracts/provider';
import type { WorkspaceIsolationMode } from '@kontourai/station-contracts/workspace-isolation';
import { isRecord } from '../utils/isRecord';
import type { NewChatModelChoice } from '../utils/modelCapabilities';

export interface StartAutopilot {
  stationKey: string;
  seconds: number;
}

export const MANAGE_FLEET_EVENT = 'station:manage-fleet';
/** Home cancels ordinary Fleet navigation when it takes the draft along
 * or needs the sender to resolve a blocker first. */
export interface FleetRequest {
  blocked?: 'starting' | 'hidden' | 'project';
}
declare global {
  interface WindowEventMap {
    [MANAGE_FLEET_EVENT]: CustomEvent<FleetRequest>;
  }
}
export const OPEN_NEW_CHAT_EVENT = 'station:open-new-chat';

/**
 * What a start composer's chips chose: the context (a project slug, or
 * `GLOBAL_CONTEXT`), the Agent, and this start's Model choice (provider and
 * runtime options included). Home's composer sends it with its start, so the
 * dock starts exactly what Home's chips showed.
 */
export interface NewChatStartSelection {
  context: string;
  agentSlug?: string;
  model?: NewChatModelChoice;
  /** The Permissions chip's pick, queued on the chat that starts. */
  approvalMode?: ApprovalMode;
  autopilot?: StartAutopilot;
  workspaceMode?: WorkspaceIsolationMode;
}

/**
 * What a held start was asked to run on, fixed when the person pressed "Sign in
 * and start" and carried unchanged from Home to the dock that starts it. Every
 * owner of the start checks it against what it sees now, and a start that no
 * longer matches is not sent: the message is kept and the person is told why.
 */
export interface NewChatStartBinding {
  /** The Station this page is connected to, as {@link stationIdentityKey} names it. */
  stationKey: string;
  /** Where the message was to run on that Station: `current` (that Station itself) or a saved Station's id. */
  station: string;
  /** The engine connection that was signed in to. */
  connectionId: string;
  /** The Agent that stands for it. */
  agentSlug: string;
  /** The account that was signed in: always the engine's default account. */
  account: 'default';
  /**
   * The credential namespace the engine's default account was read in when the
   * sign-in finished (`EngineAccount.namespace`), when the Station names one.
   */
  namespace?: string;
}

/**
 * The connected Station as one concrete value. `current` means "the Station
 * this page talks to", which is a different Station after a reconnect; this is
 * its address and the credential the page holds for it.
 */
export function stationIdentityKey(scope: {
  apiBase: string;
  authorityKey: string;
}): string {
  return JSON.stringify([scope.apiBase, scope.authorityKey]);
}

/**
 * Why the account a start was bound to is not the one chats would run on now,
 * read from a fresh answer of the engine's accounts, or `undefined` when it is:
 * the default account is signed in, chats run on it (no saved profile is
 * active), and it is still in the credential namespace it was signed in under.
 */
export function accountBindingRefusal(
  binding: NewChatStartBinding,
  accounts: {
    activeProfileRef: string | null;
    accounts: ReadonlyArray<{
      ref: string | null;
      authState: string;
      namespace?: string;
    }>;
  },
): string | undefined {
  const account = accounts.accounts.find((entry) => entry.ref === null);
  if (account?.authState !== 'authenticated')
    return 'Station could not confirm the sign-in';
  if (accounts.activeProfileRef !== null)
    return 'chats on this engine run on a saved account, not the one you signed in';
  if (
    binding.namespace !== undefined &&
    account.namespace !== binding.namespace
  )
    return 'the engine now keeps its sign-in somewhere other than where you signed in';
  return undefined;
}

/** What the owner of a start sees now, to hold against its binding. */
export interface NewChatStartObservation {
  stationKey: string;
  /** Where this start would run now, in the binding's terms. */
  station: string | undefined;
  /** The engine connection of the Agent that would be started. */
  connectionId: string | undefined;
  agentSlug: string | undefined;
}

/**
 * Why a start must not go ahead on what its owner sees, or `undefined` when it
 * matches the binding exactly. A value the owner cannot see yet is a mismatch
 * (never "probably the same").
 */
export function startBindingRefusal(
  binding: NewChatStartBinding,
  seen: NewChatStartObservation,
): string | undefined {
  if (seen.stationKey !== binding.stationKey)
    return 'this page is connected to a different Station than the one you signed in on';
  if (seen.agentSlug !== binding.agentSlug)
    return 'the Agent you signed in to is not the one this would start';
  if (seen.connectionId !== binding.connectionId)
    return 'that Agent now runs on a different connection than the one you signed in to';
  if (seen.station !== binding.station)
    return 'the message would now run on a different Station';
  return undefined;
}

/**
 * What a dock does with a bound start when it takes the request: it still takes
 * the draft (so the message is not lost) but starts it only while it is
 * connected to the Station the person signed in on and the start names the
 * bound Agent. Otherwise the start is turned into a plain draft that says why,
 * and the sender is told it was refused. Where it would run and on which
 * connection are the composer's to check, again at the start.
 */
export function admitBoundNewChatIntent(
  intent: NewChatIntent,
  dockStationKey: string | undefined,
): NewChatIntent {
  if (!intent.binding) return intent;
  const refusal = startBindingRefusal(intent.binding, {
    stationKey: dockStationKey ?? '',
    station: intent.binding.station,
    connectionId: intent.binding.connectionId,
    agentSlug: intent.selection?.agentSlug,
  });
  if (!refusal) return intent;
  intent.onBoundStart?.('refused');
  return {
    ...intent,
    startWithDefault: false,
    binding: undefined,
    onBoundStart: undefined,
    startRefusal: refusal,
  };
}

/** The setup routes an Agent row can repair through (`AgentFixRoute`). */
const NEW_CHAT_HANDOFF_ROUTES = [
  'models',
  'enable',
  'engines',
  'edit',
] as const;
export type NewChatHandoffRoute = (typeof NEW_CHAT_HANDOFF_ROUTES)[number];

/**
 * Work Home's composer cannot finish in place because it leaves the page: a
 * setup journey and visual skills run from the dock's composer, which stays
 * mounted while setup is open and returns to the draft afterwards.
 */
export type NewChatHandoff =
  | { kind: 'repair'; agentSlug: string; route: NewChatHandoffRoute }
  /** Set up a connection when there is no Agent yet to repair. */
  | { kind: 'connections' }
  | { kind: 'fleet' }
  | { kind: 'memory' }
  | { kind: 'skills' };

/** How the dock's New chat closed: a chat started, or it was dismissed. */
export type NewChatClosedOutcome = 'started' | 'dismissed';

export interface NewChatIntent {
  taskShaping?: boolean;
  /** Start at once with `selection` (or the defaults), sending the prompt. */
  startWithDefault?: boolean;
  initialPrompt?: string;
  /**
   * Put the prompt into the draft only when the draft the receiving pane
   * already has open holds nothing (no text and no attachments). A draft with
   * something in it is revealed and focused and keeps it. Decided by the pane
   * that receives the request, from its own draft.
   */
  fillOnlyIfEmpty?: boolean;
  /**
   * Called by the pane that kept its own draft instead of taking this one
   * (`fillOnlyIfEmpty` over a draft that holds something), so the sender can
   * say the text it offered was not used.
   */
  onDraftKept?: () => void;
  /**
   * Files attached with the prompt. The chat that starts stages them under its
   * own engine before its first send (a start composer cannot know what that
   * engine accepts).
   */
  initialFiles?: File[];
  selection?: NewChatStartSelection;
  /**
   * What a start held for a sign-in was bound to. A start with a binding goes
   * ahead only while the dock sees exactly that; otherwise the dock opens the
   * composer with the message and says why.
   */
  binding?: NewChatStartBinding;
  /** The binding was sent but does not parse: the start is not run. */
  bindingInvalid?: boolean;
  /**
   * Called once by whichever owner decides a start: `verified` by the
   * dock once the chat's first send has been admitted by Station; `refused` by
   * the dock or the composer when the binding did not match, or the first send
   * was refused or left unanswered before the chat started. A sender that must
   * not act on anything earlier (recording a default for new chats) acts on
   * `verified` only.
   */
  onBoundStart?: (result: 'verified' | 'refused') => void;
  /**
   * Set by the dock, never by a sender: why the dock refused to run a bound
   * start when it took the request. The composer opens with the message and
   * says this.
   */
  startRefusal?: string;
  /**
   * The intent carried a selection that did not parse. The dock opens the
   * composer with the message and says so, never a default start.
   */
  selectionInvalid?: boolean;
  /** Open the draft with the prompt and selection, then run this. */
  handoff?: NewChatHandoff;
  /**
   * How the request ended. A dismissal also hands back the dock's draft text
   * as it last read (the person may have edited it there).
   */
  onClosed?: (outcome: NewChatClosedOutcome, draft?: string) => void;
}

/**
 * Whether a request carries anything of its own (a prompt, files, choices, a
 * hand-off, a Task, a listener for how it ends). A bare request is "show me
 * New chat", which an open draft already answers without being replaced.
 */
export function newChatIntentCarriesPayload(intent?: NewChatIntent): boolean {
  if (!intent) return false;
  return Boolean(
    intent.taskShaping ||
      intent.startWithDefault ||
      intent.initialPrompt ||
      intent.initialFiles?.length ||
      intent.selection ||
      intent.selectionInvalid ||
      intent.binding ||
      intent.bindingInvalid ||
      intent.handoff ||
      intent.onClosed,
  );
}

/**
 * Dispatch a new-chat intent and report whether a dock took it. Docks call
 * `preventDefault()` on an intent they accept; with no dock listening (no
 * region holds the Chat pane) or only a project-scoped dock, nobody does,
 * and the sender must keep its draft.
 */
export function dispatchNewChatIntent(detail: NewChatIntent): boolean {
  return !window.dispatchEvent(
    new CustomEvent<NewChatIntent>(OPEN_NEW_CHAT_EVENT, {
      detail,
      cancelable: true,
    }),
  );
}

/** Frames to wait for a dock that was just shown to start listening. */
const DOCK_LISTEN_FRAMES = 90;

/**
 * Hand a draft to a dock, showing one first when none is listening: `showChat`
 * reveals the Chat page or dock, and the intent is offered again on each frame
 * until a dock takes it. Resolves `false` if the request is no longer current
 * or the frame budget expires. A background tab waits for visible frames.
 */
export function openNewChatDraft(
  intent: NewChatIntent,
  showChat: (() => void) | undefined,
  frames = DOCK_LISTEN_FRAMES,
  isCurrent = () => true,
): Promise<boolean> {
  if (!isCurrent()) return Promise.resolve(false);
  if (dispatchNewChatIntent(intent)) return Promise.resolve(true);
  showChat?.();
  return new Promise((resolve) => {
    let waited = 0;
    const retry = () => {
      if (!isCurrent()) resolve(false);
      else if (dispatchNewChatIntent(intent)) resolve(true);
      else if (++waited >= frames) resolve(false);
      else requestAnimationFrame(retry);
    };
    requestAnimationFrame(retry);
  });
}

/**
 * Whether a dock takes this intent. Home's starts, selections and hand-offs
 * belong to the ambient dock: a dock scoped to one project would run them in
 * the wrong project, so it leaves them for the ambient one.
 */
export function dockAcceptsNewChatIntent(
  intent: NewChatIntent,
  hasImmutableProjectScope: boolean,
): boolean {
  if (!hasImmutableProjectScope) return true;
  return !(
    intent.taskShaping ||
    intent.startWithDefault ||
    intent.handoff ||
    intent.selection ||
    intent.selectionInvalid ||
    intent.binding ||
    intent.bindingInvalid
  );
}

/** `undefined` when absent; `null` when present but not a non-empty string. */
function optionalString(value: unknown): string | undefined | null {
  if (value === undefined) return undefined;
  return typeof value === 'string' && value ? value : null;
}

/** A malformed selection is refused whole, never partly applied. */
export function readStartSelection(
  value: unknown,
): NewChatStartSelection | undefined {
  if (!isRecord(value)) return undefined;
  const { context, agentSlug, model, approvalMode, autopilot, workspaceMode } =
    value;
  if (
    workspaceMode !== undefined &&
    workspaceMode !== 'shared' &&
    workspaceMode !== 'worktree'
  )
    return undefined;
  let startAutopilot: StartAutopilot | undefined;
  if (autopilot !== undefined) {
    if (
      !isRecord(autopilot) ||
      typeof autopilot.stationKey !== 'string' ||
      !autopilot.stationKey ||
      typeof autopilot.seconds !== 'number' ||
      !Number.isInteger(autopilot.seconds) ||
      autopilot.seconds < AUTOPILOT_MIN_DURATION_SECONDS ||
      autopilot.seconds > AUTOPILOT_MAX_DURATION_SECONDS
    )
      return undefined;
    startAutopilot = {
      stationKey: autopilot.stationKey,
      seconds: autopilot.seconds,
    };
  }
  if (typeof context !== 'string' || !context) return undefined;
  if (approvalMode !== undefined && !isApprovalMode(approvalMode))
    return undefined;
  const slug = optionalString(agentSlug);
  if (slug === null) return undefined;
  let choice: NewChatModelChoice | undefined;
  if (model !== undefined) {
    if (!isRecord(model) || !isRecord(model.providerOptions)) return undefined;
    const modelId = optionalString(model.modelId);
    const executionAgentId = optionalString(model.executionAgentId);
    const environmentId = optionalString(model.environmentId);
    const expectedDefinitionFingerprint = optionalString(
      model.expectedDefinitionFingerprint,
    );
    const providerId = optionalString(model.providerId);
    const providerType = optionalString(model.providerType);
    if (
      modelId === null ||
      providerId === null ||
      providerType === null ||
      executionAgentId === null ||
      environmentId === null ||
      expectedDefinitionFingerprint === null
    )
      return undefined;
    choice = {
      ...(modelId ? { modelId } : {}),
      ...(executionAgentId ? { executionAgentId } : {}),
      ...(environmentId ? { environmentId } : {}),
      ...(expectedDefinitionFingerprint
        ? { expectedDefinitionFingerprint }
        : {}),
      ...(providerId ? { providerId } : {}),
      ...(providerType ? { providerType } : {}),
      providerOptions: { ...model.providerOptions },
    };
  }
  return {
    context,
    ...(slug ? { agentSlug: slug } : {}),
    ...(choice ? { model: choice } : {}),
    ...(approvalMode !== undefined ? { approvalMode } : {}),
    ...(workspaceMode ? { workspaceMode } : {}),
    ...(startAutopilot ? { autopilot: startAutopilot } : {}),
  };
}

function readBinding(value: unknown): NewChatStartBinding | undefined {
  if (!isRecord(value)) return undefined;
  const { stationKey, station, connectionId, agentSlug, account, namespace } =
    value;
  if (
    typeof stationKey !== 'string' ||
    !stationKey ||
    typeof station !== 'string' ||
    !station ||
    typeof connectionId !== 'string' ||
    !connectionId ||
    typeof agentSlug !== 'string' ||
    !agentSlug ||
    account !== 'default' ||
    (namespace !== undefined && typeof namespace !== 'string')
  )
    return undefined;
  return {
    stationKey,
    station,
    connectionId,
    agentSlug,
    account,
    ...(namespace !== undefined ? { namespace } : {}),
  };
}

function readHandoff(value: unknown): NewChatHandoff | undefined {
  if (!isRecord(value)) return undefined;
  const { kind } = value;
  if (
    kind === 'memory' ||
    kind === 'skills' ||
    kind === 'connections' ||
    kind === 'fleet'
  )
    return { kind };
  const route = NEW_CHAT_HANDOFF_ROUTES.find((entry) => entry === value.route);
  if (
    value.kind === 'repair' &&
    typeof value.agentSlug === 'string' &&
    value.agentSlug &&
    route
  )
    return { kind: 'repair', agentSlug: value.agentSlug, route };
  return undefined;
}

export function readNewChatIntent(event: Event): NewChatIntent {
  const detail: unknown =
    event instanceof CustomEvent ? event.detail : undefined;
  if (!detail || typeof detail !== 'object') return {};
  const prompt = 'initialPrompt' in detail ? detail.initialPrompt : undefined;
  const files =
    'initialFiles' in detail && Array.isArray(detail.initialFiles)
      ? detail.initialFiles.filter((file): file is File => file instanceof File)
      : [];
  const callback = 'onClosed' in detail ? detail.onClosed : undefined;
  const kept = 'onDraftKept' in detail ? detail.onDraftKept : undefined;
  const selection =
    'selection' in detail ? readStartSelection(detail.selection) : undefined;
  // A selection that was sent but does not parse is not "no selection": the
  // start it came with must not quietly run on the dock's defaults.
  const selectionInvalid = 'selection' in detail && !selection;
  const handoff = 'handoff' in detail ? readHandoff(detail.handoff) : undefined;
  const binding = 'binding' in detail ? readBinding(detail.binding) : undefined;
  // The verdict of a bound start is delivered once, to whoever decides first
  // (the dock when it accepts, the composer when it refuses): a later decision
  // of the same request never revises it.
  const rawVerdict =
    'onBoundStart' in detail && typeof detail.onBoundStart === 'function'
      ? detail.onBoundStart
      : undefined;
  let delivered = false;
  const verified = rawVerdict
    ? (result: 'verified' | 'refused') => {
        if (delivered) return;
        delivered = true;
        rawVerdict(result);
      }
    : undefined;
  const bindingInvalid = 'binding' in detail && !binding;
  return {
    startWithDefault:
      !selectionInvalid &&
      !bindingInvalid &&
      'startWithDefault' in detail &&
      detail.startWithDefault === true,
    ...('taskShaping' in detail && detail.taskShaping === true
      ? { taskShaping: true }
      : {}),
    initialPrompt: typeof prompt === 'string' ? prompt : undefined,
    ...('fillOnlyIfEmpty' in detail && detail.fillOnlyIfEmpty === true
      ? { fillOnlyIfEmpty: true }
      : {}),
    ...(typeof kept === 'function' ? { onDraftKept: () => kept() } : {}),
    ...(files.length ? { initialFiles: files } : {}),
    ...(selection ? { selection } : {}),
    ...(selectionInvalid ? { selectionInvalid: true } : {}),
    ...(binding ? { binding } : {}),
    ...(verified && !bindingInvalid
      ? {
          onBoundStart: (result: 'verified' | 'refused') => verified(result),
        }
      : {}),
    ...(bindingInvalid ? { bindingInvalid: true } : {}),
    ...(handoff ? { handoff } : {}),
    onClosed:
      typeof callback === 'function'
        ? (outcome: NewChatClosedOutcome, draft?: string) =>
            callback(outcome, draft)
        : undefined,
  };
}
