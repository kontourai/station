/**
 * #6067: the Station tools server on an Agent.
 *
 * A chat a person starts can be given a bounded set of Station Control tools
 * (`STATION_DEFAULT_ORCHESTRATION_TOOLS`). To the person that set is one more
 * tool server on the Agent: Station adds it, the person can remove it, add it
 * back and choose its tools, through the same routes and editor as any other
 * server. It is a reserved identity (`STATION_ORCHESTRATION_SERVER_ID`), not
 * an installed integration:
 *
 * - whether the Agent has it is `tools.stationDefaults` (absent: Station's
 *   default, attached; `false`: removed; `true`: added back);
 * - which tools the Agent takes is `station-orchestration_<tool>` entries in
 *   `tools.available`, as for any server;
 * - it is never written to `tools.mcpServers`, so it is never reviewed as an
 *   installed source and never turns an Agent that authored no server list
 *   into one that did;
 * - it can never name a tool outside the set, and never the whole
 *   `station-control` server.
 *
 * This module owns the Agent-side half: what the stored configuration means
 * ({@link stationToolsForAgent}, which the session resolver reads), the
 * writes the Agent routes accept, and the read model the editor renders
 * ({@link describeAgentStationTools}). Which sessions may have the tools at
 * all (a person's own chat, never a delegated child, an agent-started or
 * hosted session) stays with the resolver and the start.
 */
import {
  type AgentSpec,
  type AgentStationToolsConfig,
  type AgentStationToolsTool,
  type AgentStationToolsView,
  type AgentTools,
  STATION_DEFAULT_ORCHESTRATION_TOOLS,
  STATION_ORCHESTRATION_SERVER_ID,
  STATION_ORCHESTRATION_SERVER_LABEL,
  type StationToolsUnavailableReason,
} from '@kontourai/station-contracts/agent';
import { stationToolsReasonMessage } from '@kontourai/station-contracts/chat-station-tools';
import {
  type ControlPlaneObservation,
  ENGINE_CAPABILITY_MATRICES,
  sessionDeliveryChannels,
} from '@kontourai/station-contracts/engine-capability-matrix';
import type {
  EngineId,
  ProviderSessionStartInput,
  SessionCapabilityDeliveryMetadata,
} from '@kontourai/station-contracts/provider';
import {
  isAcpFamilyEngine,
  SESSION_CAPABILITY_DELIVERY_METADATA_KEY,
  STATION_SESSION_TOOLS_METADATA_KEY,
} from '@kontourai/station-contracts/provider';
import {
  mcpToolApprovalPrefixes,
  stationOrchestrationAttachment,
} from '@kontourai/station-shared/mcp-tool-selection';
import { ToolLibraryRefusal } from '../plugins/tool-library-service.js';

type SetTool = (typeof STATION_DEFAULT_ORCHESTRATION_TOOLS)[number];

/**
 * Each tool in one line, in the reader's words, and whether it changes
 * anything. `docs/decisions/html-replies.md` records why each is in the set.
 */
const TOOL_COPY: Record<
  SetTool,
  { description: string; access: 'read' | 'write' }
> = {
  list_conversations: {
    description: 'List visible chat titles and access, optionally by agent.',
    access: 'read',
  },
  read_conversation: {
    description: 'Read a permitted chat or one you mention with @ Chats.',
    access: 'read',
  },
  search_conversations: {
    description: 'Search the chat titles and messages you can read.',
    access: 'read',
  },
  list_active_work: {
    description: 'See running and recent chats in this Project.',
    access: 'read',
  },
  get_session_digest: {
    description: 'Get one chat’s turns, files and pull requests.',
    access: 'read',
  },
  fork_conversation: {
    description: 'Copy a chat into a new one. The original stays as it is.',
    access: 'write',
  },
  settle_conversation: {
    description: 'Settle or reopen this chat and the tasks it delegated.',
    access: 'write',
  },
  list_delegation_targets: {
    description: 'List the Agents and models ready to take a task.',
    access: 'read',
  },
  delegate_task: {
    description: 'Start a tracked task on another Agent.',
    access: 'write',
  },
  get_task: {
    description: 'Read a task you delegated.',
    access: 'read',
  },
  list_delegated_tasks: {
    description: 'List the tasks you delegated.',
    access: 'read',
  },
};

/**
 * The tools that start new work somewhere. Aimed outside the chat's own
 * Project and folder they wait for the person on Claude Code, whatever the
 * chat's approval setting, and are refused on every other engine
 * (`docs/decisions/html-replies.md`, "Review findings and the default").
 * Everything else in the set follows the chat's approval setting: no
 * per-server approval state exists for this server yet.
 */
