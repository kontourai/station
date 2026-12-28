/**
 * #2377 slice C2a: dispatch is scoped at the dispatch ROUTE, the top of the
 * dispatch hop (the constraint recorded on the issue). A route handler runs
 * its later hops (SSH connect, a peer credential, Agent and Connection
 * reads) as Station's own server code, which the central guard lets through
 * whoever triggered the dispatch; so the scope is decided here, after the
 * route knows what the request aims at and before anything runs.
 *
 * Only a station-control tool call with a verified caller is decided: the
 * operator's UI, paired devices and Station's own server code keep their
 * own rules, and a caller-less internal request never reaches a dispatch
 * route (the guard refuses it). The rule is the one C1's steer and adopt
 * use (`stationControlScopeRefusal`).
 */
import { createHash } from 'node:crypto';
import {
  agentId,
  isStationAgentIdentity,
  STATION_AGENT_ID,
} from '@kontourai/station-contracts/agent-identity';
import { agentAvailableInProject } from '@kontourai/station-contracts/project-reference-integrity';
import type { Context } from 'hono';
import type {
  StationControlDispatchScope,
  StationControlDispatchTargetRef,
  StationControlProjectAction,
} from '../../runtime/mcp/station-control-dispatch-scope.js';
import {
  isPrincipalScopedAgentRequest,
  stationControlRequestAuthority,
} from '../../security/station-control-request-authority.js';
import type {
  DefaultToolsTargetAsk,
  DefaultToolsTargetOutcome,
} from '../../services/orchestration/default-tools-target-approval.js';
import {
  type DispatchCwdAdmission,
  DispatchCwdRefusedError,
} from '../../services/orchestration/dispatch-cwd-admission.js';
import {
  type StationControlPolicyCaller,
  type StationControlRefusal,
  stationControlAgentUnavailableRefusal,
  stationControlOutOfScopeRefusal,
  stationControlOwnTaskRoute,
  stationControlRefusal,
  stationControlRefusalBody,
  stationControlScopeRefusal,
} from '../../tools/station-control-policy.js';
import { callerActsForRecordedOwner } from '../../tools/station-control-shared.js';

/** A reference to what the request aims at, given the caller's owner. */
export type DispatchTargetFor = (
  ownerId: string | undefined,
) => StationControlDispatchTargetRef | undefined;

/**
 * The scope decision for one request: `refused` with the typed 403 when a
 * station-control caller aims outside its scope. Otherwise, for a caller
 * whose new session names a folder, `canonicalCwd` is the canonical path the
 * check decided on; the route dispatches that resolved path rather than the
 * original alias, and the session records it.
 *
 * #2873: for a new session and a caller the rule constrains, `spawn` is the
 * same decision, runnable again where the engine is spawned
 * ({@link dispatchCwdAdmission}). The route hands it to the dispatch.
 *
 * Missing scope refuses non-operator callers. A bound operator remains subject
 * to the route's ordinary authorization. Non-station-control requests are not
 * decided here.
 */
export function scopeDispatch(
  c: Context,
  scope: StationControlDispatchScope | undefined,
  targetFor: DispatchTargetFor,
  /** The Project action the owner needs. */
  action: StationControlProjectAction = 'execute',
):
  | { readonly refused: Response }
  | { readonly canonicalCwd?: string; readonly spawn?: DispatchCwdAdmission } {
  const authority = stationControlRequestAuthority(c.req.raw);
  if (authority?.kind !== 'caller') return {};
  const caller = authority.caller;
  const ref = targetFor(
    callerActsForRecordedOwner(caller.principal)
      ? caller.principal.id
      : undefined,
  );
  // #4511: the own-Task grant reaches only its own Session, and only on a
  // route the policy table marks as touching nothing but that Session's Task.
  if (
    caller.ownTaskId &&
    !caller.principal &&
    ref?.kind === 'thread' &&
    ref.threadId === caller.sessionId &&
    !ref.remote &&
    stationControlOwnTaskRoute(c.req.method, c.req.path)
  )
    return {};
  const target = ref ? scope?.target(ref, action) : undefined;
  const refusal = stationControlScopeRefusal(caller, target);
  if (refusal)
    return { refused: c.json(stationControlRefusalBody(refusal), 403) };
  const canonicalCwd = target?.canonicalCwd;
  // A caller the rule refuses nothing (a bound operator) has no scope to
  // hold at the spawn either. #6067: a chat's default tools are the
  // exception. Their folder is decided again at the spawn on either
  // credential, because the person may have approved exactly that folder.
  const constrained =
    stationControlScopeRefusal(caller, undefined) !== undefined ||
    caller.defaultSet === true;
  return {
    ...(canonicalCwd !== undefined ? { canonicalCwd } : {}),
    ...(scope && ref?.kind === 'new' && constrained
      ? {
          spawn: dispatchCwdAdmission(caller, scope, ref, action, canonicalCwd),
        }
      : {}),
  };
}

/**
 * #2873: the scope decision of {@link scopeDispatch}, run again for the
 * directory a new session's engine is about to start in. Between the route's
 * check and the spawn the folder is only a string, so it is decided again
 * with the same rule and the same canonical comparison:
 *
 * - a folder the caller named must still resolve to the canonical path the
 *   route decided on (a component swapped for a symlink resolves elsewhere),
 *   and that path must still be in scope (a Project's folder may have
 *   changed);
 * - a session with no directory of its own starts in its engine
 *   connection's default (an ACP connection's `config.cwd`): the scope is
 *   then that directory's, whatever the request named.
 *
 * A folder that resolves elsewhere is a folder Station cannot read: the
 * rule's own refusal for an unreadable scope.
 */
