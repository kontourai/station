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

export function refusal(
  code: OpenFactoryRunRefusalCode,
  message: string,
  status: 400 | 403 | 404 | 409 | 503,
  extra?: Record<string, unknown>,
): never {
  throw new OpenFactoryRunRefusalError(code, message, status, extra);
}