const ASKS_FIRST_OUTSIDE_PROJECT: ReadonlySet<string> = new Set([
  'delegate_task',
  'fork_conversation',
]);

/**
 * What a tool that starts work elsewhere does outside the chat's own Project
 * and folder, as the route decides it (`decideDefaultSetStart`): Station asks
 * the person where the engine holds its in-process credential (Claude Code),
 * and refuses where the engine holds a header credential (Codex, OpenCode
 * and other ACP engines, Muse, the Copilot SDK), approved or not. The read
 * model says which, so the row does not promise a question the engine's
 * chats never get. A Codex whose credential is in process (the
 * `codex-bound-browser-device-tools` preview) asks as Claude Code does; the
 * row cannot see that preview and describes the header credential.
 */
function outsideProjectApproval(subject: StationToolsSubject): string {
  return subject.provider === 'claude'
    ? 'Asks first outside this chat’s Project.'
    : `On ${subject.engineName}, works only in this chat’s Project or folder.`;
}

export function isStationToolsServerId(id: unknown): boolean {
  return id === STATION_ORCHESTRATION_SERVER_ID;
}

/**
 * The Station tools an Agent's own configuration leaves it, or `undefined`
 * for none: removed on the Agent, or a tool list that names none of them.
 * `registered` is the Station Control catalog, so a set member that is not
 * registered on this build is never offered.
 */
export function stationToolsForAgent(
  tools: AgentSpec['tools'],
  registered: readonly string[],
): string[] | undefined {
  const selected = stationOrchestrationAttachment(tools).tools.filter((name) =>
    registered.includes(name),
  );
  return selected.length > 0 ? selected : undefined;
}

/**
 * Whether Station has a reviewed way to hand this engine the bounded set.
 * The resolver and the read model both ask this, so they cannot disagree
 * about an engine.
 */
export function stationToolsDeliverable(provider: string): boolean {
  const cell = ENGINE_CAPABILITY_MATRICES[provider]?.toolServers;
  return (
    sessionDeliveryChannels(provider)?.toolServers === true &&
    cell?.state === 'session' &&
    cell.builtinStationControlDelivery !== undefined
  );
}

/** An Agent's effective Station tools, for a read that shows the default. */
export function agentStationToolsConfig(
  tools: AgentSpec['tools'],
): AgentStationToolsConfig {
  const { everyTool: _everyTool, ...config } =
    stationOrchestrationAttachment(tools);
  return config;
}

function selectionEntry(entry: string): string | undefined {
  for (const separator of ['_', '/'])
    if (entry.startsWith(`${STATION_ORCHESTRATION_SERVER_ID}${separator}`))
      return entry.slice(STATION_ORCHESTRATION_SERVER_ID.length + 1);
  return undefined;
}

/**
 * Refuses a tool list that asks this server for a tool outside the set. The
 * resolver would ignore such an entry; refusing it at the write says so.
 */
export function assertStationToolsSelection(
  available: readonly unknown[] | undefined,
): void {
  const set: readonly string[] = STATION_DEFAULT_ORCHESTRATION_TOOLS;
  for (const entry of available ?? []) {
    if (typeof entry !== 'string') continue;
    const name = selectionEntry(entry);
    if (name === undefined || name === '*' || set.includes(name)) continue;
    throw new ToolLibraryRefusal(
      'conflict',
      `${STATION_ORCHESTRATION_SERVER_LABEL} has no tool named ${name}.`,
    );
  }
}

/**
 * Normalizes an Agent `tools` object a client submitted, in place: the
 * reserved id in `mcpServers` means "attach" and is taken out of the list,
 * and a selection outside the set is refused. A list that omits the id says
 * nothing about the server, so an older client's save cannot remove it or
 * add it back.
 */
export function acceptSubmittedStationTools(tools: Partial<AgentTools>): void {
  if (tools.mcpServers?.some(isStationToolsServerId)) {
    tools.mcpServers = tools.mcpServers.filter(
      (id) => !isStationToolsServerId(id),
    );
    tools.stationDefaults = true;
  }
  if (
    tools.stationDefaults !== undefined &&
    typeof tools.stationDefaults !== 'boolean'
  )
    throw new ToolLibraryRefusal(
      'conflict',
      `${STATION_ORCHESTRATION_SERVER_LABEL} can only be added or removed.`,
    );
  assertStationToolsSelection(tools.available);
}

