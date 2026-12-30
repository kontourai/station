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
  form?: {
    route: MCPElicitationRoute;
    withElicitationRoute: NonNullable<MCPConnection['withElicitationRoute']>;
  },
) {
  signal?.throwIfAborted();
  const deadline = new AbortController();
  const wire = signal
    ? AbortSignal.any([signal, deadline.signal])
    : deadline.signal;
  const expire = () =>
    deadline.abort(
      new SdkError(
        SdkErrorCode.RequestTimeout,
        'Tool call reached its time limit.',
      ),
    );
  const cap = setTimeout(expire, TOOL_LIMIT_MS);
  // The SDK gives input_required a fresh leg after the answer. Older peers
  // ask on the original leg, whose SDK timeout cannot be paused. For a call
  // that can show forms, Station therefore owns its silence clock.
  let silence: ReturnType<typeof setTimeout> | undefined;
  let open = 0;
  let finished = false;
  const renew = () => {
    if (!form || open || finished || wire.aborted) return;
    clearTimeout(silence);
    silence = setTimeout(expire, TOOL_SILENCE_MS);
  };
  const run = () =>
    client.callTool(
      { name, arguments: args },
      {
        signal: wire,
        timeout: form ? TOOL_LIMIT_MS : TOOL_SILENCE_MS,
        resetTimeoutOnProgress: true,
        onprogress: renew,
      },
    );
  try {
    if (!form) return await run();
    renew();
    return await form.withElicitationRoute(async (request) => {
      wire.throwIfAborted();
      open++;
      clearTimeout(silence);
      try {
        return await form.route({
          ...request,
          signal: AbortSignal.any([request.signal, wire]),
        });
      } finally {
        open--;
        renew();
      }
    }, run);
  } finally {
    finished = true;
    clearTimeout(silence);
    clearTimeout(cap);
    // If a legacy peer ended the call while a question was open, retire it too.
    if (open) deadline.abort();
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
