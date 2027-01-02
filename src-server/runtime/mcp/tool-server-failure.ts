import type { ToolServerConnectionStatus } from './tool-server-connections.js';

export function classifyMCPError(error: unknown): string {
  const name =
    error instanceof Error ? error.constructor?.name.toLowerCase() : '';
  const message = error instanceof Error ? error.message.toLowerCase() : '';
  if (name.includes('timeout') || message.includes('timed out'))
    return 'timeout';
  if (
    name.includes('protocol') ||
    message.includes('protocol') ||
    message.includes('json-rpc')
  ) {
    return 'protocol';
  }
  if (
    name.includes('spawn') ||
    message.includes('enoent') ||
    message.includes('connection') ||
    message.includes('fetch')
  ) {
    return 'transport';
  }
  return 'unknown';
}

export function publicMCPConnectionError(
  toolId: string,
  errorClass: string,
): string {
  const recovery =
    errorClass === 'timeout'
      ? 'The server did not respond in time.'
      : errorClass === 'protocol'
        ? 'The server did not complete MCP negotiation.'
        : 'The server command or endpoint could not be reached.';
  return `Could not connect to integration '${toolId}'. ${recovery} Check its setup and credentials.`;
}

/** The status an Agent's health shows for a server that could not be reached. */
export function failedToolServerStatus(
  toolId: string,
  error: unknown,
): ToolServerConnectionStatus {
  return {
    connected: false,
    error: publicMCPConnectionError(toolId, classifyMCPError(error)),
  };
}
