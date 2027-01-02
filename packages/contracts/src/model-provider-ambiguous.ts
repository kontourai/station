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

/** The provider connection does not offer the model that was asked for. */
export const PROVIDER_MODEL_UNAVAILABLE_CODE = 'provider_model_unavailable';

/** Why Station's own agent refused a turn before it called any model. */
export const RELAY_PRE_EFFECT_REFUSAL_CODES = [
  AGENT_START_CANCELLED_CODE,
  AGENT_CONFIGURATION_CHANGED_CODE,
  MODEL_PROVIDER_AMBIGUOUS_CODE,
  PROVIDER_MODEL_UNAVAILABLE_CODE,
] as const;
export type RelayPreEffectRefusalCode =
  (typeof RELAY_PRE_EFFECT_REFUSAL_CODES)[number];

export const isRelayPreEffectRefusalCode = (
  code: unknown,
): code is RelayPreEffectRefusalCode =>
  RELAY_PRE_EFFECT_REFUSAL_CODES.some((known) => known === code);
