import {
  AMBIGUOUS_AGENT_MODEL_CONNECTION_MESSAGE,
  AMBIGUOUS_DEFAULT_MODEL_CONNECTION_MESSAGE,
} from '@kontourai/station-contracts/managed-model-binding';

import {
  MODEL_PROVIDER_AMBIGUOUS_ACTION,
  MODEL_PROVIDER_AMBIGUOUS_CODE,
} from '@kontourai/station-contracts/model-provider-ambiguous';
import { translateChatError } from './chatErrorTranslation';

// Text matching is for records written before 4.16.
const LEGACY_AMBIGUITY_MESSAGES = [
  AMBIGUOUS_DEFAULT_MODEL_CONNECTION_MESSAGE,
  AMBIGUOUS_AGENT_MODEL_CONNECTION_MESSAGE,
];

export function describeProviderDefaultFailure(text: string, code?: string) {
  const ambiguous =
    code === undefined
      ? LEGACY_AMBIGUITY_MESSAGES.some((message) => text.includes(message))
      : code === MODEL_PROVIDER_AMBIGUOUS_CODE;
  if (!ambiguous) return null;
  return {
    summary: translateChatError({
      code: MODEL_PROVIDER_AMBIGUOUS_CODE,
      message: text,
    }).body,
    actionLabel: MODEL_PROVIDER_AMBIGUOUS_ACTION.label,
    actionHref: MODEL_PROVIDER_AMBIGUOUS_ACTION.href,
  };
}