function dispatchCwdAdmission(
  caller: StationControlPolicyCaller,
  scope: StationControlDispatchScope,
  ref: Extract<StationControlDispatchTargetRef, { kind: 'new' }>,
  action: StationControlProjectAction,
  admitted: string | undefined,
): DispatchCwdAdmission {
  return {
    recheck(directory, origin) {
      const probe: typeof ref =
        origin === 'connection' && directory !== undefined
          ? {
              kind: 'new',
              ownerId: ref.ownerId,
              remote: ref.remote,
              directory,
            }
          : directory !== undefined || admitted !== undefined
            ? { ...ref, directory: directory ?? admitted }
            : ref;
      const again = scope.target(probe, action);
      const moved =
        origin === 'session' &&
        admitted !== undefined &&
        again?.canonicalCwd !== admitted;
      const refusal = stationControlScopeRefusal(
        caller,
        again && moved
          ? { ...again, scope: { kind: 'unreadable' }, ownerHoldsAction: false }
          : again,
      );
      if (refusal)
        throw new DispatchCwdRefusedError(refusal.message, refusal.code);
      return directory !== undefined && probe !== ref
        ? again?.canonicalCwd
        : undefined;
    },
  };
}

/**
 * #2873: the 403 for a dispatch the spawn-side scope check refused. The
 * refusal crosses the dispatch as an error carrying its station-control
 * code; the body is that code's fixed copy, never the error's own text (so
 * an out-of-scope refusal here carries the code's general copy, not a
 * reason). Only a station-control caller's request is answered this way.
 */
export function dispatchCwdRefusalFor(
  c: Context,
  error: unknown,
): Response | undefined {
  if (stationControlRequestAuthority(c.req.raw)?.kind !== 'caller')
    return undefined;
  const code =
    typeof error === 'object' && error !== null
      ? (error as { code?: unknown }).code
      : undefined;
  if (
    code !== 'station_control_role_required' &&
    code !== 'station_control_assurance_insufficient' &&
    code !== 'station_control_out_of_scope'
  )
    return undefined;
  return c.json(stationControlRefusalBody(stationControlRefusal(code)), 403);
}

/** {@link scopeDispatch} where the route has no folder to dispatch. */
export function refuseOutOfScopeDispatch(
  c: Context,
  scope: StationControlDispatchScope | undefined,
  targetFor: DispatchTargetFor,
  action: StationControlProjectAction = 'execute',
): Response | undefined {
  const decided = scopeDispatch(c, scope, targetFor, action);
  return 'refused' in decided ? decided.refused : undefined;
}

/**
 * #2377 slice C2a (decision 3): another Station needs a bound operator. For
 * the routes that read or steer a task on a saved Environment
 * (`environmentId`), the same verdict the scope rule gives a remote target,
 * before the route resolves the Environment as Station's own server code.
 */
export function refuseRemoteForStationControlCaller(
  c: Context,
  remote: boolean,
): Response | undefined {
  if (!remote) return undefined;
  const authority = stationControlRequestAuthority(c.req.raw);
  if (authority?.kind !== 'caller') return undefined;
  const caller = authority.caller;
  const refusal = stationControlScopeRefusal(caller, {
    ...(callerActsForRecordedOwner(caller.principal)
      ? { ownerId: caller.principal.id }
      : {}),
    scope: { kind: 'global' },
    host: false,
    remote: true,
  });
  return refusal ? c.json(stationControlRefusalBody(refusal), 403) : undefined;
}

/**
 * #6067 second review, finding 3: a chat's default tools read nothing on
 * another Station. Listing a saved Environment's targets, or reading a task
 * there (`environmentId`), connects to that Station as the operator and may
 * reconnect a saved SSH one, with nobody asked. Refused for a default-set
 * caller on either credential, before the route resolves the Environment;
 * a bound operator's own reach ({@link refuseRemoteForStationControlCaller})
 * is not the default tools'. Starting work there is a separate decision
 * ({@link decideDefaultSetStart}), which asks the person.
 */
export function refuseRemoteForDefaultSetCaller(
  c: Context,
  remote: boolean,
): Response | undefined {
  if (!remote) return undefined;
  const authority = stationControlRequestAuthority(c.req.raw);
  if (authority?.kind !== 'caller' || authority.caller.defaultSet !== true)
    return undefined;
  return c.json(
    stationControlRefusalBody(
      stationControlOutOfScopeRefusal('default-tools-own-project'),
    ),
    403,
  );
}

/**
 * #2377 slice C3b (owner decision 2026-10-03): the `modelOptions` keys that
 * choose an approval posture. `approvalMode` is Station's posture; `mode` is
 * an ACP session mode (`bypassPermissions`, `full-access` and the like);
 * `permissionMode` is Claude's raw permission mode; `autoMode` toggles
 * Claude's auto-approval classifier. Refused whatever their value: Station
 * does not rank postures, so even a stricter one is not accepted from an
 * agent.
 */
export const POSTURE_OPTION_KEYS = [
  'approvalMode',
  'mode',
  'permissionMode',
  'autoMode',
] as const;

/** A body field that may carry a posture, by its path in the request body. */
export interface PostureCarrier {
  readonly path: string;
  readonly value: unknown;
  /** `pick`: the field itself is a posture; `options`: a `modelOptions` bag. */
  readonly kind: 'pick' | 'options';
}

/** The posture fields a request body carries, by path. */
function carriedPostureFields(carriers: readonly PostureCarrier[]): string[] {
  const fields: string[] = [];
  for (const carrier of carriers) {
    if (carrier.value === undefined) continue;
    if (carrier.kind === 'pick') {
      fields.push(carrier.path);
      continue;
    }
    if (!carrier.value || typeof carrier.value !== 'object') continue;
    for (const key of POSTURE_OPTION_KEYS)
      if (Object.hasOwn(carrier.value, key))
        fields.push(`${carrier.path}.${key}`);
  }
  return fields;
}

