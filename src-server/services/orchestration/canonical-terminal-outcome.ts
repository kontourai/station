import {
  isAcpFamilyEngine,
  PROVIDER_CODEX,
} from '@kontourai/station-contracts/provider';

export { canonicalTerminalOutcome } from '@kontourai/station-contracts/runtime-events';

import type { UsageTerminalEngine } from '@kontourai/station-contracts/usage-export';

/**
 * SQL prefilter over `orchestration_events e` for the same rule. It is a
 * superset guard only; every selected row is still classified by
 * {@link canonicalTerminalOutcome}, so the two cannot silently diverge.
 */
export const CANONICAL_TERMINAL_EVENT_SQL = `(e.method IN ('turn.completed', 'turn.aborted')
  OR (e.method = 'runtime.error' AND e.turn_id IS NOT NULL
      AND NOT (e.provider = '${PROVIDER_CODEX}' AND json_valid(e.payload)
               AND COALESCE(json_extract(e.payload, '$.retriable'), 0) = 1)))`;

const ENGINES: readonly UsageTerminalEngine[] = [
  'station',
  'acp',
  'bedrock',
  'claude',
  'codex',
  'muse',
  'ollama',
];
/**
 * Engine family only; an unrecognized provider id is never released verbatim.
 * An engine that runs saved ACP connections (`opencode`) counts as `acp`, as
 * its chats did before it existed, so a Feature Preview never moves them.
 */
export function terminalEngineFamily(provider: string): UsageTerminalEngine {
  if (isAcpFamilyEngine(provider)) return 'acp';
  return (ENGINES as readonly string[]).includes(provider)
    ? (provider as UsageTerminalEngine)
    : 'other';
}
