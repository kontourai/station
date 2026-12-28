import { RuntimeConfigurationConflictError } from '../plugins/runtime-configuration-lease.js';
import type { ITool } from '../types.js';

const RUNTIME_GENERATION_GUARDED = Symbol('runtime-generation-guarded');
const RUNTIME_GENERATION_EXECUTE_WITHIN_LEASE = Symbol(
  'runtime-generation-execute-within-lease',
);

type RuntimeExecutableTool = {
  name: string;
  execute?: (input: any, options?: any) => unknown;
};

export async function executeRuntimeGenerationToolWithinLease<R>(
  tool: RuntimeExecutableTool,
  input: unknown,
  options?: unknown,
): Promise<R> {
  const executeWithinLease = (
    tool as RuntimeExecutableTool & {
      [RUNTIME_GENERATION_EXECUTE_WITHIN_LEASE]?: (
        input: unknown,
        options?: unknown,
      ) => Promise<R>;
    }
  )[RUNTIME_GENERATION_EXECUTE_WITHIN_LEASE];
  if (executeWithinLease) return executeWithinLease(input, options);
  if (!tool.execute) throw new Error(`Tool ${tool.name} cannot be executed`);
  return tool.execute(input, options) as R | Promise<R>;
}

// The configuration queue can release a long read before the tool finishes.
// Once dispatched, only the executor knows the outcome. A lease conflict on
// the way out must never tell the caller to repeat a possible side effect.
export async function runToolWithConfigurationLease<T>(
  withLease: (run: () => Promise<T>) => Promise<T>,
  execute: () => Promise<T>,
): Promise<T> {
  let started: Promise<T> | undefined;
  try {
    return await withLease(() => {
      started = execute();
      return started;
    });
  } catch (error) {
    if (!started || !(error instanceof RuntimeConfigurationConflictError))
      throw error;
    return started;
  }
}

async function waitForTool<T>(
  execute: () => Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  if (!signal) return execute();
  const stopped = () =>
    new DOMException('Stream aborted by client', 'AbortError');
  if (signal.aborted) throw stopped();
  let onStop!: () => void;
  const cancellation = new Promise<never>((_, reject) => {
    onStop = () => reject(stopped());
  });
  signal.addEventListener('abort', onStop, { once: true });
  try {
    // A non-cooperative executor may still finish. Observe its settlement
    // without sending a late answer to a stopped turn.
    return await Promise.race([cancellation, execute()]);
  } finally {
    signal.removeEventListener('abort', onStop);
  }
}

export function guardRuntimeGenerationTools<T extends ITool>(
  tools: T[],
  isCurrent: () => boolean,
  runWhenCurrent?: <R>(operation: () => Promise<R>) => Promise<R>,
): T[] {
  return tools.map((tool) => {
    if (
      (tool as T & { [RUNTIME_GENERATION_GUARDED]?: boolean })[
        RUNTIME_GENERATION_GUARDED
      ]
    ) {
      return tool;
    }
    const execute =
      typeof tool.execute === 'function' ? tool.execute.bind(tool) : undefined;
    return new Proxy(tool, {
      get(target, property, receiver) {
        if (property === RUNTIME_GENERATION_GUARDED) return true;
        if (property === RUNTIME_GENERATION_EXECUTE_WITHIN_LEASE && execute) {
          return async (input: unknown, options?: unknown) => {
            if (!isCurrent()) throw new RuntimeConfigurationConflictError();
            return execute(input, options);
          };
        }
        if (property !== 'execute' || !execute) {
          return Reflect.get(target, property, receiver);
        }
        return async (input: unknown, options?: unknown) => {
          if (!isCurrent()) throw new RuntimeConfigurationConflictError();
          const context = options as
            | {
                abortController?: AbortController;
                abortSignal?: AbortSignal;
                toolContext?: { abortSignal?: AbortSignal };
              }
            | undefined;
          const signal =
            context?.abortController?.signal ??
            context?.abortSignal ??
            context?.toolContext?.abortSignal;
          const operation = () =>
            waitForTool(() => execute(input, options), signal);
          if (!runWhenCurrent) return operation();
          return runToolWithConfigurationLease(runWhenCurrent, () => {
            if (!isCurrent()) throw new RuntimeConfigurationConflictError();
            return operation();
          });
        };
      },
    });
  });
}