/**
 * #2377 slice C3b: a station-control caller that is not a bound operator
 * may not choose the approval posture of a session it starts or continues.
 * A request that carries one is refused (never clamped). Without an approval
 * mode, the Session uses the conversation's recorded mode, else (a new
 * delegated Session) the delegating chat's level, else the Agent's saved
 * default, else this Station's default. Bound operators, the operator's UI, paired
 * devices and Station's own server code are not decided here.
 */
export function refuseCarriedPosture(
  c: Context,
  carriers: readonly PostureCarrier[],
): Response | undefined {
  if (!isPrincipalScopedAgentRequest(c.req.raw)) return undefined;
  if (carriedPostureFields(carriers).length === 0) return undefined;
  return c.json(
    stationControlRefusalBody(
      stationControlRefusal('station_control_posture_not_allowed'),
    ),
    403,
  );
}

/**
 * The workspace a station-control caller dispatches: its `cwd` replaced by
 * the canonical path the scope check decided on, when there is one.
 */
export function withCanonicalCwd<
  T extends { readonly workspace?: { readonly kind: string } },
>(target: T, canonicalCwd: string | undefined): T {
  const workspace = target.workspace;
  if (
    canonicalCwd === undefined ||
    !workspace ||
    (workspace.kind !== 'directory' && workspace.kind !== 'project')
  )
    return target;
  return { ...target, workspace: { ...workspace, cwd: canonicalCwd } };
}

/** Whether an environment reference names another Station. */
export function namesAnotherStation(
  environment: { readonly kind: string } | undefined,
): boolean {
  return environment !== undefined && environment.kind !== 'current';
}

/**
 * #6067: what the default-tools decision and the Agent availability rule
 * read about Agents and Projects, and how the person is asked. Composed by
 * the runtime from Station's own records; nothing here is read from a
 * request.
 */
export interface DelegationTargetDirectory {
  /** An Agent's name and owning Project; `undefined` when there is none. */
  agent(
    slug: string,
  ): Promise<{ readonly name: string; readonly project?: string } | undefined>;
  /** A Project by its id or slug; `undefined` when Station has none. */
  project(ref: { readonly id?: string; readonly slug?: string }):
    | {
        readonly slug: string;
        readonly name: string;
        /** `ProjectConfig.agents`: absent admits every global Agent. */
        readonly agents?: readonly string[];
      }
    | undefined;
  /**
   * The approval the calling session's own Agent sets for an orchestration
   * tool (the reserved server id `station-orchestration` in its
   * `tools.askBeforeUse` and `tools.autoApprove`). Absent: no setting.
   */
  orchestrationApproval(
    sessionId: string,
    toolName: DefaultToolsTargetAsk['toolName'],
  ): Promise<'ask' | 'always' | undefined>;
  /** Put the question on the calling chat and wait for the person. */
  confirm(
    sessionId: string,
    ask: DefaultToolsTargetAsk,
    signal?: AbortSignal,
  ): Promise<DefaultToolsTargetOutcome>;
}

/** A verified Station Control caller, as the request authority names it. */
type DefaultSetCaller = Extract<
  NonNullable<ReturnType<typeof stationControlRequestAuthority>>,
  { kind: 'caller' }
>['caller'];

/** What a dispatch body says about where a new session would run. */
interface NewTargetFacts {
  readonly projectSlug?: string;
  readonly directory?: string;
  readonly remote: boolean;
}

/** The Agent slugs a dispatch target names: the Agent and any override. */
function namedTargetAgents(agent: unknown): string[] {
  const named =
    typeof agent === 'string'
      ? [agent]
      : agent && typeof agent === 'object'
        ? [
            (agent as { agent?: unknown }).agent,
            (agent as { executionAgent?: unknown }).executionAgent,
          ]
        : [];
  return named.filter(
    (slug): slug is string => typeof slug === 'string' && slug.length > 0,
  );
}

const clipName = (text: string, max = 32) =>
  text.length > max ? `${text.slice(0, Math.max(1, max - 1))}…` : text;

/** A path cut in the middle, keeping more of its end (the folder itself). */
const clipPath = (path: string, max: number) => {
  const room = Math.max(8, max);
  if (path.length <= room) return path;
  const head = Math.floor((room - 1) * 0.4);
  return `${path.slice(0, head)}…${path.slice(path.length - (room - 1 - head))}`;
};

/** The longest question the request card shows whole. */
const TARGET_TITLE_MAX = 100;

/**
 * The question the person is asked, in their nouns; at most 100 characters.
 * It names the thing itself: the Agent, the Project, a folder by its full
 * path (cut in the middle when long) and, for a copy, the chat being copied
 * by its title. Another Station is named only as that: the route has no
 * saved Environment's name to show.
 */
function defaultToolsTargetTitle(
  toolName: DefaultToolsTargetAsk['toolName'],
  agentName: string,
  where: {
    readonly project?: string;
    readonly folder?: string;
    readonly remote?: boolean;
  },
  /**
   * `fork_conversation`: the chat being copied, by its title. One with no
   * title is "this chat" only when it is the calling chat itself.
   */
  copied?: { readonly title?: string; readonly own?: boolean },
): string {
  const agent = clipName(agentName);
  const source = copied?.title?.replace(/\s+/g, ' ').trim();
  const head =
    toolName !== 'fork_conversation'
      ? 'Start work with '
      : source
        ? 'Copy "'
        : copied && copied.own !== true
          ? 'Copy another chat to '
          : 'Copy this chat to ';
  const joint = toolName === 'fork_conversation' && source ? '" to ' : '';
  const lead = where.remote
    ? ' on another Station'
    : where.project
      ? ` in ${clipName(where.project)}`
      : where.folder
        ? ' in the folder '
        : '';
  const fixed = head.length + joint.length + agent.length + lead.length + 1;
  // The chat's title gives way to the folder; both are cut to what is left.
  const folder =
    !where.remote && !where.project && where.folder
      ? clipPath(where.folder, TARGET_TITLE_MAX - fixed - (joint ? 12 : 0))
      : '';
  const title = joint
    ? clipName(source!, TARGET_TITLE_MAX - fixed - folder.length)
    : '';
  return `${head}${title}${joint}${agent}${lead}${folder}?`;
}

