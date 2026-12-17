import type { OpenFactoryRunRefusalCode } from '@kontourai/station-contracts/open-factory-run';

export class OpenFactoryRunRefusalError extends Error {
  constructor(
    readonly code: OpenFactoryRunRefusalCode,
    message: string,
    readonly status: 400 | 403 | 404 | 409 | 503,
    readonly extra: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = 'OpenFactoryRunRefusalError';
  }
}
