import {
  APPROVAL_MODE_OPTIONS,
  type ApprovalMode,
  CODEX_DEFAULT_APPROVAL_DESCRIPTION,
} from './approvalMode';

// Home needs only the Codex default. The picker and account settings load
// the engine-specific descriptions and fall back to APPROVAL_MODE_OPTIONS
// for modes without a special guarantee (archive#727, #1545).
const ACP_FULL_ACCESS_DESCRIPTION =
  'Approves ordinary requests automatically. Engine rules and required approvals still apply.';

const ENGINE_MODE_DESCRIPTIONS: Partial<
  Record<ApprovalMode, Partial<Record<string, string>>>
> = {
  auto: {
    codex:
      "Agent requests approval at its own discretion; Codex's configured reviewer may approve sandbox escalations automatically. File writes stay sandboxed to the workspace.",
    claude: 'File edits auto-approved; other actions still ask.',
    antigravity: 'Station allows file edit requests. Other requests still ask.',
    // #3290: Station answers OpenCode's requests; only edits are allowed.
    opencode:
      'File edits run on their own; shell commands, web access and MCP tools still ask.',
  },
  never: {
    acp: ACP_FULL_ACCESS_DESCRIPTION,
    antigravity: ACP_FULL_ACCESS_DESCRIPTION,
    // #3290: nothing asks; the built-in subagents may run (their rules cannot
    // ask either); plan mode's own edit block stays.
    opencode:
      'With full access granted, permitted actions run without approval prompts. Questions, plan exits and network-host requests may still ask. Without a grant, Station applies Auto, so some actions still ask. Plan mode still blocks most edits.',
  },
  'connection-default': {
    antigravity: 'Uses Antigravity’s permission settings.',
    // #3290 (owner decision): Station sends OpenCode no mode until it takes
    // over, as with Claude and Codex (`resolveDefaultPick`).
    opencode:
      "Uses OpenCode's own permission settings until you pick a mode here. After that, Default means Ask first.",
    codex: CODEX_DEFAULT_APPROVAL_DESCRIPTION,
  },
  ask: {
    codex:
      'Codex asks about untrusted commands; its configured reviewer may approve sandbox escalations automatically.',
    // #1545: Station imposes no approval floor over Claude's own permission
    // flow in this mode, so the copy has to name whose rules can skip an
    // approval. It says "and this workspace's" because Station sets no
    // `settingSources` (claude-adapter.ts, accepted gap): a workspace the
    // operator has trusted in Claude Code has its checked-in
    // `.claude/settings.json` in the cascade too. An earlier draft said "only
    // your user-level Claude settings apply", which was true only while the
    // narrowing was in place — do not restore that wording without it.
    claude:
      "Claude asks before tool calls its own rules don't already allow — your Claude settings and a trusted workspace's both count.",
    // #3290: Station launches OpenCode asking before every action that is
    // not a read, whatever the user's own OpenCode rules allow.
    opencode:
      'Asks before shell commands, file edits, web access, MCP tools and files outside the project. Reads run on their own.',
  },
};

export function approvalModeDescription(
  mode: ApprovalMode,
  engineId?: string | null,
): string {
  const engineCopy = engineId && ENGINE_MODE_DESCRIPTIONS[mode]?.[engineId];
  if (engineCopy) return engineCopy;
  return (
    APPROVAL_MODE_OPTIONS.find((option) => option.value === mode)
      ?.description ?? ''
  );
}