/** The start of a task's prompt, as one line, for the question's detail. */
function promptExcerpt(prompt: string | undefined): string | undefined {
  const line = prompt?.replace(/\s+/g, ' ').trim();
  if (!line) return undefined;
  return line.length > 280 ? `${line.slice(0, 279)}…` : line;
}

/** What a chat's default tools ask to start: the request the rule reads. */
export interface DefaultSetStartRequest {
  readonly toolName: DefaultToolsTargetAsk['toolName'];
  readonly agent?: unknown;
  readonly facts: NewTargetFacts;
  /** The target is a plain folder (`workspace.kind === 'directory'`). */
  readonly directoryWorkspace?: boolean;
  /** What names a remote target, for the approval's key. */
  readonly remoteKey?: string;
  /**
   * `delegate_task`: the task the Agent is handed. One approval covers this
   * text and no other, and its start is quoted beside the question.
   */
  readonly prompt?: string;
  /**
   * `fork_conversation`: the chat being copied. One approval covers this
   * chat and no other; a chat outside the caller's own Project is "outside"
   * as a target outside it is.
   */
  readonly source?: {
    readonly conversationId: string;
    readonly title?: string;
  };
}

/** {@link decideDefaultSetStart} before it is a response. */
type DefaultSetStartVerdict =
  | undefined
  | { readonly refusal: StationControlRefusal }
  | { readonly confirm: DefaultToolsTargetAsk };

/**
 * The outcome of {@link decideDefaultSetStart}: nothing to decide, a refusal,
 * or a question the person must approve before the call may proceed.
 */
export type DefaultSetStartDecision =
  | undefined
  | { readonly refused: Response }
  | { readonly confirm: DefaultToolsTargetAsk };

/**
 * #6067: what a chat's default tools (`StationControlCaller.defaultSet`) may
 * start without the person. ACCESS decides what is possible: the scope rule
 * ({@link scopeDispatch}, which runs as well) and the owner's own Project
 * permissions. CONFIRMATION decides what happens without the person, because
 * the chat may be acting on text it read rather than on what its person
 * asked:
 *
 * - **Inside the chat's own Project and folder** nothing is asked, unless the
 *   chat's Agent sets the orchestration tools to ask first.
 * - **Outside** ("outside" is what the scope rule refuses a caller that is
 *   not bound: another Project, the global space from a Project, another
 *   Station, a Session that runs unconfined; and, for a chat with no Project,
 *   any folder but the one the chat itself runs in) the person is asked on
 *   the chat, naming the Agent and the target. This holds only for an
 *   in-process (`bound`) credential, whose owner's access the scope rule
 *   reads; an engine that holds a header token stays in its own scope and is
 *   refused, with or without approval. A target the owner may not use is
 *   refused outright and nothing is asked.
 * - **The reserved Station Agent** resolves with the whole Station Control
 *   server. It is a target only where a Project's Agent list names it, and
 *   then only after the person approves, in the chat's own Project too.
 *
 * No approval mode, standing grant, Autopilot grant or "Run without asking"
 * is read here. `undefined` for any other caller.
 */
export async function decideDefaultSetStart(
  c: Context,
  scope: StationControlDispatchScope | undefined,
  request: DefaultSetStartRequest,
  directory: DelegationTargetDirectory | undefined,
): Promise<DefaultSetStartDecision> {
  const authority = stationControlRequestAuthority(c.req.raw);
  if (authority?.kind !== 'caller') return undefined;
  const verdict = await defaultSetStartVerdict(
    authority.caller,
    scope,
    request,
    directory,
  );
  return verdict && 'refusal' in verdict
    ? { refused: c.json(stationControlRefusalBody(verdict.refusal), 403) }
    : verdict;
}