/** What the refusal of {@link stationToolsWriteNotByPerson} says. */
const STATION_TOOLS_PERSON_REQUIRED_CODE =
  'AGENT_STATION_TOOLS_PERSON_REQUIRED';
export const STATION_TOOLS_PERSON_REQUIRED_MESSAGE = `Only a person can add ${STATION_ORCHESTRATION_SERVER_LABEL} to an agent or give it more of them. Ask the person to do it in Station.`;

/** An Agent write that would add or widen the Station tools, not by a person. */
export class StationToolsPersonRequired extends Error {
  readonly code = STATION_TOOLS_PERSON_REQUIRED_CODE;
  constructor() {
    super(STATION_TOOLS_PERSON_REQUIRED_MESSAGE);
    this.name = 'StationToolsPersonRequired';
  }
}

/**
 * #6067 second review, finding 6: what an Agent write that is NOT a person's
 * (a Station Control tool call such as `update_agent`, whoever the agent is;
 * another Station's delegation grant; an unidentified caller) may do to the
 * Agent's Station tools: remove them, or narrow the selection. Adding them
 * back after a person removed them, recording Station's default as a choice,
 * or giving the Agent a tool of the set it did not have is a person's action
 * and is refused ({@link StationToolsPersonRequired}).
 *
 * `previous` is the stored `tools`; `submitted` is the object about to be
 * written, after the route normalized it. Returns the object to write.
 *
 * One case is neither: a write that replaces the tools object and so drops a
 * selection list that named no Station tool (`update_agent({mcpServers})`
 * replaces the object, as it always has). The Agent had none of the tools;
 * the replacement would hand it all of them. The write is kept, and the
 * removal is recorded in place of the dropped list, so the Agent still has
 * none. Where the dropped list named some Station tools there is no such
 * equivalent, and the write is refused.
 */
export function stationToolsWriteNotByPerson(
  previous: AgentSpec['tools'],
  submitted: AgentTools,
  flagsOnly: boolean,
): AgentTools {
  if (submitted.stationDefaults === true && previous?.stationDefaults !== true)
    throw new StationToolsPersonRequired();
  // As `mergeAgentConfigUpdate` stores it: flags merge onto the stored
  // tools; any other object replaces them and keeps an unmentioned opt-out.
  const stored = flagsOnly
    ? { ...previous, ...submitted }
    : {
        ...submitted,
        ...(submitted.stationDefaults === undefined &&
        previous?.stationDefaults !== undefined
          ? { stationDefaults: previous.stationDefaults }
          : {}),
      };
  const before = stationOrchestrationAttachment(previous).tools;
  const after = stationOrchestrationAttachment(stored).tools;
  if (after.every((name) => before.includes(name))) return submitted;
  if (stored.available === undefined && before.length === 0)
    return { ...submitted, stationDefaults: false };
  throw new StationToolsPersonRequired();
}

/** The Agent's tools with the server attached. Nothing else changes. */
export function attachStationTools(tools: AgentSpec['tools']): AgentTools {
  return { ...tools, stationDefaults: true } as AgentTools;
}

/**
 * The Agent's tools with the server removed, and with the selection and
 * approval rules written for it dropped, as removing any server drops its.
 */
export function detachStationTools(tools: AgentSpec['tools']): AgentTools {
  const prefixes = mcpToolApprovalPrefixes(STATION_ORCHESTRATION_SERVER_ID);
  const outside = (rule: string) =>
    selectionEntry(rule) === undefined &&
    !prefixes.some((prefix) => rule.startsWith(prefix));
  const next = { ...tools, stationDefaults: false } as AgentTools;
  for (const field of [
    'available',
    'autoApprove',
    'askBeforeUse',
    'unattendedAutoApprove',
  ] as const) {
    const rules = tools?.[field];
    if (rules !== undefined) next[field] = rules.filter(outside);
  }
  return next;
}

export interface StationToolsViewDeps {
  /** The Station-wide switch, read as the resolver reads it. */
  enabled: () => boolean;
  /** A hosted Station gives no session the tools. */
  hosted: () => boolean;
  /**
   * Resolves one new chat's Agent, exactly as a start does. The read model
   * asks it what a person's own chat on this Agent would be handed, so the
   * tool list and the guidance are the resolver's, not a second copy.
   */
  resolveSessionAgent: (
    input: ProviderSessionStartInput,
    captured: { agentId: string; spec: AgentSpec },
  ) => Promise<ProviderSessionStartInput>;
}

