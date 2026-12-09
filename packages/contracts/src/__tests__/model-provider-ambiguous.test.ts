import { expect, test } from 'vitest';
import { MODEL_PROVIDER_AMBIGUOUS_CODE } from '../model-provider-ambiguous.js';
import {
  PROVIDER_FAILURE_KINDS,
  PROVIDER_FAILURE_RETRYABLE,
} from '../provider-failure.js';

test('the code is a not-retryable model_unavailable failure', () => {
  const kind = PROVIDER_FAILURE_KINDS[MODEL_PROVIDER_AMBIGUOUS_CODE];
  expect(kind).toBe('model_unavailable');
  expect(PROVIDER_FAILURE_RETRYABLE[kind]).toBe(false);
});