/** {@link decideDefaultSetStart} for a caller, with no request to answer. */
async function defaultSetStartVerdict(
  caller: DefaultSetCaller,
  scope: StationControlDispatchScope | undefined,
  request: DefaultSetStartRequest,
  directory: DelegationTargetDirectory | undefined,
): Promise<DefaultSetStartVerdict> {
  if (caller.defaultSet !== true) return undefined;
  const refuse = (refusal: StationControlRefusal) => ({ refusal });
  const agents = namedTargetAgents(request.agent);
  const namesStationAgent = agents.some((slug) => isStationAgentIdentity(slug));
  const ownerId = callerActsForRecordedOwner(caller.principal)
    ? caller.principal.id
    : undefined;
  if (!ownerId)
    return namesStationAgent
      ? refuse(stationControlOutOfScopeRefusal('default-tools-agent'))
      : undefined;
  const resolved = scope?.target({ kind: 'new', ownerId, ...request.facts });
  // The scope rule's own answer for a caller that is not bound: its own
  // Project (or the global space), this Station, nothing unconfined.
  const unbound = { ...caller, assurance: 'delegated-custody' as const };
  let outside = stationControlScopeRefusal(unbound, resolved) !== undefined;
  if (!outside && request.directoryWorkspace) {
    const canonical = (path: string | undefined) =>
      path
        ? scope?.target({
            kind: 'new',
            ownerId,
            directory: path,
            remote: false,
          })?.canonicalCwd
        : undefined;
    const own = canonical(scope?.ownDirectory?.(caller.sessionId));
    outside = !own || own !== resolved?.canonicalCwd;
  }
  // A copy takes a chat's content somewhere: a chat that is not in the
  // caller's own Project is outside too, wherever the copy lands. A chat
  // Station cannot place counts as outside.
  if (!outside && request.source)
    outside =
      stationControlScopeRefusal(
        unbound,
        scope?.target(
          {
            kind: 'conversation',
            conversationId: request.source.conversationId,
            remote: false,
          },
          'view',
        ),
      ) !== undefined;
  const project =
    !request.facts.remote && resolved?.scope.kind === 'project'
      ? directory?.project({
          id: resolved.scope.id,
          ...(request.facts.projectSlug !== undefined
            ? { slug: request.facts.projectSlug }
            : {}),
        })
      : undefined;
  if (namesStationAgent && project?.agents?.includes(STATION_AGENT_ID) !== true)
    return refuse(stationControlOutOfScopeRefusal('default-tools-agent'));
  if (outside) {
    if (caller.assurance !== 'bound')
      return refuse(
        stationControlOutOfScopeRefusal('default-tools-own-project'),
      );
    // The owner's own access, as the scope rule reads it for a credential
    // that stayed inside Station. A bound operator is admitted by that rule
    // before it reads the target, so the target's own facts are read here.
    const access = stationControlScopeRefusal(caller, resolved);
    if (access) return refuse(access);
    if (!resolved || resolved.scope.kind === 'unreadable')
      return refuse(stationControlOutOfScopeRefusal('target-unavailable'));
    if (resolved.ownerHoldsAction === false)
      return refuse(stationControlRefusal('station_control_role_required'));
  }
  let asks = outside || namesStationAgent;
  if (!asks) {
    try {
      asks =
        (await directory?.orchestrationApproval(
          caller.sessionId,
          request.toolName,
        )) === 'ask';
    } catch {
      // An Agent whose setting cannot be read asks.
      asks = true;
    }
  }
  if (!asks) return undefined;
  if (!directory)
    return refuse(
      stationControlOutOfScopeRefusal('default-tools-approval-unavailable'),
    );
  const first = agents[0];
  let agentName = first ?? 'an Agent';
  if (first) {
    try {
      agentName = (await directory.agent(first))?.name ?? first;
    } catch {
      agentName = first;
    }
  }
  // A folder is named only when the request named one: a target with no
  // Project and no folder is the global space, which has no name to show.
  const folder =
    request.facts.directory !== undefined
      ? (resolved?.canonicalCwd ?? request.facts.directory)
      : undefined;
  const where = request.facts.remote
    ? { remote: true }
    : project
      ? { project: project.name }
      : folder
        ? { folder }
        : {};
  const description = promptExcerpt(request.prompt);
  return {
    confirm: {
      toolName: request.toolName,
      title: defaultToolsTargetTitle(
        request.toolName,
        agentName,
        where,
        request.source && {
          ...(request.source.title !== undefined
            ? { title: request.source.title }
            : {}),
          own:
            request.source.conversationId ===
            (caller.conversationId ?? caller.sessionId),
        },
      ),
      ...(description ? { description } : {}),
      // One approval is for one call: the tool, the Agent, the target, the
      // exact text handed over and, for a copy, the chat copied. A later
      // call that differs in any of them asks again.
      key: JSON.stringify([
        request.toolName,
        agents,
        request.facts.remote
          ? `remote:${request.remoteKey ?? ''}`
          : resolved?.scope.kind === 'project'
            ? `project:${resolved.scope.id}`
            : `folder:${folder ?? ''}`,
        createHash('sha256')
          .update(request.prompt ?? '')
          .digest('hex'),
        request.source?.conversationId ?? null,
      ]),
    },
  };
}

/**
 * #6067: put a {@link decideDefaultSetStart} question to the person and
 * answer the call: `undefined` once they approved, else the refusal the
 * agent relays. While nobody has answered, the question stays on the chat
 * and the call is refused as waiting; the same call succeeds after approval.
 */
export async function confirmDefaultSetStart(
  c: Context,
  decision: DefaultSetStartDecision,
  directory: DelegationTargetDirectory | undefined,
): Promise<Response | undefined> {
  if (!decision || !('confirm' in decision)) return undefined;
  const authority = stationControlRequestAuthority(c.req.raw);
  let outcome: DefaultToolsTargetOutcome = 'unavailable';
  if (authority?.kind === 'caller' && directory) {
    try {
      outcome = await directory.confirm(
        authority.caller.sessionId,
        decision.confirm,
        c.req.raw.signal,
      );
    } catch {
      outcome = 'unavailable';
    }
  }
  if (outcome === 'approved') return undefined;
  return c.json(
    stationControlRefusalBody(
      stationControlOutOfScopeRefusal(
        outcome === 'declined'
          ? 'default-tools-declined'
          : outcome === 'waiting'
            ? 'default-tools-needs-approval'
            : 'default-tools-approval-unavailable',
      ),
    ),
    403,
  );
}

/**
 * What a re-run of the default-tools rules found, compared with the decision
 * the route made first: `undefined` when nothing changed. The rules are the
 * start decision ({@link decideDefaultSetStart}) and Agent availability
 * ({@link refuseUnavailableTargetAgent}). Any difference refuses: a refusal
 * that was not there, or a question other than the one the person answered
 * (the Project, the folder, the Agent's own setting or the Agent list moved).
 */
async function defaultSetStartChange(
  caller: DefaultSetCaller,
  scope: StationControlDispatchScope | undefined,
  request: DefaultSetStartRequest,
  directory: DelegationTargetDirectory | undefined,
  decided: DefaultSetStartDecision,
): Promise<StationControlRefusal | undefined> {
  if (caller.defaultSet !== true) return undefined;
  const changed = stationControlOutOfScopeRefusal('default-tools-changed');
  let again: DefaultSetStartVerdict;
  try {
    again = await defaultSetStartVerdict(caller, scope, request, directory);
  } catch {
    return changed;
  }
  if (again && 'refusal' in again) return again.refusal;
  const before =
    decided && 'confirm' in decided ? decided.confirm.key : undefined;
  if (again?.confirm.key !== before) return changed;
  try {
    return await unavailableTargetAgentRefusal(
      caller,
      scope,
      request.agent,
      request.facts,
      directory,
    );
  } catch {
    return changed;
  }
}

