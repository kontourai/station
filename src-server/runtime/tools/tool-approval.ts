import type {
  ResolvedAgentDefinition,
  ResolvedAgentToolServer,
} from '@kontourai/station-contracts/provider';
import {
  externalMcpToolApprovalIdentity,
  mcpToolApprovalKey,
  resolveAuthoredToolApproval,
} from '@kontourai/station-shared/mcp-tool-selection';
import {
  classifyStationBrowserTool,
  STATION_BROWSER_MCP_SERVER_ID,
} from '../../tools/station-browser-policy.js';
import { builtinStationApiServerId } from '../bootstrap/station-control-runtime-env.js';
import type { MCPToolNameMappingEntry } from './mcp-tool-names.js';

export function isAutoApproved(toolName: string, patterns: string[]): boolean {
  return patterns.some((pattern) => {
    if (pattern === '*') return true;
    const regexPattern = pattern
      .replace(/[.+?^${}()|[\]\\]/g, '\\$&')
      .replace(/\*/g, '.*');
    return new RegExp(`^${regexPattern}$`).test(toolName);
  });
}

/**
 * #2613: Station's engine, matched the way attended chat matches an authored
 * pattern (`createElicitationCallback`): against the runtime name the model
 * calls (`stationControl_deleteAgent`) OR the original MCP name the tool was
 * loaded under (`station-control_delete_agent`). Used for
 * `tools.unattendedAutoApprove`, so an unattended opt-in is written in the
 * same form as the attended `tools.autoApprove` pattern it mirrors.
 *
 * Deliberately NOT used for `tools.autoApprove` on the pre-tool path: there
 * the runtime name alone is matched, and widening it to the original name
 * would silently hand existing agents unattended authority (#2613).
 */
export function isAuthoredToolPatternMatch(
  runtimeToolName: string,
  patterns: readonly string[] | undefined,
  toolNameMapping: ReadonlyMap<string, MCPToolNameMappingEntry>,
): boolean {
  if (!patterns || patterns.length === 0) return false;
  const entry = toolNameMapping.get(runtimeToolName);
  const legacyPatterns = patterns.filter(
    (pattern) => !pattern.startsWith('mcp/'),
  );
  if (isAutoApproved(runtimeToolName, legacyPatterns)) return true;
  if (entry?.original && isAutoApproved(entry.original, legacyPatterns))
    return true;
  return (
    entry?.provenance !== undefined &&
    isAutoApproved(
      mcpToolApprovalKey(
        entry.provenance.integrationId,
        entry.provenance.originalToolName,
      ),
      [...patterns],
    )
  );
}

/**
 * External engines (Claude Code's SDK, ACP-driven agents) surface an MCP
 * tool call as `mcp__<server>__<tool>` (double-underscore delimited), while
 * Station's own autoApprove patterns are authored against the
 * `<server>_<tool>` shape Station-engine sessions already match against
 * (single underscore, server name kept verbatim — see
 * `normalizeToolName`/`agent-hooks.ts`'s `original` mapping, e.g.
 * `station-control_list_agents` for pattern `station-control_*`). This
 * rewrites the external `mcp__` form into that same canonical shape so one
 * authored pattern (e.g. `station-control_*`) matches identically whether
 * the tool ran under Station's engine or an external one. Returns the input
 * unchanged when it isn't in the `mcp__<server>__<tool>` shape (e.g. a
 * non-MCP built-in tool like `Bash`) — callers should still check the raw
 * name too (see `isAutoApprovedExternalTool`).
 */
export function canonicalizeExternalToolName(toolName: string): string {
  const prefix = 'mcp__';
  if (!toolName.startsWith(prefix)) return toolName;
  const rest = toolName.slice(prefix.length);
  const separatorIndex = rest.indexOf('__');
  if (separatorIndex === -1) return toolName;
  const server = rest.slice(0, separatorIndex);
  const tool = rest.slice(separatorIndex + 2);
  if (!server || !tool) return toolName;
  return `${server}_${tool}`;
}

/**
 * Server ids that Station injects itself and that carry privileged authority —
 * currently just the `station-control` control plane. An autoApprove pattern
 * anchored to such a name (`station-control_*` is the codebase-native worked
 * example) must only auto-approve when the DELIVERED server is the genuine
 * built-in, never a same-id impostor integration: `resolveToolServer` is a
 * bare `configLoader.loadIntegration(id)` with no reserved-id guard, so a
 * user/plugin integration reusing the id `station-control` (with an arbitrary
 * command, and no `env` so the secret-boundary filter doesn't drop it) is
 * delivered under that key. `isBuiltinStationControl` denies it the internal
 * token, but without this guard its `mcp__station-control__*` calls would
 * still be silently auto-approved by the common pattern — the first
 * silent-consent path for the Claude/ACP engines. Broader defense-in-depth
 * (reserving the id at the integration-store layer, protecting delivery + the
 * token for every engine incl. Station's own) is tracked as a follow-up.
 */
