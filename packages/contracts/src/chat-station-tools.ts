/**
 * #6067: the Station tools one chat Session has, as a fact a client can show.
 *
 * The session resolver (`session-agent-resolution.ts`) records what it handed
 * the start in the capability-delivery receipt
 * (`SessionCapabilityDeliveryMetadata.stationTools`); the delivering adapter's
 * channel-stage merge may then say the engine refused the server. The
 * Session summary folds both into {@link ChatStationTools}. Nothing here is
 * secret: tool names, how the tools reach the engine, and a reason.
 */
import type { StationToolsUnavailableReason } from './agent.js';
import { STATION_AGENT_DISPLAY_NAME } from './agent-identity.js';
import type { CapabilityDeliveryChannelReport } from './provider.js';

/**
 * The one reason a chat has no Station tools: the Agent editor row's
 * reasons, the chat's own (`agent-started`, `not-started-with`, `declined`,
 * `station-control`), and `delivery-failed` for a start that should have had
 * them but did not get them.
 */
export type ChatStationToolsReason =
  | StationToolsUnavailableReason
  | 'agent-started'
  | 'not-started-with'
  | 'declined'
  | 'station-control'
  | 'delivery-failed';

/**
 * How the tools reach the engine: Station runs the server itself
 * (`in-process`, Claude Code), or the engine connects to Station with a
 * credential minted for that one Session and held to the list
 * (`session-key`).
 */
export type ChatStationToolsRoute = 'in-process' | 'session-key';

/**
 * What the resolver recorded at the start. `tools` is the list it handed the
 * start, empty exactly when `reason` is present; `route` is present exactly
 * when `tools` is not empty.
 */
export interface ChatStationToolsReceipt {
  version: 1;
  tools: string[];
  route?: ChatStationToolsRoute;
  reason?: ChatStationToolsReason;
}

/** The fact on a Session summary, with the engine's own outcome folded in. */
export interface ChatStationTools {
  tools: string[];
  route?: ChatStationToolsRoute;
  reason?: ChatStationToolsReason;
}

const REASONS: ReadonlySet<string> = new Set<ChatStationToolsReason>([
  'station-agent',
  'removed',
  'hosted',
  'switch-off',
  'engine-unsupported',
  'engine-outdated',
  'no-tools',
  'unavailable',
  'agent-started',
  'not-started-with',
  'declined',
  'station-control',
  'delivery-failed',
]);

const TOOL_NAME = /^[a-z][a-z0-9_]{0,63}$/;
const MAX_TOOLS = 64;

export function parseChatStationToolsReceipt(
  value: unknown,
): ChatStationToolsReceipt | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    return undefined;
  const { version, tools, route, reason } = value as Record<string, unknown>;
  if (version !== 1 || !Array.isArray(tools) || tools.length > MAX_TOOLS)
    return undefined;
  if (!tools.every((name) => typeof name === 'string' && TOOL_NAME.test(name)))
    return undefined;
  if (tools.length > 0) {
    if (reason !== undefined) return undefined;
    if (route !== 'in-process' && route !== 'session-key') return undefined;
    return { version: 1, tools: [...tools] as string[], route };
  }
  if (typeof reason !== 'string' || !REASONS.has(reason) || route !== undefined)
    return undefined;
  return { version: 1, tools: [], reason: reason as ChatStationToolsReason };
}

/** The server id the delivering adapters receipt the Station tools under. */
const STATION_CONTROL_SERVER_ID = 'station-control';

/**
 * The Session's Station tools from its latest start's receipt and that
 * start's tool-server report. A receipt that handed the start tools whose
 * engine then refused `station-control` reads as none: the engine's
 * handshake did not offer HTTP tool servers (`engine-outdated`), or the
 * delivery failed.
 */
export function chatStationTools(
  receipt: unknown,
  toolServers: Pick<CapabilityDeliveryChannelReport, 'undelivered'> | undefined,
): ChatStationTools | undefined {
  const parsed = parseChatStationToolsReceipt(receipt);
  if (!parsed) return undefined;
  if (parsed.reason) return { tools: [], reason: parsed.reason };
  const refused = toolServers?.undelivered?.find(
    (entry) => entry.id === STATION_CONTROL_SERVER_ID,
  );
  if (refused)
    return {
      tools: [],
      reason:
        refused.reason === 'engine-capability-absent'
          ? 'engine-outdated'
          : 'delivery-failed',
    };
  return {
    tools: parsed.tools,
    ...(parsed.route ? { route: parsed.route } : {}),
  };
}

/**
 * The reason in one line, in the words the Agent editor's Station tools row
 * uses for the reasons the two share. `engineName` is what the person calls
 * the engine.
 */
export function stationToolsReasonMessage(
  reason: ChatStationToolsReason,
  engineName: string,
): string {
  switch (reason) {
    case 'station-agent':
      return `${STATION_AGENT_DISPLAY_NAME} already has every Station tool.`;
    case 'removed':
      return 'Removed from this agent.';
    case 'hosted':
      return 'A hosted Station does not add these tools to chats.';
    case 'switch-off':
      return 'Station tools in chats is off for this Station.';
    case 'engine-unsupported':
      return `${engineName} can’t receive Station tools.`;
    case 'engine-outdated':
      return `This ${engineName} can’t take tool servers. Update it, then check the connection.`;
    case 'no-tools':
      return 'No tools chosen.';
    case 'unavailable':
      return 'Station tools are not available right now.';
    case 'agent-started':
      return 'Another agent started this chat.';
    case 'not-started-with':
      return 'Only chats you start while it’s on get them.';
    case 'declined':
      return 'Turned off when this chat started.';
    case 'station-control':
      return 'This chat already has Station Control.';
    case 'delivery-failed':
      return 'Station couldn’t hand them to this chat.';
  }
}

/** How the tools reach this chat's engine, in one sentence. */
export function chatStationToolsDelivery(
  route: ChatStationToolsRoute,
  engineName: string,
): string {
  return route === 'in-process'
    ? `Station runs these tools itself for ${engineName}.`
    : `${engineName} reaches them with a key made for this chat that works only for these tools.`;
}
