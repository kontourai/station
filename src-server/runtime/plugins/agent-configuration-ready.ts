import { isDeepStrictEqual } from 'node:util';
import { raceWithSignal } from '../../utils/bounded-async.js';
import type { RuntimeContext } from '../types.js';
import { RuntimeConfigurationConflictError } from './runtime-configuration-lease.js';

const MAX_WAIT_MS = 20_000;
export class AgentReloadTimeoutError extends RuntimeConfigurationConflictError {}

/**
 * A start can wait for a writer already publishing Agents. It cannot retry
 * preparation or use an old lease. Callers still take their normal lease and
 * check access after this wait. A stopped request never cancels the writer.
 */
export async function waitForAgentConfiguration(
  ctx: Pick<RuntimeContext, 'agentConfigurationReload' | 'agentSpecs'>,
  runtimeSlug: string | undefined,
  signal?: AbortSignal,
  deadline = Infinity,
): Promise<boolean> {
  signal?.throwIfAborted();
  let pending = ctx.agentConfigurationReload?.();
  if (!pending) return false;
  const before = runtimeSlug ? ctx.agentSpecs.get(runtimeSlug) : undefined;
  const until = Math.min(deadline, Date.now() + MAX_WAIT_MS);
  const remaining = until - Date.now();
  if (remaining <= 0) throw new AgentReloadTimeoutError();
  const timeout = new AbortController();
  const stop = signal
    ? AbortSignal.any([signal, timeout.signal])
    : timeout.signal;
  const timer = setTimeout(
    () => timeout.abort(new AgentReloadTimeoutError()),
    remaining,
  );
  try {
    while (pending) {
      await raceWithSignal(pending, stop);
      stop.throwIfAborted();
      if (Date.now() >= until) throw new AgentReloadTimeoutError();
      pending = ctx.agentConfigurationReload?.();
    }
  } finally {
    clearTimeout(timer);
  }
  if (
    runtimeSlug &&
    !isDeepStrictEqual(before, ctx.agentSpecs.get(runtimeSlug))
  )
    throw new RuntimeConfigurationConflictError();
  return true;
}
