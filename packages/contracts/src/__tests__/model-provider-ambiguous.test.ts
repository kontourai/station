import { expect, test } from 'vitest';
import {
  MODEL_PROVIDER_AMBIGUOUS_CODE,
  MODEL_PROVIDER_AMBIGUOUS_SENTENCE,
} from '../model-provider-ambiguous.js';
import {
  PROVIDER_FAILURE_KINDS,
  PROVIDER_FAILURE_RETRYABLE,
} from '../provider-failure.js';

test('the code is a not-retryable model_unavailable failure', () => {
  const kind = PROVIDER_FAILURE_KINDS[MODEL_PROVIDER_AMBIGUOUS_CODE];
  expect(kind).toBe('model_unavailable');
  expect(PROVIDER_FAILURE_RETRYABLE[kind]).toBe(false);
});

test('provider alerts use the capitalised refusal sentence', () => {
  expect(MODEL_PROVIDER_AMBIGUOUS_SENTENCE).toBe(
    'More than one provider is turned on and Station can’t tell which one to use.',
  );
});
