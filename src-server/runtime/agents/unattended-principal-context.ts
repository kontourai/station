import { AsyncLocalStorage } from 'node:async_hooks';
import type { UnattendedPrincipal } from '../types.js';

/**
 * The principals a server-owned owner establishes around an invocation it
 * started: the scheduler for a job, the Automation dispatcher for a rule.
 * Voice and delegated-child principals reach the InvocationContext through
 * their own paths and are deliberately not accepted here.
 */
export type ContextualUnattendedPrincipal = Extract<
  UnattendedPrincipal,
  { kind: 'scheduled-job' } | { kind: 'automation-rule' }
>;

/**
 * Internal runtime context for unattended execution. The owner supplies the
 * server-issued identity (job id or rule id); neither HTTP nor a
 * caller-supplied agent option can manufacture this context. Framework
 * lifecycle hooks read it only while the runtime adapter invokes the
 * selected agent.
 */
type UnattendedInvocation = {
  principal: ContextualUnattendedPrincipal;
  /** Receipt correlation only; deliberately not part of the grant key. */
  runId: string;
  /** The last call refused only because nobody was there to allow it. */
  refused?: UnallowedCall;
};

export interface UnallowedCall {
  /** The refusal as the engine carries it, to tell its error from another. */
  reason: string;
  toolName: string;
  /** The tool server it belongs to. */
  serverId?: string;
  /** Whether it runs a command, whatever the tool is called. */
  command: boolean;
}

const unattendedPrincipalContext =
  new AsyncLocalStorage<UnattendedInvocation>();

export function runWithUnattendedPrincipal<T>(
  principal: ContextualUnattendedPrincipal,
  runId: string,
  work: () => Promise<T>,
): Promise<T> {
  return unattendedPrincipalContext.run({ principal, runId }, work);
}

/** Keeps the refusal for the owner of this run; nothing outside one. */
export function noteUnallowedCall(call: UnallowedCall): void {
  const invocation = unattendedPrincipalContext.getStore();
  if (invocation) invocation.refused = call;
}

/** The refusal that ended this run with `error`, if one did. */
export function unallowedCallOf(error: unknown): UnallowedCall | undefined {
  const refused = unattendedPrincipalContext.getStore()?.refused;
  return refused && error instanceof Error && error.message === refused.reason
    ? refused
    : undefined;
}

export function currentUnattendedPrincipal(): UnattendedPrincipal | undefined {
  return unattendedPrincipalContext.getStore()?.principal;
}

export function currentUnattendedRunId(): string | undefined {
  return unattendedPrincipalContext.getStore()?.runId;
}