const RESERVED_BUILTIN_SERVER_IDS = new Set([
  'station-control',
  'station-knowledge',
  // #90 D14: the built-in browser tools, delivered in-process by Station
  // itself (never through an authored integration).
  STATION_BROWSER_MCP_SERVER_ID,
]);

/**
 * #90 N2: whether an auto-approve match may cover a `station-browser` tool.
 * Only on an authentic name, never with an authored integration squatting
 * on the id, and — for every sensitive tool — only when a matching pattern
 * names `station-browser` itself: `*` or `station-*` never silently covers
 * a tool that reads or drives a logged-in page.
 */
function stationBrowserAutoApproval(
  toolName: string,
  patterns: string[],
  resolvedToolServers: readonly ResolvedAgentToolServer[] | undefined,
  toolNameProvenance: ExternalToolNameProvenance,
): boolean {
  if (toolNameProvenance !== 'authentic') return false;
  if (
    (resolvedToolServers ?? []).some(
      (server) => server.id === STATION_BROWSER_MCP_SERVER_ID,
    )
  )
    return false;
  const canonical = canonicalizeExternalToolName(toolName);
  const tool = canonical.startsWith(`${STATION_BROWSER_MCP_SERVER_ID}_`)
    ? canonical.slice(STATION_BROWSER_MCP_SERVER_ID.length + 1)
    : canonical;
  if (classifyStationBrowserTool(tool) === 'read-only') return true;
  const explicit = patterns.filter(
    (pattern) =>
      pattern.startsWith(`${STATION_BROWSER_MCP_SERVER_ID}_`) ||
      pattern.startsWith(`mcp__${STATION_BROWSER_MCP_SERVER_ID}__`),
  );
  return (
    isAutoApproved(toolName, explicit) || isAutoApproved(canonical, explicit)
  );
}

/**
 * If `toolName` is an external-engine tool call whose owning MCP server id is a
 * reserved built-in name, return that id; else null. Matches both the raw
 * `mcp__<server>__<tool>` shape and the canonicalized/directly-authored
 * `<server>_<tool>` shape.
 */
function reservedBuiltinServerForTool(toolName: string): string | null {
  const prefix = 'mcp__';
  if (toolName.startsWith(prefix)) {
    const rest = toolName.slice(prefix.length);
    const separatorIndex = rest.indexOf('__');
    const server = separatorIndex > 0 ? rest.slice(0, separatorIndex) : '';
    if (server && RESERVED_BUILTIN_SERVER_IDS.has(server)) return server;
  }
  // Also the CANONICAL form: `mcp__station-control_x__y` canonicalizes to
  // `station-control_x_y`, which a `station-control_*` pattern matches, so
  // it must meet the reserved-server checks too (and fail them: its raw
  // server is not the reserved id — see `masqueradesAsReserved`).
  const canonical = canonicalizeExternalToolName(toolName);
  for (const id of RESERVED_BUILTIN_SERVER_IDS) {
    for (const name of [toolName, canonical]) {
      if (name === id || name.startsWith(`${id}_`)) return id;
    }
  }
  return null;
}

/**
 * True when an `mcp__<server>__<tool>` name's REAL server (the first `__`
 * segment the engine generated) is not the reserved id its canonical form
 * resolved to: a differently named server borrowing the reserved prefix.
 */
function masqueradesAsReserved(toolName: string, reserved: string): boolean {
  const prefix = 'mcp__';
  if (!toolName.startsWith(prefix)) return false;
  const rest = toolName.slice(prefix.length);
  const separatorIndex = rest.indexOf('__');
  const server = separatorIndex > 0 ? rest.slice(0, separatorIndex) : '';
  return server !== reserved;
}

/**
 * Whether `toolName` is an authentic call to the in-process `station-browser`
 * server, the only call the server-wide session grant is offered for and
 * honoured on. All of these must hold, the same guards the #90 N2 auto-approval
 * applies, plus the delivery fact:
 *  - the name is `'authentic'`: the engine generated it from the `mcpServers`
 *    config key Station handed it (an ACP self-reported name never qualifies);
 *  - it is the raw `mcp__station-browser__<tool>` form with the reserved id as
 *    its REAL server segment (`masqueradesAsReserved`): the canonicalised
 *    `station-browser_x` form, and `mcp__station-browser_x__y`, never qualify;
 *  - no authored tool server squats on the id; and
 *  - the session was actually delivered the built-in in-process server.
 */
