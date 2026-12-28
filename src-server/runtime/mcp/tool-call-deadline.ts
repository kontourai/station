import type {
  MCPConnection,
  MCPElicitationRoute,
} from '@kontourai/station-shared/mcp';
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

/**
 * An input_required form is answered by a second SDK request. Aborting the
 * wire call at the same instant as the turn would suppress its cancel reply.
 * End the turn immediately, but give that reply a bounded chance to leave.
 */
export function callAgentToolWithForm(
  route: MCPElicitationRoute,
  signal: AbortSignal,
  run: (answer: MCPElicitationRoute, wire: AbortSignal) => Promise<unknown>,
): Promise<unknown> {
  signal.throwIfAborted();
  const wire = new AbortController();
  let open = 0;
  let grace: ReturnType<typeof setTimeout> | undefined;
  let rejectStop!: (error: Error) => void;
  const stopped = new Promise<never>((_, reject) => {
    rejectStop = reject;
  });
  const stop = () => {
    rejectStop(new DOMException('Stream aborted by client', 'AbortError'));
    const abort = () => wire.abort(signal.reason);
    if (open) {
      grace = setTimeout(abort, 1000);
      grace.unref?.();
    } else abort();
  };
  const answer: MCPElicitationRoute = async (request) => {
    signal.throwIfAborted();
    open++;
    try {
      const result = await route(request);
      return signal.aborted ? { action: 'cancel' } : result;
    } finally {
      open--;
    }
  };
  signal.addEventListener('abort', stop, { once: true });
  const call = async () => {
    try {
      return await run(answer, wire.signal);
    } finally {
      signal.removeEventListener('abort', stop);
      clearTimeout(grace);
    }
  };
  return Promise.race([stopped, call()]);
}
