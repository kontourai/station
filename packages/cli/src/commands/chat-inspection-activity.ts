import type { OrchestrationSequencedEvent } from '@kontourai/station-contracts/orchestration';

function fields(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function namedFiles(args: Record<string, unknown>) {
  const values = Array.isArray(args.changes)
    ? args.changes.map((change) => fields(change).path)
    : [args.path ?? args.file_path ?? args.filePath ?? args.notebook_path];
  const files = values.filter(
    (name): name is string =>
      typeof name === 'string' &&
      name.length > 0 &&
      name.length <= 512 &&
      !/[\p{Cc}\p{Cf}]/u.test(name),
  );
  return files.length
    ? {
        files: files.slice(0, 8),
        filesTruncated: files.length > 8 || files.length < values.length,
      }
    : {};
}

// ACP can use a complete shell command as the tool name. Only disclose a
// simple executable name, never argv, environment assignments or shell text.
function executable(command: unknown) {
  if (typeof command !== 'string') return;
  const token = command.trim().split(/\s+/, 1)[0];
  if (/^[a-zA-Z][\w.-]{0,63}$/.test(token)) return token;
}

/** An event summary never carries raw tool arguments, output or provider metadata. */
export function activityItem({
  event,
  sequence,
  elided,
}: OrchestrationSequencedEvent) {
  const fact = {
    sequence,
    elided,
    id: event.eventId,
    type: event.method,
    sessionId: event.threadId,
    turnId: event.turnId,
    createdAt: event.createdAt,
    engine: event.provider,
    actor: event.clientOrigin?.actor.kind,
    source: event.clientOrigin?.reported.surface,
  };
  if (event.method === 'turn.completed')
    return {
      ...fact,
      finishReason: event.finishReason,
      model:
        typeof event.metadata?.reportedModel === 'string'
          ? event.metadata.reportedModel
          : undefined,
    };
  if (event.method !== 'tool.started' && event.method !== 'tool.completed')
    return fact;
  const shell =
    event.toolKind === 'execute' ||
    event.toolName === 'shell_exec' ||
    event.toolName === 'Bash';
  const tool = /^[\w./:-]{1,128}$/.test(event.toolName)
    ? event.toolName
    : event.toolKind;
  const call = {
    ...fact,
    tool,
    toolKind: event.toolKind,
    toolCallId: event.toolCallId,
  };
  if (event.method === 'tool.completed') {
    const output = fields(event.output);
    return {
      ...call,
      status: event.status,
      exitCode:
        shell && Number.isInteger(output.exitCode)
          ? output.exitCode
          : undefined,
      durationMs:
        shell && Number.isFinite(output.durationMs)
          ? output.durationMs
          : undefined,
    };
  }
  const args = fields(event.arguments);
  if (shell) return { ...call, executable: executable(args.command) };
  if (
    event.toolKind &&
    ['read', 'edit', 'delete', 'move'].includes(event.toolKind)
  )
    return { ...call, ...namedFiles(args) };
  return call;
}
