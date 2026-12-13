import type { CanonicalRuntimeEvent } from '@kontourai/station-contracts/runtime-events';

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isUrlBody(
  value: unknown,
): value is Record<string, unknown> & { kind: 'url'; url: unknown } {
  return isRecord(value) && value.kind === 'url' && Object.hasOwn(value, 'url');
}

export function redactInputRequestLinkBody<T extends { url: unknown }>(
  body: T,
  mayAnswer: boolean,
) {
  if (mayAnswer) return body;
  const { url: _url, ...description } = body;
  return description;
}

/** A wire projection. The stored event must keep its original answer. */
export function redactInputRequestLinksForReader(
  event: CanonicalRuntimeEvent,
  mayAnswer: boolean,
): CanonicalRuntimeEvent {
  if (mayAnswer) return event;
  if (event.method === 'request.opened') {
    const inputRequest = event.payload?.inputRequest;
    if (isRecord(inputRequest) && isUrlBody(inputRequest.body)) {
      const body = redactInputRequestLinkBody(inputRequest.body, false);
      return {
        ...event,
        payload: { ...event.payload, inputRequest: { ...inputRequest, body } },
      };
    }
  } else if (
    event.method === 'engine-mcp.status' &&
    event.servers?.some((server) => Object.hasOwn(server, 'authUrl'))
  ) {
    return {
      ...event,
      servers: event.servers.map(({ authUrl: _authUrl, ...server }) => server),
    };
  }
  return event;
}
