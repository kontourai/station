import type { InvocationContext, ToolCallContext } from '../runtime/types.js';
import {
  commandOfToolCall,
  type DestructiveCommandVerdict,
} from './destructive-commands.js';
import { SecurityAuditLog } from './security-audit-log.js';

const logs = new Map<string, SecurityAuditLog>();

/**
 * #256: writes a refused command to the security audit log with what asked
 * for it: the Agent, its conversation and, for delegated or unattended work,
 * what that work belongs to. Best effort: a failed write never undoes a
 * refusal. The log redacts and bounds every field.
 */
export function destructiveRefusalRecorder(home: () => string) {
  return ({
    verdict,
    tool,
    invocation,
  }: {
    verdict: DestructiveCommandVerdict;
    tool: Pick<ToolCallContext, 'toolName' | 'toolArgs'>;
    invocation: Pick<
      InvocationContext,
      'agentSlug' | 'conversationId' | 'delegation' | 'unattendedPrincipal'
    >;
  }): void => {
    const homeDir = home();
    let log = logs.get(homeDir);
    if (!log) logs.set(homeDir, (log = new SecurityAuditLog(homeDir)));
    const command = commandOfToolCall(tool.toolArgs);
    const origin = invocation.unattendedPrincipal
      ? ` origin=${invocation.unattendedPrincipal.kind}`
      : invocation.delegation
        ? ' origin=delegation'
        : '';
    void log.recordBestEffort({
      category: 'policy',
      action: 'destructive-command.refused',
      severity: 'critical',
      actor: `agent:${invocation.agentSlug || 'none'}`,
      ...(invocation.conversationId
        ? { subject: `conversation:${invocation.conversationId}` }
        : {}),
      detail: `rule=${verdict.ruleId} tool=${tool.toolName}${origin} command=${typeof command === 'string' ? command : (command?.join(' ') ?? '')}`,
    });
  };
}