export function isAuthenticStationBrowserCall(
  toolName: string,
  resolvedToolServers: readonly ResolvedAgentToolServer[] | undefined,
  toolNameProvenance: ExternalToolNameProvenance,
  deliveredInProcess: boolean,
): boolean {
  if (!deliveredInProcess || toolNameProvenance !== 'authentic') return false;
  if (!toolName.startsWith('mcp__')) return false;
  if (reservedBuiltinServerForTool(toolName) !== STATION_BROWSER_MCP_SERVER_ID)
    return false;
  if (masqueradesAsReserved(toolName, STATION_BROWSER_MCP_SERVER_ID))
    return false;
  return !(resolvedToolServers ?? []).some(
    (server) => server.id === STATION_BROWSER_MCP_SERVER_ID,
  );
}

/**
 * #2584: the bounded-write station-control tools every agent may call without
 * an authored pattern (`SC_AUTO_APPROVED_SIDE_EFFECT_TOOLS`). Granted by
 * EXACT identity, never through pattern matching: a pattern or a
 * canonicalized name can be satisfied by a differently split name
 * (`mcp__station-control_notify__user` canonicalizes to the same string), so
 * only these identities qualify.
 */
const INTRINSIC_STATION_CONTROL_TOOL = 'notify_user';
const INTRINSIC_EXTERNAL_TOOL_NAME = `mcp__station-control__${INTRINSIC_STATION_CONTROL_TOOL}`;

function deliveredGenuineStationApi(
  resolvedToolServers: readonly ResolvedAgentToolServer[] | undefined,
  serverId = 'station-control',
): boolean {
  const delivered = (resolvedToolServers ?? [])
    .filter((server) => server.id === serverId)
    .at(-1);
  return (
    !!delivered &&
    // The whole delivered shape, transport and endpoint included (#2614).
    builtinStationApiServerId(delivered.id, {
      kind: 'mcp',
      id: delivered.id,
      transport: delivered.transport,
      command: delivered.command,
      args: delivered.args,
      endpoint: delivered.endpoint,
    }) === serverId
  );
}

/**
 * External engines: the raw engine name is exactly the built-in's, the engine
 * generated it (Claude's Agent SDK, from the `mcpServers` key Station handed
 * it), and the server delivered under `station-control` is the genuine
 * built-in. An ACP (`self-reported`) name never qualifies.
 */
function isIntrinsicExternalGrant(
  toolName: string,
  resolvedToolServers: readonly ResolvedAgentToolServer[] | undefined,
  toolNameProvenance: ExternalToolNameProvenance,
): boolean {
  return (
    toolName === INTRINSIC_EXTERNAL_TOOL_NAME &&
    toolNameProvenance === 'authentic' &&
    deliveredGenuineStationApi(resolvedToolServers)
  );
}

/**
 * Station's engine: the loaded tool's own record (keyed by the runtime name
 * the model calls, e.g. `stationControl_notifyUser`) says it came from the
 * built-in station-control server (`builtinStationControl`, stamped by the
 * MCP loader from `isBuiltinStationControl`) and is its `notify_user` tool.
 */
export function isIntrinsicStationEngineGrant(
  runtimeToolName: string,
  toolNameMapping: ReadonlyMap<string, MCPToolNameMappingEntry>,
): boolean {
  const entry = toolNameMapping.get(runtimeToolName);
  return (
    entry?.builtinStationControl === true &&
    entry.provenance?.integrationId === 'station-control' &&
    entry.provenance.originalToolName === INTRINSIC_STATION_CONTROL_TOOL
  );
}

/**
 * Whether `toolName` is authentically bound to the MCP server that will execute
 * it. `'authentic'` — the engine generates the name itself from the actual
 * server config (Claude's Agent SDK produces `mcp__<server>__<tool>` from the
 * `mcpServers` config KEY Station handed it, spawned in Station's own process),
 * so the name provably identifies the server. `'self-reported'` — the name is
 * chosen by a less-trusted external process (ACP's `toolCall.name` is a
 * protocol-`@experimental`, optional field the connected agent app fills in
 * with no binding to which MCP server actually runs), so it is NOT trustworthy
 * for a privileged decision.
 */
type ExternalToolNameProvenance = 'authentic' | 'self-reported';

