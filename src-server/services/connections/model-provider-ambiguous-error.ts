import { AMBIGUOUS_DEFAULT_MODEL_CONNECTION_MESSAGE } from '@kontourai/station-contracts/managed-model-binding';
import { MODEL_PROVIDER_AMBIGUOUS_CODE } from '@kontourai/station-contracts/model-provider-ambiguous';

export class ModelProviderAmbiguousError extends Error {
  readonly code = MODEL_PROVIDER_AMBIGUOUS_CODE;

  constructor() {
    super(AMBIGUOUS_DEFAULT_MODEL_CONNECTION_MESSAGE);
    this.name = 'ModelProviderAmbiguousError';
  }
}
