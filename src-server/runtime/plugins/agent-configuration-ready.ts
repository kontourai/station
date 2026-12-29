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
  ctx: Pick<
    RuntimeContext,
    | 'agentConfigurationReload'
    | 'agentSpecs'
    | 'getAgentConfigurationRevision'
    | 'assistantEngineState'
    | 'settleBuiltinEngine'
    | 'waitForAgentTools'
  >,
  runtimeSlug: string | undefined,
  signal?: AbortSignal,
  deadline = Infinity,
  options?: { waitForTools: true },
): Promise<boolean> {
  signal?.throwIfAborted();
  const assistant =
    runtimeSlug === 'default' ? ctx.assistantEngineState?.() : undefined;
  let pending = ctx.agentConfigurationReload?.();
  const tools = options?.waitForTools && runtimeSlug && ctx.waitForAgentTools;
  if (!pending && !assistant?.undecided && !tools) return false;
  const before = runtimeSlug ? ctx.agentSpecs.get(runtimeSlug) : undefined;
  const revision = tools ? ctx.getAgentConfigurationRevision() : undefined;
  let waited = Boolean(pending || assistant?.undecided);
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
    if (tools && runtimeSlug) {
      await raceWithSignal(tools.call(ctx, runtimeSlug), stop);
      // A writer can finish entirely during the tool wait.
      if (revision !== ctx.getAgentConfigurationRevision()) waited = true;
      pending = ctx.agentConfigurationReload?.() ?? pending;
    }
    // The first engine lookup can be running before its writer has even
    // entered the queue. Stop abandons only this caller's wait.
    if (assistant?.undecided && ctx.settleBuiltinEngine) {
      await raceWithSignal(ctx.settleBuiltinEngine(), stop);
      pending = ctx.agentConfigurationReload?.() ?? pending;
    }
    while (pending) {
      waited = true;
      await raceWithSignal(pending, stop);
      stop.throwIfAborted();
      if (Date.now() >= until) throw new AgentReloadTimeoutError();
      pending = ctx.agentConfigurationReload?.();
    }
  } finally {
    clearTimeout(timer);
  }
  stop.throwIfAborted();
  if (Date.now() >= until) throw new AgentReloadTimeoutError();
  if (assistant) {
    const current = ctx.assistantEngineState?.();
    if (!current || !isDeepStrictEqual(assistant.settings, current.settings))
      throw new RuntimeConfigurationConflictError();
    if (current.undecided) throw new AgentReloadTimeoutError();
    if (
      assistant.choice !== current.choice ||
      assistant.bound !== current.bound
    ) {
      // An explicit choice, even of the same engine, is not an adoption.
      if (
        assistant.choice !== undefined ||
        assistant.bound !== undefined ||
        !current.adoption ||
        current.adoption === assistant.adoption ||
        current.adoption.connectionId !== current.choice ||
        current.bound !== current.choice
      )
        throw new RuntimeConfigurationConflictError();
      waited = true;
    }
  }
  if (
    runtimeSlug &&
    !isDeepStrictEqual(before, ctx.agentSpecs.get(runtimeSlug))
  )
    throw new RuntimeConfigurationConflictError();
  return waited;
}
