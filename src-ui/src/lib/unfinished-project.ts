import { PROJECT_IDENTITY_NOT_PREPARED_CODE } from '@kontourai/station-contracts/project-identity';
import { StationHttpError } from '@kontourai/station-sdk/client';

/** A Project whose creation was cut off: its channels wait for its setup. */
export const isUnfinishedProject = (error: unknown): boolean =>
  error instanceof StationHttpError &&
  error.code === PROJECT_IDENTITY_NOT_PREPARED_CODE;
