import { STATION_AGENT_ID } from '@kontourai/station-contracts/agent-identity';
import { authenticatedFetch } from '@kontourai/station-sdk';
import type { ApiRequestScope } from '@kontourai/station-sdk/client';

/** The Station-wide preview that offers Station tools from a chat. */
export const CHAT_STATION_TOOLS_PREVIEW = 'chat-station-tools';

const STATION_CONTROL_SERVER_ID = 'station-control';

/**
 * Whether a chat's Agent is offered Station tools: any Agent but the reserved
 * Station Agent (which always has them) that does not attach Station Control
 * yet. An Agent whose tool list is unknown is offered; attaching is
 * idempotent on the server.
 */
export function offersStationTools(
  agent:
    | { slug: string; toolsConfig?: { mcpServers?: readonly string[] } }
    | undefined,
): boolean {
  if (!agent || agent.slug === STATION_AGENT_ID) return false;
  return !(agent.toolsConfig?.mcpServers ?? []).includes(
    STATION_CONTROL_SERVER_ID,
  );
}

/**
 * Attach Station Control to an Agent, loading on demand unless the Agent
 * already chose how its tools load. The server changes the Agent under its own
 * configuration lock, so nothing else in the Agent's tools is rewritten.
 */
export async function addStationToolsToAgent(
  apiBase: string,
  agentSlug: string,
  requestScope?: ApiRequestScope,
): Promise<void> {
  const response = await authenticatedFetch(
    `${apiBase}/agents/${encodeURIComponent(agentSlug)}/tools`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        toolId: STATION_CONTROL_SERVER_ID,
        mcpLoading: 'on-demand',
      }),
      ...(requestScope ? { requestScope } : {}),
    },
  );
  const body = (await response.json().catch(() => null)) as {
    success?: boolean;
    error?: string;
  } | null;
  if (!response.ok || body?.success !== true)
    throw new Error(
      body?.error ||
        `Station tools could not be added to this Agent (${response.status}).`,
    );
}