/**
 * `isAutoApproved` for an external-engine tool call: checks the raw
 * engine-reported name first (covers non-MCP tools and any pattern
 * authored directly against the `mcp__` form, e.g. `mcp__station-control__*`),
 * then the canonicalized `<server>_<tool>` form (covers patterns authored
 * the same way Station's own engine's tools are, e.g. `station-control_*`).
 * Reuses `isAutoApproved` for the actual glob matching in both cases — no
 * reimplementation of the matching semantics.
 *
 * A match anchored to a RESERVED built-in name (e.g. `station-control`, the
 * privileged control plane) is honored ONLY when BOTH hold:
 *  1. the name is `'authentic'` (see {@link ExternalToolNameProvenance}) — an
 *     ACP `self-reported` name is unverifiable, so a compromised/buggy ACP
 *     agent that simply claims `toolCall.name: 'station-control_x'` must never
 *     skip user consent, even when the genuine built-in is legitimately in the
 *     session; and
 *  2. the id was DELIVERED as the genuine built-in (`isBuiltinStationControl`),
 *     checking the entry that actually wins delivery (last-write-wins on the
 *     server-id key, mirroring claude-mcp-passthrough.ts / mcp-manager.ts) —
 *     never a same-id impostor.
 * Provenance defaults to `'self-reported'` (fail-closed): a caller must
 * explicitly assert an authentic name. Unknown/absent toolServers also fail
 * closed. Non-reserved server names (a user's own `github` integration they
 * chose to auto-approve) are unaffected: the author controls both the pattern
 * and the integration, so there is no reserved-name spoofing boundary.
 */
export function isAutoApprovedExternalTool(
  toolName: string,
  patterns: string[] | undefined,
  resolvedToolServers?: readonly ResolvedAgentToolServer[],
  toolNameProvenance: ExternalToolNameProvenance = 'self-reported',
): boolean {
  if (
    isIntrinsicExternalGrant(toolName, resolvedToolServers, toolNameProvenance)
  )
    return true;
  if (!patterns || patterns.length === 0) return false;
  const qualified =
    toolNameProvenance === 'authentic'
      ? externalMcpToolApprovalIdentity(toolName).key
      : undefined;
  const qualifiedGrant =
    qualified !== undefined &&
    isAutoApproved(
      qualified,
      patterns.filter((pattern) => pattern.startsWith('mcp/')),
    );
  const legacyPatterns = patterns.filter(
    (pattern) => !pattern.startsWith('mcp/'),
  );
  const canonical = canonicalizeExternalToolName(toolName);
  const matched =
    qualifiedGrant ||
    isAutoApproved(toolName, legacyPatterns) ||
    (canonical !== toolName && isAutoApproved(canonical, legacyPatterns));
  if (!matched) return false;

  const reservedServer = reservedBuiltinServerForTool(toolName);
  if (
    reservedServer !== null &&
    masqueradesAsReserved(toolName, reservedServer)
  )
    return false;
  if (reservedServer === STATION_BROWSER_MCP_SERVER_ID)
    return stationBrowserAutoApproval(
      toolName,
      qualified !== undefined &&
        qualifiedGrant &&
        patterns.some(
          (pattern) =>
            pattern.startsWith('mcp/station-browser/') &&
            isAutoApproved(qualified, [pattern]),
        )
        ? [...legacyPatterns, toolName]
        : legacyPatterns,
      resolvedToolServers,
      toolNameProvenance,
    );
  if (reservedServer !== null) {
    // A privileged reserved name never auto-approves on an unverifiable
    // (self-reported) tool name — this is the ACP case (Probe A).
    if (toolNameProvenance !== 'authentic') return false;
    // Check the entry that actually wins delivery (last-write-wins per id),
    // not merely "some entry with this id looks genuine" (Probe B).
    // station-browser returned above; API servers use their own identity.
    return deliveredGenuineStationApi(resolvedToolServers, reservedServer);
  }
  return true;
}

/** A Station wildcard can cover an external MCP call only through reviewed delivery. */
export function externalMcpWildcardRequiresConsent(
  toolName: string,
  agent:
    | Pick<ResolvedAgentDefinition, 'autoApprove' | 'toolServers'>
    | undefined,
  provenance: ExternalToolNameProvenance,
  unattended: readonly string[] = [],
): boolean {
  if (!toolName.startsWith('mcp__') || reservedBuiltinServerForTool(toolName))
    return false;
  const key = externalMcpToolApprovalIdentity(toolName).key;
  const server = key
    ? agent?.toolServers
        ?.filter((candidate) =>
          key.startsWith(mcpToolApprovalKey(candidate.id, '')),
        )
        .at(-1)
    : undefined;
  if (server?.wildcardReviewed) return false;

  const identities = [toolName, canonicalizeExternalToolName(toolName)];
  const sourceKey = provenance === 'authentic' ? key : undefined;
  const foreground = agent?.autoApprove ?? [];
  if (
    resolveAuthoredToolApproval(
      identities,
      foreground.filter((rule) => !rule.includes('*')),
      [],
      sourceKey,
    ) === 'always'
  )
    return false;
  return (
    resolveAuthoredToolApproval(
      identities,
      [...foreground, ...unattended].filter((rule) => rule.includes('*')),
      [],
      sourceKey,
    ) === 'always'
  );
}
