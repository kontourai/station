import {
  type AgentStationToolsDraft,
  STATION_ORCHESTRATION_SERVER_ID,
} from '@kontourai/station-contracts/agent';
import { mcpToolApprovalKey } from '@kontourai/station-shared/mcp-tool-selection';
import { buildToolsPayload } from './agentsViewUtils';
import type { AgentFormData } from './types';
import { effectiveAgentToolPatterns } from './utils';

/**
 * #6067: the Station tools server in the Agent editor's form. The Agent
 * holds it as `tools.stationDefaults` (absent: Station added it; `false`:
 * removed; `true`: added back), never as an entry in `tools.mcpServers`, and
 * its tool selection lives in `tools.available` like any server's.
 */
const ID = STATION_ORCHESTRATION_SERVER_ID;

export function stationToolsAttached(form: AgentFormData): boolean {
  return form.tools.stationDefaults !== false;
}

/** The Agent's servers as the editor lists them, Station tools included. */
export function attachedServerIds(form: AgentFormData): string[] {
  return stationToolsAttached(form)
    ? [...form.tools.mcpServers, ID]
    : form.tools.mcpServers;
}

/**
 * Runs an edit of the Agent's tool list with Station tools counted among its
 * servers, so the edit keeps or changes its selection as it would any
 * server's (an "every tool" list that becomes per-server keeps Station
 * tools). The reserved id never stays in `mcpServers`.
 */
export function withStationToolsServer(
  form: AgentFormData,
  edit: (form: AgentFormData) => AgentFormData,
): AgentFormData {
  const next = edit({
    ...form,
    tools: { ...form.tools, mcpServers: attachedServerIds(form) },
  });
  return {
    ...next,
    tools: {
      ...next.tools,
      mcpServers: next.tools.mcpServers.filter((id) => id !== ID),
    },
  };
}

function ownEntry(entry: string): boolean {
  return (
    entry.startsWith(`${ID}_`) ||
    entry.startsWith(`${ID}/`) ||
    entry.startsWith(mcpToolApprovalKey(ID, ''))
  );
}

/** Remove: records the removal and drops only this server's entries. */
export function removeStationTools(form: AgentFormData): AgentFormData {
  const outside = (entry: string) => !ownEntry(entry);
  return {
    ...form,
    ...(form.tools.available.some(ownEntry)
      ? { toolsAvailableEdited: true }
      : {}),
    tools: {
      ...form.tools,
      stationDefaults: false,
      available: form.tools.available.filter(outside),
      autoApprove: form.tools.autoApprove.filter(outside),
      askBeforeUse: form.tools.askBeforeUse?.filter(outside),
      unattendedAutoApprove: form.tools.unattendedAutoApprove.filter(outside),
    },
  };
}

/**
 * Add: attaches it with every tool. An Agent whose list already allows
 * every tool needs no entry; one with a narrower list gets this server's
 * wildcard, as adding any server does.
 */
export function addStationTools(form: AgentFormData): AgentFormData {
  const patterns = effectiveAgentToolPatterns(form);
  const everyTool = patterns.includes('*') || patterns.includes(`${ID}_*`);
  return {
    ...form,
    ...(everyTool ? {} : { toolsAvailableEdited: true }),
    tools: {
      ...form.tools,
      stationDefaults: true,
      available: everyTool ? form.tools.available : [...patterns, `${ID}_*`],
    },
  };
}

/**
 * The form's unsaved Station tools choices, as the save would write them,
 * for the Station's read. Entries of the Agent's other servers are left out:
 * they cannot change the answer, and the list stays short.
 */
export function stationToolsDraft(form: AgentFormData): AgentStationToolsDraft {
  // The tools alone: a form with no Agent id yet has no whole payload.
  const available = buildToolsPayload(form)?.available;
  const others = form.tools.mcpServers;
  return {
    connection: form.execution.agentConnectionId || null,
    stationDefaults: form.tools.stationDefaults ?? null,
    available:
      available?.filter(
        (entry) =>
          !others.some(
            (id) => entry.startsWith(`${id}_`) || entry.startsWith(`${id}/`),
          ),
      ) ?? null,
    mcpLoading: form.tools.mcpLoading ?? null,
    stationInstructions: form.tools.stationInstructions ?? null,
    browser: form.tools.browser === false ? false : null,
    prompt: form.prompt.trim().length > 0,
  };
}
