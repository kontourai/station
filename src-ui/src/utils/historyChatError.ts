import { MODEL_PROVIDER_AMBIGUOUS_CODE } from '@kontourai/station-contracts/model-provider-ambiguous';
import {
  ENGINE_MEMORY_EXHAUSTED_CODE,
  ENGINE_SESSION_BINDING_DEAD_CODE,
  ENGINE_SIGN_IN_REQUIRED_CODE,
  ENGINE_TURN_FAILED_CODE,
  isEngineMemoryExhaustedFailure,
} from '@kontourai/station-contracts/provider';
import { MCP_SIGN_IN_REQUIRED_CODE } from '@kontourai/station-contracts/provider-failure';
import {
  engineNamedInRefusal,
  formatChatErrorDisplay,
  projectedRuntimeErrorRaw,
  STATION_AGENT_TURN_FAILED_CODE,
  signedInAgainTranslation,
  translateChatError,
} from './chatErrorTranslation';
import { describeProviderDefaultFailure } from './providerDefaultFailure';

/** The budget sentence a Codex memory kill was stored with before #4257. */
const LEGACY_MEMORY_BUDGET = / Its workload budget was (\d+) MiB\./;

/**
 * A stored failure in today's vocabulary (#4266). A memory kill recorded
 * before #4257 carries the generic orphaned-turn code and a sentence
 * addressed to the agent; it reads as an `ENGINE_MEMORY_EXHAUSTED_CODE`
 * failure in Station's own words, so it gets the same card and Continue.
 * Every other failure is returned unchanged.
 */
export function currentChatError(input: { code?: string; message: string }): {
  code?: string;
  message: string;
} {
  if (
    input.code !== MODEL_PROVIDER_AMBIGUOUS_CODE &&
    describeProviderDefaultFailure(input.message, input.code)
  )
    return { ...input, code: MODEL_PROVIDER_AMBIGUOUS_CODE };
  if (
    input.code === ENGINE_MEMORY_EXHAUSTED_CODE ||
    !isEngineMemoryExhaustedFailure(input)
  )
    return input;
  const budget = LEGACY_MEMORY_BUDGET.exec(input.message)?.[1];
  return {
    code: ENGINE_MEMORY_EXHAUSTED_CODE,
    message: `Codex ran out of memory and was stopped, along with the commands it was running.${budget ? ` Its workload budget was ${budget} MiB.` : ''}`,
  };
}

/**
 * #765 A1: translation for a runtime-error part rehydrated from the durable
 * event projection. Returns the same translated markdown the live path shows,
 * or `null` when the code is not one this table maps.
 */
export function translateProjectedRuntimeError(
  text: string,
  code: string | undefined,
  callerAccess?: { continue?: boolean; startChat?: boolean },
): string | null {
  // #4266: a memory kill the dock no longer offers Continue for (a later
  // turn moved on) reads in today's words, stored before #4257 or not, and
  // without the hint that points at a Continue it does not show.
  const current = currentChatError({
    code,
    message: projectedRuntimeErrorRaw(text),
  });
  if (current.code === ENGINE_MEMORY_EXHAUSTED_CODE) {
    const card = { ...translateChatError(current), hint: undefined };
    const repeat = /( \(repeated \d+×\))$/.exec(text)?.[1]?.trim();
    const display = formatChatErrorDisplay(card);
    return repeat ? `${display}\n${repeat}` : display;
  }
  if (
    code !== ENGINE_SESSION_BINDING_DEAD_CODE &&
    code !== ENGINE_TURN_FAILED_CODE &&
    code !== ENGINE_SIGN_IN_REQUIRED_CODE &&
    code !== MCP_SIGN_IN_REQUIRED_CODE &&
    code !== STATION_AGENT_TURN_FAILED_CODE &&
    current.code !== MODEL_PROVIDER_AMBIGUOUS_CODE
  )
    return null;
  const raw = projectedRuntimeErrorRaw(text);
  const match = /^⚠️ ([\s\S]*?)( \(repeated \d+×\))?$/.exec(text);
  const repeatSuffix = match?.[2] ?? '';
  const translation = translateChatError({ message: raw, code: current.code });
  const display = formatChatErrorDisplay(
    // The chat's own card offers the sign-in; a past one asks for nothing.
    translation.signIn
      ? signedInAgainTranslation(engineNamedInRefusal(raw), true)
      : translation,
    callerAccess,
  );
  // An engine may report one refused sign-in twice: that is not a repeat.
  return repeatSuffix && !translation.signIn
    ? `${display}\n${repeatSuffix.trim()}`
    : display;
}
