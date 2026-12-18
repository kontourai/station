/**
 * #6067: Station's default orchestration tools for an engine whose only
 * Station tool delivery is that set (Muse Code, the GitHub Copilot SDK; the
 * matrix cells with `scope: 'default-tools'`).
 *
 * Such an engine is handed one MCP server at session creation: Station's own
 * station-control endpoint over HTTP, with the session's credential in an
 * `Authorization` header. Neither engine is trusted to hold a server to a
 * list, so the credential itself serves only the tools it was minted for, as
 * on ACP (`acp-launch-tool-servers.ts`): a mint that does not answer with
 * exactly that list is revoked and nothing is delivered.
 *
 * Everything else a start's resolved Agent carries (an Agent's own tool
 * servers, a coordinator's or the reserved Station Agent's whole Station
 * Control, Knowledge, a plugin gateway) is not delivered here and is
 * receipted. The URL is Station's own and the credential is minted here, so
 * nothing of a resolved server definition is run or forwarded.
 */
import type { CapabilityUndelivered } from '@kontourai/station-contracts/provider';
import type { ProviderSessionStartInput } from '../adapter-shape.js';
import {
  acpStationControlAuthIsBounded,
  acpStationControlToolSelection,
} from './acp-launch-tool-servers.js';

/** The name the engine knows the server by; the receipts' id. */
export const STATION_DEFAULT_TOOLS_SERVER_NAME = 'station-control';

export interface StationDefaultToolsMcpOptions {
  /**
   * Mints the session's Station Control credential held to `allowedTools`,
   * and answers with the list it is actually held to. The list is required:
   * these engines never receive a credential for the whole server.
   */
  mintStationControlMcpAuth?: (
    threadId: string,
    allowedTools: readonly string[],
  ) =>
    | { url: string; token: string; allowedTools?: readonly string[] }
    | undefined;
  /** Revokes that credential: on stop, a failed start, or a refused delivery. */
  revokeStationControlMcpAuth?: (threadId: string) => void;
}

export interface StationDefaultToolsRequest {
  /** Every tool server id the start's resolved Agent names. */
  requested: string[];
  /** The bounded list, when the start carries the default set. */
  tools?: string[];
  /** Servers this engine never delivers, with why. */
  undelivered: CapabilityUndelivered[];
}

/** One HTTP MCP server, as both engines' session configuration takes it. */
export interface StationDefaultToolsServer {
  url: string;
  authorization: string;
  tools: string[];
}

/**
 * What a start asks of an engine that delivers only the default set.
 * `undefined` when the start's Agent names no tool server at all, so a
 * session that asked for nothing reports nothing.
 *
 * The resolver never gives the default set to a hosted tenant's session or a
 * delegated child. They are refused here as well, so a start that reached
 * the adapter carrying one still gets no credential.
 */
export function stationDefaultToolsRequest(
  input: Pick<
    ProviderSessionStartInput,
    'agent' | 'metadata' | 'tenantExecutionContext'
  >,
  engineLabel: string,
): StationDefaultToolsRequest | undefined {
  const servers = input.agent?.toolServers;
  if (!servers?.length) return undefined;
  const request: StationDefaultToolsRequest = {
    requested: servers.map((server) => server.id),
    undelivered: [],
  };
  for (const server of servers) {
    const tools =
      server.id === STATION_DEFAULT_TOOLS_SERVER_NAME
        ? acpStationControlToolSelection(server)
        : undefined;
    if (tools === undefined) {
      request.undelivered.push({
        capability: 'toolServers',
        id: server.id,
        reason: 'engine-unsupported',
        detail: `${engineLabel} receives only the Station tools every chat gets by default`,
      });
    } else if (
      input.tenantExecutionContext !== undefined ||
      input.metadata?.delegation !== undefined
    ) {
      request.undelivered.push({
        capability: 'toolServers',
        id: server.id,
        reason: 'delivery-failed',
        detail:
          'the default Station tools are never given to a hosted or delegated session',
      });
    } else if (tools.length === 0) {
      request.undelivered.push({
        capability: 'toolServers',
        id: server.id,
        reason: 'delivery-failed',
        detail: 'the default Station tools carried no tool list',
      });
    } else {
      request.tools = tools;
    }
  }
  return request;
}

/**
 * Mints the credential for `tools` and returns the server to hand the
 * engine, or the receipt for why there is none. A credential that is not
 * held to exactly `tools` would serve the whole server: it is revoked and
 * never returned.
 */
export function mintStationDefaultToolsServer(
  threadId: string,
  tools: readonly string[],
  options: StationDefaultToolsMcpOptions,
):
  | { server: StationDefaultToolsServer }
  | { undelivered: CapabilityUndelivered } {
  const undelivered = (
    detail: string,
  ): { undelivered: CapabilityUndelivered } => ({
    undelivered: {
      capability: 'toolServers',
      id: STATION_DEFAULT_TOOLS_SERVER_NAME,
      reason: 'delivery-failed',
      detail,
    },
  });
  const auth = options.mintStationControlMcpAuth?.(threadId, tools);
  if (!auth)
    return undelivered(
      'no station-control MCP auth could be minted for this session',
    );
  if (!acpStationControlAuthIsBounded(auth, tools)) {
    options.revokeStationControlMcpAuth?.(threadId);
    return undelivered(
      'the station-control credential was not held to the default tool list, so it was revoked and nothing was delivered',
    );
  }
  return {
    server: {
      url: auth.url,
      authorization: `Bearer ${auth.token}`,
      tools: [...tools],
    },
  };
}

/** The receipt for a session whose engine could not take the server. */
export function stationDefaultToolsAbsent(
  detail: string,
): CapabilityUndelivered {
  return {
    capability: 'toolServers',
    id: STATION_DEFAULT_TOOLS_SERVER_NAME,
    reason: 'engine-capability-absent',
    detail,
  };
}
