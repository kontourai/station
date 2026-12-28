export const MODEL_PROVIDER_AMBIGUOUS_CODE = 'model_provider_ambiguous';

export const MODEL_PROVIDER_AMBIGUOUS_CLAUSE =
  'more than one provider is turned on and Station can’t tell which one to use.';
export const MODEL_PROVIDER_AMBIGUOUS_SENTENCE =
  'More than one provider is turned on and Station can’t tell which one to use.';
export const MODEL_PROVIDER_AMBIGUOUS_ACTION = {
  label: 'Open providers',
  href: '/customize/providers',
} as const;
export const MODEL_PROVIDER_AMBIGUOUS_OWNER_GUIDANCE =
  'Ask the Station owner to turn one off.';
export const MODEL_PROVIDER_AMBIGUOUS_SUMMARY = `Couldn’t start: ${MODEL_PROVIDER_AMBIGUOUS_CLAUSE}`;

export const AGENT_CONFIGURATION_CHANGED_CODE = 'agent_configuration_changed';
export const AGENT_START_CANCELLED_CODE = 'agent_start_cancelled';
export const RELAY_PRE_EFFECT_REFUSAL_CODES = [
  AGENT_START_CANCELLED_CODE,
  AGENT_CONFIGURATION_CHANGED_CODE,
  MODEL_PROVIDER_AMBIGUOUS_CODE,
] as const;

export type RelayPreEffectRefusalCode =
  (typeof RELAY_PRE_EFFECT_REFUSAL_CODES)[number];

export function isRelayPreEffectRefusalCode(
  code: unknown,
): code is RelayPreEffectRefusalCode {
  return RELAY_PRE_EFFECT_REFUSAL_CODES.some((candidate) => candidate === code);
}
