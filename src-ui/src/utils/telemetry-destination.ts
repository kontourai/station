import {
  type TelemetryPublisherStatus,
  telemetrySendingForbidden,
} from '@kontourai/station-contracts/product-telemetry';

/**
 * Whether Station could send usage there at all: it has an address, and
 * neither Do Not Track nor a managed policy forbids it. A host that does not
 * report the address is taken to have one.
 */
export const isTelemetryDestination = (
  state: TelemetryPublisherStatus | undefined,
): state is TelemetryPublisherStatus =>
  state !== undefined &&
  !telemetrySendingForbidden(state) &&
  state.endpointConfigured !== false;