export interface StationToolsSubject {
  slug: string;
  /** The Agent as stored, with any unsaved editor choices applied. */
  spec: AgentSpec;
  /** The engine the Agent's chats run on, as a session start names it. */
  provider: EngineId;
  /** What the person calls that engine. */
  engineName: string;
  /** What the connection's last handshake said about tool servers, if known. */
  observation?: ControlPlaneObservation;
}

/**
 * The reasons with no engine in their words. The words are the ones a chat
 * shows for the same reason (`stationToolsReasonMessage`), so an Agent's
 * row and its chats read alike.
 */
const UNAVAILABLE: Record<
  Exclude<
    StationToolsUnavailableReason,
    'engine-unsupported' | 'engine-outdated'
  >,
  NonNullable<AgentStationToolsView['unavailable']>
> = {
  'station-agent': {
    reason: 'station-agent',
    message: stationToolsReasonMessage('station-agent', ''),
  },
  removed: {
    reason: 'removed',
    message: stationToolsReasonMessage('removed', ''),
    action: { kind: 'add', label: 'Add' },
  },
  hosted: {
    reason: 'hosted',
    message: stationToolsReasonMessage('hosted', ''),
  },
  'switch-off': {
    reason: 'switch-off',
    message: stationToolsReasonMessage('switch-off', ''),
    action: { kind: 'feature-previews', label: 'Open Feature previews' },
  },
  'no-tools': {
    reason: 'no-tools',
    message: stationToolsReasonMessage('no-tools', ''),
    action: { kind: 'choose-tools', label: 'Choose tools' },
  },
  unavailable: {
    reason: 'unavailable',
    message: stationToolsReasonMessage('unavailable', ''),
  },
};

function unavailableFor(
  subject: StationToolsSubject,
  deps: Pick<StationToolsViewDeps, 'enabled' | 'hosted'>,
  config: AgentStationToolsConfig,
): AgentStationToolsView['unavailable'] {
  if (subject.slug === 'station') return UNAVAILABLE['station-agent'];
  if (config.attachment === 'removed') return UNAVAILABLE.removed;
  if (deps.hosted()) return UNAVAILABLE.hosted;
  if (!deps.enabled()) return UNAVAILABLE['switch-off'];
  if (!stationToolsDeliverable(subject.provider))
    return {
      reason: 'engine-unsupported',
      message: stationToolsReasonMessage(
        'engine-unsupported',
        subject.engineName,
      ),
    };
  if (
    isAcpFamilyEngine(subject.provider) &&
    subject.observation?.mcpHttp === false
  )
    return {
      reason: 'engine-outdated',
      message: stationToolsReasonMessage('engine-outdated', subject.engineName),
    };
  if (config.tools.length === 0) return UNAVAILABLE['no-tools'];
  return undefined;
}

/** How the bounded set reaches each engine family, in plain words. */
function deliveryWords(subject: StationToolsSubject): string {
  const { provider, engineName } = subject;
  if (provider === 'claude')
    return `Station runs these tools itself for ${engineName}, so only the chosen ones exist in a chat.`;
  const keyed = `${engineName} connects to Station with a key made for one chat. The key works only for the chosen tools.`;
  if (provider === 'codex') return keyed;
  if (provider === 'muse' || provider === 'copilot-sdk')
    return `${keyed} ${engineName} must accept a tool server per chat; Station checks when a chat starts.`;
  return subject.observation?.mcpHttp === true
    ? keyed
    : `${keyed} Station checks that ${engineName} takes tool servers when a chat starts.`;
}

/**
 * The start a person's own new chat on this Agent would make, reduced to
 * what decides its Station tools and guidance. The Agent's other servers are
 * left out: they do not change either, and resolving them here would count
 * as deliveries that never happened.
 */
function previewStart(subject: StationToolsSubject): {
  input: ProviderSessionStartInput;
  captured: { agentId: string; spec: AgentSpec };
} {
  const { tools } = subject.spec;
  const spec: AgentSpec = {
    name: subject.spec.name,
    // Only Claude's guidance depends on an authored prompt (it is appended
    // after one, and sent with the first message otherwise).
    prompt: subject.provider === 'claude' ? subject.spec.prompt : '',
    tools: {
      mcpServers: [],
      mcpMode: 'add',
      ...(tools?.stationDefaults !== undefined
        ? { stationDefaults: tools.stationDefaults }
        : {}),
      ...(tools?.available !== undefined
        ? {
            available: tools.available.filter(
              (entry) =>
                // The Agent's other servers are not in this preview, so
                // their entries must not read as bare tool names.
                !(tools.mcpServers ?? []).some(
                  (id) =>
                    entry.startsWith(`${id}_`) || entry.startsWith(`${id}/`),
                ),
            ),
          }
        : {}),
      ...(tools?.mcpLoading !== undefined
        ? { mcpLoading: tools.mcpLoading }
        : {}),
      ...(tools?.stationInstructions !== undefined
        ? { stationInstructions: tools.stationInstructions }
        : {}),
      ...(tools?.browser !== undefined ? { browser: tools.browser } : {}),
    },
  };
  return {
    input: {
      threadId: `station-tools-view:${subject.slug}`,
      provider: subject.provider,
      metadata: {
        agentSlug: subject.slug,
        [STATION_SESSION_TOOLS_METADATA_KEY]: {
          version: 1,
          tools: 'orchestration',
        },
      },
    } as ProviderSessionStartInput,
    captured: { agentId: subject.slug, spec },
  };
}