/**
 * #6067 second review, finding 4: the default-tools rules, run again after
 * the person answered. The wait for an answer can be long, and the owner's
 * access, the Project's Agent list or the chat's own Agent setting may have
 * changed in it. `undefined` when the call may still proceed as decided.
 */
export async function recheckDefaultSetStart(
  c: Context,
  scope: StationControlDispatchScope | undefined,
  request: DefaultSetStartRequest,
  directory: DelegationTargetDirectory | undefined,
  decided: DefaultSetStartDecision,
): Promise<Response | undefined> {
  const authority = stationControlRequestAuthority(c.req.raw);
  if (authority?.kind !== 'caller') return undefined;
  const refusal = await defaultSetStartChange(
    authority.caller,
    scope,
    request,
    directory,
    decided,
  );
  return refusal ? c.json(stationControlRefusalBody(refusal), 403) : undefined;
}

/**
 * #6067: the spawn-side half for a chat's default tools. The folder check
 * of `spawn` runs as it does for any constrained caller; beside it the
 * default-tools rules are decided once more where the engine is spawned
 * (`DispatchCwdAdmission.confirmStart`), and a start they no longer admit
 * is refused there. Any other caller's admission is returned as it came.
 */
export function withDefaultSetSpawnRecheck(
  c: Context,
  scope: StationControlDispatchScope | undefined,
  request: DefaultSetStartRequest,
  directory: DelegationTargetDirectory | undefined,
  decided: DefaultSetStartDecision,
  spawn: DispatchCwdAdmission | undefined,
): DispatchCwdAdmission | undefined {
  const authority = stationControlRequestAuthority(c.req.raw);
  if (authority?.kind !== 'caller' || authority.caller.defaultSet !== true)
    return spawn;
  const caller = authority.caller;
  // A default-set caller with no folder admission has nothing the spawn can
  // hold it to, so its start is not one this may let through.
  const unheld = stationControlOutOfScopeRefusal('target-unavailable');
  return {
    recheck(directoryAtSpawn, origin) {
      if (!spawn)
        throw new DispatchCwdRefusedError(unheld.message, unheld.code);
      return spawn.recheck(directoryAtSpawn, origin);
    },
    async confirmStart() {
      const refusal = await defaultSetStartChange(
        caller,
        scope,
        request,
        directory,
        decided,
      );
      if (refusal)
        throw new DispatchCwdRefusedError(refusal.message, refusal.code);
    },
  };
}

/**
 * #6067: the Agent a chat's default tools name for a new task must be
 * available where the task runs, by the rule Station uses for a conversation
 * fork or move (`agentAvailableInProject`): the Project owns the Agent, or
 * the Agent is global and the Project's Agent list admits it (an absent list
 * admits every global Agent). Outside a Project only a global Agent is
 * available.
 *
 * Only a default-set caller (`StationControlCaller.defaultSet`, the marker
 * every default-tools rule reads) is decided. The Station Agent, a
 * coordinator and every other Station Control caller delegate as they did
 * before the default tools existed, whatever a Project's Agent list says.
 *
 * It fails closed: a Project or an Agent Station cannot read is refused,
 * not left to the dispatch. Decided after the scope rule has admitted the
 * caller to that Project, so the refusal tells it nothing its own Project
 * listing would not. A target on another Station is that Station's to
 * decide.
 */
async function unavailableTargetAgentRefusal(
  caller: DefaultSetCaller,
  scope: StationControlDispatchScope | undefined,
  agent: unknown,
  facts: NewTargetFacts,
  directory: DelegationTargetDirectory | undefined,
): Promise<StationControlRefusal | undefined> {
  if (caller.defaultSet !== true || facts.remote) return undefined;
  const unreadable = stationControlOutOfScopeRefusal('target-unavailable');
  const ownerId = callerActsForRecordedOwner(caller.principal)
    ? caller.principal.id
    : undefined;
  if (!directory || !ownerId) return unreadable;
  const resolved = scope?.target({ kind: 'new', ownerId, ...facts });
  if (!resolved || resolved.scope.kind === 'unreadable') return unreadable;
  const project =
    resolved.scope.kind === 'project'
      ? directory.project({
          id: resolved.scope.id,
          ...(facts.projectSlug !== undefined
            ? { slug: facts.projectSlug }
            : {}),
        })
      : undefined;
  if (resolved.scope.kind === 'project' && !project) return unreadable;
  for (const slug of namedTargetAgents(agent)) {
    let found: Awaited<ReturnType<DelegationTargetDirectory['agent']>>;
    let id: ReturnType<typeof agentId> | undefined;
    try {
      id = agentId(slug);
      found = await directory.agent(slug);
    } catch {
      found = undefined;
    }
    // An Agent Station cannot read is not one it can call available.
    if (!found || id === undefined)
      return stationControlOutOfScopeRefusal('agent-unavailable');
    if (
      !agentAvailableInProject(project?.slug, project?.agents as never, {
        slug: id,
        ...(found.project !== undefined ? { project: found.project } : {}),
      })
    )
      return stationControlAgentUnavailableRefusal(found.name, project?.name);
  }
  return undefined;
}

/** {@link unavailableTargetAgentRefusal} as the route's 403. */
export async function refuseUnavailableTargetAgent(
  c: Context,
  scope: StationControlDispatchScope | undefined,
  agent: unknown,
  facts: NewTargetFacts,
  directory: DelegationTargetDirectory | undefined,
): Promise<Response | undefined> {
  const authority = stationControlRequestAuthority(c.req.raw);
  if (authority?.kind !== 'caller') return undefined;
  const refusal = await unavailableTargetAgentRefusal(
    authority.caller,
    scope,
    agent,
    facts,
    directory,
  );
  return refusal ? c.json(stationControlRefusalBody(refusal), 403) : undefined;
}

