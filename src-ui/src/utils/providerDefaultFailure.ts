import {
  AMBIGUOUS_AGENT_MODEL_CONNECTION_MESSAGE,
  AMBIGUOUS_DEFAULT_MODEL_CONNECTION_MESSAGE,
} from '@kontourai/station-contracts/managed-model-binding';
import {
  MODEL_PROVIDER_AMBIGUOUS_CODE,
  MODEL_PROVIDER_AMBIGUOUS_SUMMARY,
} from '@kontourai/station-contracts/model-provider-ambiguous';

const refusal = {
  body: MODEL_PROVIDER_AMBIGUOUS_SUMMARY,
  recovery: 'providers',
} as const;

export function describeProviderDefaultFailure(text: string, code?: string) {
  if (code === MODEL_PROVIDER_AMBIGUOUS_CODE) return refusal;
  // Both producers used this generic relay code or no code before 4.16.
  // This history-only match never supplies delivery evidence.
  if (code !== undefined && code !== 'station_agent_turn_unavailable')
    return null;
  return text.includes(AMBIGUOUS_DEFAULT_MODEL_CONNECTION_MESSAGE) ||
    text.includes(AMBIGUOUS_AGENT_MODEL_CONNECTION_MESSAGE)
    ? refusal
    : null;
}
