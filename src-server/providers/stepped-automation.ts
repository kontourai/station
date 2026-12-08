/**
 * #5869: which engines may run an automation rule in steps, and why.
 *
 * A stepped run sends a later turn into a Session that waited for a person,
 * possibly for days, across a park, a respawn or a Station restart. It is
 * admitted only on an engine that can show, for the exact execution that
 * receives the turn, that the later step is allowed nothing the first step
 * was not. An adapter says so itself, by declaring a ground
 * (`ProviderAdapterMetadata.steppedAutomation`). No declaration means the
 * engine may not run stepped rules. Nothing else names an engine: admission,
 * the refusal text and the list a person is shown all read the declarations.
 *
 * To admit another engine: add its ground to
 * {@link STEPPED_AUTOMATION_GROUNDS} with its wording in
 * {@link STEPPED_AUTOMATION_GROUND_LABELS} (the compiler requires one), give
 * the ground its own guard beside {@link refuseTextOnlyViolation}, and
 * declare the ground on the adapter with the proof. The rule contract, the
 * ledger, the answer route and the UI do not change.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import type { ILLMProvider } from './llm/model-provider-types.js';

/**
 * The grounds on which an engine may run a stepped rule.
 *
 * - `text-only`: the engine can do nothing but answer in text. No tool is
 *   ever offered to the model, so nothing can be executed, approved or kept
 *   between steps. Its guard is {@link refuseTextOnlyViolation}, at the
 *   model call.
 */
export const STEPPED_AUTOMATION_GROUNDS = ['text-only'] as const;
export type SteppedAutomationGround =
  (typeof STEPPED_AUTOMATION_GROUNDS)[number];

/** Each ground in a person's words, completing "an engine that …". */
export const STEPPED_AUTOMATION_GROUND_LABELS: Readonly<
  Record<SteppedAutomationGround, string>
> = {
  'text-only': 'answers in text only and cannot act',
};

/** What an adapter declares to run stepped rules. */
export interface SteppedAutomationDeclaration {
  readonly ground: SteppedAutomationGround;
  /**
   * The saved model provider types (`ProviderConnectionConfig.type`) this
   * adapter can answer from. An Agent that runs on Station's own engine with
   * a model from a provider of one of these types has its stepped runs
   * started on this adapter, bound to that saved provider
   * ({@link SteppedModelProviderResolver}). Absent: the adapter runs a
   * stepped rule only for an Agent bound to it directly.
   */
  readonly modelProviderTypes?: readonly string[];
}

/**
 * What a stepped run's Session answers from: the saved model provider the
 * run started on, and what of its Agent reaches the model. Nothing else of
 * the Agent does: no tool, tool server, skill, memory or workspace access.
 */
export interface SteppedModelProvider {
  /** The saved provider's own client, built by the provider factory. */
  readonly llm: Pick<ILLMProvider, 'createStream' | 'healthCheck'>;
  /** The model the run started on, already resolved against the provider. */
  readonly modelId: string;
  /** The Agent's own instructions, sent as the system message. */
  readonly systemPrompt?: string;
}

/**
 * Answers, for a Session, the saved model provider its stepped run is bound
 * to. `undefined`: the Session is not a stepped run's, and the adapter
 * behaves as it always has. Throws {@link SteppedEngineRefusedError} when
 * the Session is a stepped run's and its provider is no longer the one the
 * run started on (edited, turned off or removed). The only source is the
 * run's own record; no caller of a start or a turn can name a provider.
 */
export type SteppedModelProviderResolver = (
  threadId: string,
) => Promise<SteppedModelProvider | undefined>;

/** The reason a stepped run fails when its engine may not, or may no longer, run it. */
export const STEP_ENGINE_UNSUPPORTED_CODE = 'step_engine_unsupported';

/** Thrown by a ground's guard, before anything reaches the engine. */
export class SteppedEngineRefusedError extends Error {
  readonly code = STEP_ENGINE_UNSUPPORTED_CODE;
  constructor(what: string) {
    super(`This automation runs in steps, and ${what}. Nothing was sent.`);
    this.name = 'SteppedEngineRefusedError';
  }
}

const steppedTurn = new AsyncLocalStorage<SteppedAutomationGround>();

/**
 * Runs one adapter `sendTurn` as a stepped run's turn on `ground`. Called by
 * the orchestration service alone, around the call to the adapter, for a
 * turn its admission marked as a stepped run's. The ground's guard reads it.
 */
export function runSteppedTurn<T>(
  ground: SteppedAutomationGround,
  send: () => Promise<T>,
): Promise<T> {
  return steppedTurn.run(ground, send);
}

/** Whether a tool list (an array or a name-keyed record) offers any tool. */
export function offersTools(tools: unknown): boolean {
  if (tools === undefined || tools === null) return false;
  if (Array.isArray(tools)) return tools.length > 0;
  if (typeof tools === 'object') return Object.keys(tools).length > 0;
  return true;
}

/**
 * The `text-only` ground's guard. A text-only adapter calls it where it is
 * about to act for a turn: at the model call, with whether any tool would be
 * offered, and wherever a turn could be answered by something other than
 * that call. For a turn that is not a stepped run's on this ground it does
 * nothing. A violation throws before the request is sent; the adapter
 * reports the turn's failure with this error's code
 * ({@link steppedRefusalCode}), which fails the run
 * `step_engine_unsupported`.
 *
 * This is evidence about the exact execution that receives the turn: it
 * holds whatever was parked, respawned or restarted since the first step.
 */
export function refuseTextOnlyViolation(violated: boolean, what: string): void {
  if (steppedTurn.getStore() === 'text-only' && violated)
    throw new SteppedEngineRefusedError(what);
}

/**
 * A text-only adapter that can answer from a saved provider calls this for
 * every turn, with the provider its Session is bound to. A stepped run's
 * turn is answered only from that provider: with none, the turn is refused
 * before any request, so a stepped run never reaches an address or an
 * account a person did not save for it.
 */
export function refuseUnboundSteppedTurn(
  bound: SteppedModelProvider | undefined,
): void {
  refuseTextOnlyViolation(
    bound === undefined,
    'its Session is not bound to a saved model provider',
  );
}

/**
 * The `code` an adapter adds to the `runtime.error` it publishes for a turn
 * a ground's guard refused, so the run fails with that reason and not as an
 * ordinary engine failure.
 */
export function steppedRefusalCode(
  error: unknown,
): { code: string } | Record<string, never> {
  return error instanceof SteppedEngineRefusedError ? { code: error.code } : {};
}