/** What a chat's default tools are told about targets that ask first. */
const DEFAULT_TOOLS_APPROVAL_NOTE =
  "Starting work with a target marked needsApproval needs the person's approval. Station asks them in this chat when you call delegate_task.";

/**
 * #6067: what `list_delegation_targets` offers a chat's default tools, so a
 * chat is not offered what its `delegate_task` will refuse:
 *
 * - only the Agents available where the task would run
 *   ({@link refuseUnavailableTargetAgent}'s rule), on this Station; where
 *   Station cannot read the Project or an Agent, that Agent is not offered;
 * - the reserved Station Agent only where the Project's Agent list names it,
 *   and `needsApproval` on every target the person is asked about first
 *   (`asksPerson`: every target of this listing; otherwise the reserved
 *   Station Agent alone), with a note that says so.
 *
 * Every other caller (the Station Agent, a coordinator, a person) gets the
 * listing unchanged, as before the default tools existed.
 */
export async function delegationOptionsForCaller(
  c: Context,
  scope: StationControlDispatchScope | undefined,
  directory: DelegationTargetDirectory | undefined,
  listing: unknown,
  facts: {
    readonly projectSlug?: string;
    readonly directory?: string;
    readonly remote: boolean;
  },
  asksPerson: boolean,
): Promise<unknown> {
  const authority = stationControlRequestAuthority(c.req.raw);
  if (authority?.kind !== 'caller' || authority.caller.defaultSet !== true)
    return listing;
  // A listing in a shape this does not know is returned as it came.
  const offered = (listing as { targets?: unknown } | null | undefined)
    ?.targets;
  if (
    !Array.isArray(offered) ||
    !offered.every(
      (target): target is { readonly id: string } =>
        !!target &&
        typeof target === 'object' &&
        typeof (target as { id?: unknown }).id === 'string',
    )
  )
    return listing;
  const data = listing as {
    readonly targets: readonly { readonly id: string }[];
  };
  const caller = authority.caller;
  const ownerId = callerActsForRecordedOwner(caller.principal)
    ? caller.principal.id
    : undefined;
  const resolved =
    ownerId && !facts.remote
      ? scope?.target({ kind: 'new', ownerId, ...facts })
      : undefined;
  const project =
    resolved?.scope.kind === 'project'
      ? directory?.project({
          id: resolved.scope.id,
          ...(facts.projectSlug !== undefined
            ? { slug: facts.projectSlug }
            : {}),
        })
      : undefined;
  // Availability is decided only where Station can read both sides. Where
  // it cannot, nothing is offered: `delegate_task` would refuse it. A
  // listing on another Station is that Station's own.
  const decidable =
    directory !== undefined &&
    resolved !== undefined &&
    resolved.scope.kind !== 'unreadable' &&
    (resolved.scope.kind !== 'project' || project !== undefined);
  const targets: Array<{ readonly id: string; needsApproval?: true }> = [];
  for (const target of data.targets) {
    const stationAgent = isStationAgentIdentity(target.id);
    if (stationAgent && project?.agents?.includes(STATION_AGENT_ID) !== true)
      continue;
    if (!facts.remote) {
      if (!decidable) continue;
      let available = false;
      try {
        const found = await directory.agent(target.id);
        available =
          found !== undefined &&
          agentAvailableInProject(project?.slug, project?.agents as never, {
            slug: agentId(target.id),
            ...(found.project !== undefined ? { project: found.project } : {}),
          });
      } catch {
        available = false;
      }
      if (!available) continue;
    }
    targets.push(
      asksPerson || stationAgent
        ? { ...target, needsApproval: true as const }
        : target,
    );
  }
  return {
    ...data,
    targets,
    ...(targets.some((target) => target.needsApproval === true)
      ? { approvalNote: DEFAULT_TOOLS_APPROVAL_NOTE }
      : {}),
  };
}

/**
 * #6067: a no-Project chat's default tools start a new task in the folder
 * the chat itself runs in, as a chat in a Project starts one in its Project
 * ({@link withCallerProjectWorkspace}, which runs first). Without this a
 * task with no workspace would start in the default session directory (the
 * home folder), which is not the chat's own and so would need the person.
 * A chat whose folder Station did not record is left as sent, and
 * {@link refuseDefaultSetNewTaskTarget} refuses it.
 */
export function withDefaultSetOwnDirectory<
  T extends {
    readonly environment?: { readonly kind: string };
    readonly workspace?: unknown;
  },
>(c: Context, scope: StationControlDispatchScope | undefined, target: T): T {
  if (target.workspace !== undefined) return target;
  if (target.environment && target.environment.kind !== 'current')
    return target;
  const authority = stationControlRequestAuthority(c.req.raw);
  if (authority?.kind !== 'caller' || authority.caller.defaultSet !== true)
    return target;
  const cwd = scope?.ownDirectory?.(authority.caller.sessionId);
  if (!cwd) return target;
  return {
    ...target,
    environment: { kind: 'current' },
    workspace: { kind: 'directory', cwd },
  };
}

/**
 * #6067: a default-set caller's NEW task names where it runs by the time it
 * is dispatched: its own Project or its own folder, both supplied above when
 * the request named none. One that still has no workspace (a no-Project chat
 * with no recorded folder) would start in the home folder, which is outside
 * the chat's own and names nothing the person could be asked about, so it
 * is refused.
 */
export function refuseDefaultSetNewTaskTarget(
  c: Context,
  target: {
    readonly environment?: { readonly kind: string };
    readonly workspace?: unknown;
  },
): Response | undefined {
  const authority = stationControlRequestAuthority(c.req.raw);
  if (authority?.kind !== 'caller' || authority.caller.defaultSet !== true)
    return undefined;
  if (target.workspace !== undefined) return undefined;
  return c.json(
    stationControlRefusalBody(
      stationControlOutOfScopeRefusal('default-tools-no-folder'),
    ),
    403,
  );
}

