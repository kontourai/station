/**
 * The CLI's side of the pinned local listener (#6019,
 * `docs/design/local-host-trust.md`).
 *
 * A Station whose `pinned-local-host` Feature Preview has been on owns an
 * identity key in its home and serves a TLS listener whose certificate
 * chains to it, at the port it publishes in `<home>/runtime/host-tls.json`.
 * For such a home the CLI enrolls over that listener (purpose `cli`) and
 * sends every request for the saved Station there, pinned to the key it
 * enrolled under. Nothing it holds for that Station is ever sent to the
 * plain listener, and a listener that cannot prove the key gets nothing.
 */
import { lstatSync } from 'node:fs';
import { join } from 'node:path';
import type { ClientCredential } from '@kontourai/station-sdk/client';
import {
  PinnedHostError,
  pinnedHostFetch,
  resolvePinnedHost,
} from '@kontourai/station-shared/pinned-host-client';
import type { CliHostCredential } from './profile-credentials.js';

type ClientAuthenticatedTransport = NonNullable<ClientCredential['transport']>;

/**
 * Whether the Station home has a host identity, which it has once a Station
 * serving it ran with the preview on. Anything at the path counts, so a link
 * or an unreadable file sends the CLI to the pinned path, which refuses it,
 * and never back to the per-boot secret exchange.
 */
export function homeHasHostIdentity(home: string): boolean {
  try {
    lstatSync(join(home, 'security', 'host-identity.crt'));
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return code !== 'ENOENT' && code !== 'ENOTDIR';
  }
}

/** A sentence for a refusal, naming the state the person can act on. */
export function describePinnedHostFailure(error: unknown): string {
  if (!(error instanceof PinnedHostError)) {
    return error instanceof Error ? error.message : String(error);
  }
  const remedy: Partial<Record<PinnedHostError['state'], string>> = {
    unreachable:
      'Start Station, or check that its Private connection for the Station app preview is still on.',
    'identity-mismatch':
      'Nothing was sent. Retry after Station restarts; if it persists, find what is listening on its port.',
    'identity-changed':
      'The Station in this home has a new identity key. Authorize the CLI again with `station mcp-clients authorize --station=<name>` only if you replaced it on purpose.',
    'preview-disabled':
      'Turn on the Private connection for the Station app preview, or update Station.',
    'enrollment-limited': 'Wait a minute and try again.',
  };
  return [`${error.message} (${error.state})`, remedy[error.state]]
    .filter(Boolean)
    .join(' ');
}

function requestBody(input: Request): Promise<ArrayBuffer | undefined> {
  return input.body ? input.arrayBuffer() : Promise.resolve(undefined);
}

/**
 * The SDK transport for one saved Station enrolled over the pinned
 * listener. Each request reads the home again, so it goes to the port the
 * Station publishes now, and refuses the home if its identity is no longer
 * the one the credential was issued under. Only `origin`, the saved
 * Station's address, is sent this way; the SDK sends nothing else here.
 */
export function cliHostTransport(
  binding: Pick<CliHostCredential, 'home' | 'pin'>,
  origin: string,
): ClientAuthenticatedTransport {
  return async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.origin !== origin) {
      throw new Error(
        `Refusing to send this saved Station's credential to ${url.origin}.`,
      );
    }
    const { authorityGuard, ...rest } = init ?? {};
    const requestInit: RequestInit =
      input instanceof Request
        ? {
            method: rest.method ?? input.method,
            headers: rest.headers ?? input.headers,
            body: rest.body ?? (await requestBody(input)),
            signal: rest.signal ?? input.signal,
          }
        : rest;
    const host = resolvePinnedHost(binding.home, binding.pin);
    authorityGuard?.();
    return pinnedHostFetch(host, `${url.pathname}${url.search}`, requestInit);
  };
}
