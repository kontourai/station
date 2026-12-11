type RuleKind = 'named' | 'wildcard' | 'mcpPath' | 'reservedServer';
type RuleCoverage = 'eligible-calls' | 'permission-hook' | 'unsupported';

const SELF_REPORTED_RULES: Record<RuleKind, RuleCoverage> = {
  named: 'permission-hook',
  wildcard: 'permission-hook',
  mcpPath: 'unsupported',
  reservedServer: 'unsupported',
};

/** Coverage on the adapter's actual tool-policy path, subject to higher-priority policy. */
export const ADAPTER_TOOL_RULE_SUPPORT: Partial<
  Record<string, Record<RuleKind, RuleCoverage>>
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

const RESERVED_SERVERS = [
  'station-control',
  'station-knowledge',
  'station-browser',
];

export function adapterToolRuleSupport(
  engineId: string,
  pattern: string,
): RuleCoverage {
  const kind = pattern.startsWith('mcp/')
    ? 'mcpPath'
    : RESERVED_SERVERS.some(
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