/**
 * Owner decision 2026-10-13: a station-control caller that starts a NEW
 * session on this Station and names no workspace starts it in its own
 * Project, as if it had named that Project's slug. The Project is the one
 * the caller's own session record names (`ownProjectSlug`), never anything
 * the request says, and it is dispatched as the Project's workspace: the
 * Project's working directory and workspace mode, not the folder or
 * worktree the caller's own session happens to run in. The environment is
 * pinned to this Station, so a Project whose default Environment is
 * another Station is never reached implicitly.
 *
 * Every caller, bound or not: an agent working in a Project that names no
 * workspace means "here". A caller in the global space, one whose Project
 * Station cannot confirm, or one whose Project has no working directory
 * gets no default, and the request is decided as it was sent.
 *
 * `startsSession` is the route's own reading of the body: false for a
 * follow-up or an input reply, which continue their conversation's binding.
 */
export function withCallerProjectWorkspace<
  T extends {
    readonly environment?: { readonly kind: string };
    readonly workspace?: unknown;
  },
>(
  c: Context,
  scope: StationControlDispatchScope | undefined,
  target: T,
  startsSession: boolean,
): T {
  if (!startsSession || target.workspace !== undefined) return target;
  if (target.environment && target.environment.kind !== 'current')
    return target;
  const authority = stationControlRequestAuthority(c.req.raw);
  if (authority?.kind !== 'caller') return target;
  const projectSlug = scope?.ownProjectSlug(authority.caller);
  if (projectSlug === undefined) return target;
  return {
    ...target,
    environment: { kind: 'current' },
    workspace: { kind: 'project', projectSlug },
  };
}

/**
 * Whether a foreground send starts a session: not an input reply, and not a
 * conversation that already has one (unknown reads as existing).
 */
export function foregroundStartsSession(
  scope: StationControlDispatchScope | undefined,
  send: {
    readonly conversationId?: string;
    readonly inputReplyThreadId?: string;
  },
): boolean {
  if (send.inputReplyThreadId !== undefined) return false;
  return (
    send.conversationId === undefined ||
    scope?.conversationExists(send.conversationId) === false
  );
}

/**
 * What a foreground send (`/chat` and its siblings) aims at: an input reply
 * names its thread; a conversation that already has a session is a
 * follow-up; anything else starts a session, owned by the caller's owner,
 * in the Project the body names.
 */
export function foregroundDispatchTarget(
  scope: StationControlDispatchScope | undefined,
  send: {
    readonly ownerId: string | undefined;
    readonly projectSlug?: string;
    /** A plain-folder target's `cwd`. */
    readonly directory?: string;
    readonly conversationId?: string;
    readonly inputReplyThreadId?: string;
    readonly remote: boolean;
  },
): StationControlDispatchTargetRef | undefined {
  const { remote } = send;
  if (send.inputReplyThreadId !== undefined)
    return { kind: 'thread', threadId: send.inputReplyThreadId, remote };
  if (
    send.conversationId !== undefined &&
    !foregroundStartsSession(scope, send)
  )
    return {
      kind: 'conversation',
      conversationId: send.conversationId,
      remote,
    };
  if (send.ownerId === undefined) return undefined;
  return {
    kind: 'new',
    ownerId: send.ownerId,
    ...(send.projectSlug !== undefined
      ? { projectSlug: send.projectSlug }
      : {}),
    ...(send.directory !== undefined ? { directory: send.directory } : {}),
    remote,
  };
}

/**
 * The named Project's default Environment, read for the scope decision
 * only. A slug with no Project (the lookup throws) has none: the request
 * then reaches the scope rule, which answers a Project Station cannot
 * confirm exactly as it answers one the owner may not use. Throwing here
 * would answer a missing Project differently (a 400 before the rule) from
 * one the caller is no member of (the rule's 403), telling the two apart.
 * Nothing is dispatched on this reading: the route reads the default again
 * after the rule admits the request, and fails there if it still cannot.
 */
function defaultEnvironmentOf(
  projectSlug: string,
  projectDefaultEnvironment:
    | ((projectSlug: string) => { readonly kind: string } | undefined)
    | undefined,
): { readonly kind: string } | undefined {
  try {
    return projectDefaultEnvironment?.(projectSlug);
  } catch {
    return undefined;
  }
}

/**
 * What a dispatch body says about the session it would start: the Project
 * it names, the folder it names (a plain folder's, or a Project
 * workspace's `cwd`), and whether it lands on another Station (a saved
 * Environment, a portable Project, or the named Project's default
 * Environment).
 */
export function newSessionFacts(
  target: {
    readonly environment?: { readonly kind: string };
    readonly workspace?: {
      readonly kind: string;
      readonly projectSlug?: string;
      readonly cwd?: string;
    };
  },
  projectDefaultEnvironment?: (
    projectSlug: string,
  ) => { readonly kind: string } | undefined,
): { projectSlug?: string; directory?: string; remote: boolean } {
  const workspace = target.workspace;
  const projectSlug =
    workspace?.kind === 'project' ? workspace.projectSlug : undefined;
  const directory =
    workspace?.kind === 'directory' || workspace?.kind === 'project'
      ? workspace.cwd
      : undefined;
  const defaultEnvironment =
    !target.environment && projectSlug !== undefined
      ? defaultEnvironmentOf(projectSlug, projectDefaultEnvironment)
      : undefined;
  return {
    ...(projectSlug !== undefined ? { projectSlug } : {}),
    ...(directory !== undefined ? { directory } : {}),
    remote:
      namesAnotherStation(target.environment) ||
      namesAnotherStation(defaultEnvironment) ||
      workspace?.kind === 'project-portable' ||
      workspace?.kind === 'project-portable-prepared',
  };
}
