import { PROVIDER_MODEL_UNAVAILABLE_CODE } from '@kontourai/station-contracts/model-provider-ambiguous';

/** Thrown while a turn is prepared, so no model has been called for it. */
export class ModelNotOfferedError extends Error {
  readonly code = PROVIDER_MODEL_UNAVAILABLE_CODE;

  constructor(model: string, connection: string) {
    super(
      `Model '${model}' is not available on provider connection '${connection}'. Choose a model available on that connection.`,
    );
    this.name = 'ModelNotOfferedError';
  }
}
