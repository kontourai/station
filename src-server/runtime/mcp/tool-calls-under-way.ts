/**
 * Which tool server connections are running a tool right now. Some servers do
 * one thing at a time: during a call they answer nothing else, and closing
 * their connection ends the call while what it does may go on.
 */
interface ToolCall {
  startedAt: number;
  ended: Promise<void>;
}

const underWay = new WeakMap<object, Set<ToolCall>>();

/** Runs one tool call and notes it on its connection until it has ended. */
export async function trackToolCall<T>(
  connection: object,
  work: () => Promise<T>,
): Promise<T> {
  const running = work();
  const call: ToolCall = {
    startedAt: Date.now(),
    ended: running.then(
      () => undefined,
      () => undefined,
    ),
  };
  const calls = underWay.get(connection) ?? new Set();
  underWay.set(connection, calls.add(call));
  try {
    return await running;
  } finally {
    calls.delete(call);
  }
}

function callsOf(connection: unknown): ToolCall[] {
  return typeof connection === 'object' && connection !== null
    ? [...(underWay.get(connection) ?? [])]
    : [];
}

/** How long the longest call under way has been running. */
export function toolCallRunningMs(connection: unknown): number | undefined {
  const calls = callsOf(connection);
  return calls.length
    ? Date.now() - Math.min(...calls.map(({ startedAt }) => startedAt))
    : undefined;
}

/** Settles once no call is left; undefined when none is under way. */
export function toolCallsEnded(connection: unknown): Promise<void> | undefined {
  const calls = callsOf(connection);
  if (!calls.length) return undefined;
  return Promise.all(calls.map(({ ended }) => ended)).then(() =>
    toolCallsEnded(connection),
  );
}

/**
 * Closes a connection nothing new uses. While it runs a tool, that waits for
 * the tool, and `later` is told when it has closed or could not be.
 */
export function closeWhenIdle(
  connection: { disconnect(): Promise<void> },
  later: (error?: unknown) => void,
): Promise<void> | undefined {
  const ended = toolCallsEnded(connection);
  if (!ended) return connection.disconnect();
  void ended
    .then(() => connection.disconnect())
    .then(
      () => later(),
      (error: unknown) => later(error),
    );
  return undefined;
}
