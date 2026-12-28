import type { MCPConnection } from '@kontourai/station-shared/mcp';
import { SdkError, SdkErrorCode } from '@modelcontextprotocol/client';

const TOOL_SILENCE_MS = 65 * 60_000;
const TOOL_LIMIT_MS = 12 * 60 * 60_000;

/** Only an Agent's tools/call gets this wait. Discovery and health probes keep their own limits. */
export async function callAgentTool(
  client: MCPConnection['client'],
  name: string,
  args: Record<string, unknown>,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  // The SDK checks maxTotalTimeout only when progress arrives. An independent
  // timer covers a last progress message just before the absolute deadline.
  const deadline = new AbortController();
  const timer = setTimeout(() => {
    deadline.abort(
      new SdkError(
        SdkErrorCode.RequestTimeout,
        'Tool call reached its time limit.',
      ),
    );
  }, TOOL_LIMIT_MS);
  try {
    return await client.callTool(
      { name, arguments: args },
      {
        signal: signal
          ? AbortSignal.any([signal, deadline.signal])
          : deadline.signal,
        timeout: TOOL_SILENCE_MS,
        resetTimeoutOnProgress: true,
        // A handler requests a token. Progress renews the wait without
        // forwarding the tool server's untrusted text to chat.
        onprogress: () => {},
      },
    );
  } finally {
    clearTimeout(timer);
  }
}
