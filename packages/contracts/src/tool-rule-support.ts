type RuleKind = 'named' | 'wildcard' | 'mcpPath' | 'reservedServer';
type RuleCoverage = 'eligible-calls' | 'permission-hook' | 'unsupported';

const SELF_REPORTED_RULES: Record<RuleKind, RuleCoverage> = {
  named: 'permission-hook',
  wildcard: 'permission-hook',
  mcpPath: 'unsupported',
  reservedServer: 'unsupported',
};

/** Coverage on the adapter's actual tool-policy path, subject to higher-priority policy. */
const ADAPTER_TOOL_RULE_SUPPORT: Readonly<
  Partial<Record<string, Readonly<Record<RuleKind, RuleCoverage>>>>
> = {
  station: {
    named: 'eligible-calls',
    wildcard: 'eligible-calls',
    mcpPath: 'eligible-calls',
    reservedServer: 'eligible-calls',
  },
  claude: {
    named: 'permission-hook',
    wildcard: 'permission-hook',
    mcpPath: 'permission-hook',
    reservedServer: 'permission-hook',
  },
  acp: SELF_REPORTED_RULES,
  opencode: SELF_REPORTED_RULES,
};

export const STATION_BROWSER_MCP_SERVER_ID = 'station-browser';

export const RESERVED_BUILTIN_SERVER_IDS: readonly string[] = Object.freeze([
  'station-control',
  'station-knowledge',
  STATION_BROWSER_MCP_SERVER_ID,
]);

export function adapterToolRuleSupport(
  engineId: string,
  pattern: string,
  boundToolPreviewEnabled = false,
): RuleCoverage {
  if (engineId === 'codex') {
    // Bound calls carry the Station-owned server identity. Native Codex calls
    // and authored MCP calls never pass through this policy path.
    return boundToolPreviewEnabled &&
      (pattern === '*' ||
        /^(?:mcp\/(?:station-browser|station-control)\/|mcp__(?:station-browser|station-control)__|(?:station-browser|station-control)_).+/.test(
          pattern,
        ))
      ? 'permission-hook'
      : 'unsupported';
  }
  const kind = pattern.startsWith('mcp/')
    ? 'mcpPath'
    : RESERVED_BUILTIN_SERVER_IDS.some(
          (id) =>
            pattern === id ||
            pattern.startsWith(`${id}_`) ||
            pattern.startsWith(`mcp__${id}__`),
        )
      ? 'reservedServer'
      : pattern.includes('*')
        ? 'wildcard'
        : 'named';
  return ADAPTER_TOOL_RULE_SUPPORT[engineId]?.[kind] ?? 'unsupported';
}