/**
 * What a new chat on this Agent gets from the Station tools server. The
 * reason it gets none is decided here from the same facts the resolver
 * reads; what it gets (the tools, and the guidance text) is read off the
 * resolver itself.
 */
export async function describeAgentStationTools(
  subject: StationToolsSubject,
  deps: StationToolsViewDeps,
): Promise<AgentStationToolsView> {
  const { everyTool, ...config } = stationOrchestrationAttachment(
    subject.spec.tools,
  );
  let unavailable = unavailableFor(subject, deps, config);
  let delivered: readonly string[] = config.tools;
  let guidance: AgentStationToolsView['guidance'];
  let guidanceOff: string | undefined;

  if (!unavailable) {
    const start = previewStart(subject);
    const resolved = await deps.resolveSessionAgent(
      start.input,
      start.captured,
    );
    const server = resolved.agent?.toolServers?.find(
      (entry) => entry.id === 'station-control' && entry.stationDefault,
    );
    if (!server?.allowedTools?.length) {
      // The resolver gave this start nothing although no reason above
      // applied (Station Control itself is missing or turned off). Say so
      // rather than claim a delivery.
      unavailable = UNAVAILABLE.unavailable;
    } else {
      delivered = server.allowedTools;
      const receipt = (
        resolved.metadata?.[SESSION_CAPABILITY_DELIVERY_METADATA_KEY] as
          | SessionCapabilityDeliveryMetadata
          | undefined
      )?.stationInstructions;
      const text = receipt?.appendText ?? receipt?.firstTurnText;
      if (text) {
        guidance = {
          text,
          bytes: Buffer.byteLength(text),
          delivery:
            receipt?.channel === 'system-prompt-append'
              ? 'Added after this agent’s instructions.'
              : 'Sent with the first message of each chat.',
        };
      } else {
        guidanceOff =
          subject.spec.tools?.stationInstructions === false
            ? 'Station’s instructions are off for this agent.'
            : 'Station adds no guidance for the tools chosen.';
      }
    }
  }

  const taken = new Set(unavailable ? config.tools : delivered);
  const reason = unavailable?.reason;
  const status: AgentStationToolsView['status'] = !reason
    ? {
        label: `On · ${taken.size} ${taken.size === 1 ? 'tool' : 'tools'}`,
        tone: 'positive',
      }
    : reason === 'no-tools'
      ? { label: 'No tools', tone: 'caution' }
      : reason === 'engine-outdated'
        ? { label: 'Needs update', tone: 'caution' }
        : reason === 'removed'
          ? { label: 'Removed', tone: 'neutral' }
          : reason === 'station-agent'
            ? { label: 'Already included', tone: 'positive' }
            : reason === 'switch-off'
              ? { label: 'Off', tone: 'neutral' }
              : { label: 'Unavailable', tone: 'neutral' };
  const catalog: AgentStationToolsTool[] =
    STATION_DEFAULT_ORCHESTRATION_TOOLS.map((name) => {
      const outside = ASKS_FIRST_OUTSIDE_PROJECT.has(name);
      return {
        name,
        ...TOOL_COPY[name],
        selected: taken.has(name),
        asksFirst: outside ? 'outside-project' : 'chat',
        approval: outside
          ? outsideProjectApproval(subject)
          : 'Follows the chat’s approval setting.',
      };
    });
  return {
    ...config,
    tools: catalog.filter((tool) => tool.selected).map((tool) => tool.name),
    label: STATION_ORCHESTRATION_SERVER_LABEL,
    applies: !unavailable,
    status,
    ...(unavailable ? { unavailable } : {}),
    catalog,
    everyTool,
    ...(unavailable ? {} : { delivery: deliveryWords(subject) }),
    ...(guidance ? { guidance } : {}),
    ...(guidanceOff ? { guidanceOff } : {}),
  };
}
