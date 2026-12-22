import {
  type DestructiveCommandVerdict,
  destructiveCommandVerdict,
} from './destructive-commands.js';
import { destructiveRefusalRecorder } from './destructive-refusal-record.js';

/**
 * #256 at an approval request Station answers itself (Codex, Copilot, Muse,
 * and an ACP or OpenCode session with no staged policy). A wipe is refused
 * and recorded in every mode. `ask`: only a person answers this one, never a
 * standing grant. It is not raised under Autopilot, or where nobody would be
 * asked: the ordinary answer then stands, as in the staged policy.
 */
export type DestructiveRequestGuard = (request: {
  threadId: string;
  agentSlug?: string;
  toolName: string;
  command: unknown;
  cwd?: string;
  /** A delegated session in which nobody may approve. */
  denyApprovals?: boolean;
}) => { decision: 'refuse'; reason: string } | { decision: 'ask' } | undefined;

export function refusalReason(verdict: DestructiveCommandVerdict): string {
  return `Station refused this command: it ${verdict.why}. Station refuses this in every approval mode. Name the exact folder to delete instead.`;
}

export function destructiveRequestGuard(
  home: () => string,
  /** Whether a person would answer now; without it, one would. */
  personAnswers: (threadId: string) => boolean = () => true,
): DestructiveRequestGuard {
  const record = destructiveRefusalRecorder(home);
  return ({ threadId, agentSlug, toolName, command, cwd, denyApprovals }) => {
    const verdict = destructiveCommandVerdict({ command }, cwd ? { cwd } : {});
    if (!verdict) return undefined;
    if (verdict.action === 'ask')
      return denyApprovals || !personAnswers(threadId)
        ? undefined
        : { decision: 'ask' };
    try {
      record({
        verdict,
        tool: { toolName },
        invocation: { agentSlug: agentSlug ?? '', conversationId: threadId },
      });
    } catch {
      // The refusal stands whether or not it could be written down.
    }
    return { decision: 'refuse', reason: refusalReason(verdict) };
  };
}
