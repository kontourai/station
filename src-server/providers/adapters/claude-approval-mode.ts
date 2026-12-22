import type { PermissionMode } from '@anthropic-ai/claude-agent-sdk';
import type { ApprovalMode } from '@kontourai/station-contracts/provider';
import { readApprovalMode } from '@kontourai/station-contracts/provider';

const CLAUDE_APPROVAL_MODE_MAP: Record<
  Exclude<ApprovalMode, 'connection-default'>,
  PermissionMode
> = {
  // Claude Code's own default mode: the engine asks before tool calls its own
  // rules and classifier do not already allow. Not "ask before every tool
  // call": its read-only-command classifier allows some calls outright, and so
  // do allow rules in the operator's own `~/.claude/settings.json`. Allow
  // rules in the workspace's settings files are held until a person approves
  // the file (#6861, claude-workspace-rules.ts); its deny and ask rules, and
  // everything else in it, apply from the start.
  ask: 'default',
  // Auto-accept file edits within the workspace; still ask before
  // anything riskier (e.g. shell commands outside that boundary). The hook
  // states no opinion here either, so this is the engine's own behavior.
  auto: 'acceptEdits',
  // Never ask; the agent runs fully autonomously. Requires
  // `allowDangerouslySkipPermissions: true` in Options — see
  // claude-adapter.ts's session-start/sendTurn wiring, which is the only
  // place that flag can be granted (the SDK forbids setting it mid-session).
  never: 'bypassPermissions',
};

/**
 * Reads `approvalMode` out of a `modelOptions` bag and maps it to Claude
 * Code's native `PermissionMode`. Returns `undefined` for
 * `'connection-default'` (or an absent/unrecognized mode) so callers can fall
 * back to their own existing default without this module asserting one.
 */
export function resolveClaudePermissionMode(
  modelOptions?: Record<string, unknown>,
): PermissionMode | undefined {
  const mode = readApprovalMode(modelOptions);
  if (!mode || mode === 'connection-default') return undefined;
  return CLAUDE_APPROVAL_MODE_MAP[mode];
}

/**
 * Reverse mapping used only to tell the client what Station-level
 * `ApprovalMode` a live `PermissionMode` corresponds to, so a rejected
 * mid-session escalation (see claude-adapter.ts sendTurn) can report which
 * mode is *actually* still in effect. `'plan'` has no `ApprovalMode`
 * analog (it predates this feature and isn't reachable through the
 * composer chip), so it intentionally maps to `undefined`.
 */
export function mapPermissionModeToApprovalMode(
  mode: PermissionMode | undefined,
): ApprovalMode | undefined {
  switch (mode) {
    case 'default':
      return 'ask';
    case 'acceptEdits':
      return 'auto';
    case 'bypassPermissions':
      return 'never';
    // Claude's own classifier Auto (`defaultMode: "auto"` in settings).
    // Station's composer Auto still *sends* acceptEdits; this inbound map
    // only reports what the engine applied when Station sent no override.
    case 'auto':
      return 'auto';
    default:
      return undefined;
  }
}
