/**
 * The sign-in origins Settings may offer for local accounts (#4305).
 *
 * Every option comes from an address Station already knows, so the operator
 * picks rather than types one: a hand-typed `127.0.0.1` where the browser
 * uses `localhost` is a different origin, and sign-in then fails with no
 * useful message. An option is selectable only when it passes the same
 * HTTPS-or-loopback rule startup enforces and the API's browser-origin gate
 * already admits it; otherwise it is listed with the reason it is not.
 */
import type {
  AccountSharingOriginOption,
  AccountSharingOriginSource,
} from '@kontourai/station-contracts/local-accounts';
import { isSharingOrigin } from '@kontourai/station-contracts/station-routes';
import type { StationOriginPolicy } from '../../security/station-browser-origins.js';
import { authenticationOrigin } from './deployment-authentication-loader.js';

export interface AccountSharingOriginInput {
  /** `ALLOWED_ORIGINS` entries as configured. */
  allowedOrigins: readonly string[];
  /** The API's own browser-origin policy (`stationOriginPolicy`). */
  originPolicy: Pick<StationOriginPolicy, 'admits'>;
  /** The API listener is never a sign-in application. */
  apiPort: number;
  /** The UI listener, when its launcher reported one. */
  uiPort?: number;
  host?: string;
  /** Host authority attested by the Station UI proxy for this request. */
  uiIngressAuthority?: string;
  /** Daemon-detected Serve origins that target the UI listener. */
  tailscaleServeOrigins: readonly string[];
}

const MAX_OPTIONS = 64;

function bareOrigin(value: string): string | undefined {
  try {
    const url = new URL(value.trim());
    return url.protocol === 'http:' || url.protocol === 'https:'
      ? url.origin
      : undefined;
  } catch {
    return undefined;
  }
}

export async function accountSharingOriginOptions(
  input: AccountSharingOriginInput,
): Promise<AccountSharingOriginOption[]> {
  const sources = new Map<string, Set<AccountSharingOriginSource>>();
  const add = (value: string, source: AccountSharingOriginSource) => {
    const origin = bareOrigin(value);
    if (!origin) return;
    const parsed = new URL(origin);
    if (Number(parsed.port) === input.apiPort) return;
    if (['127.0.0.1', '[::1]'].includes(parsed.hostname)) return;
    const known = sources.get(origin) ?? new Set();
    known.add(source);
    sources.set(origin, known);
  };
  for (const origin of input.tailscaleServeOrigins)
    add(origin, 'tailscale-serve');
  for (const value of input.allowedOrigins) {
    const origin = bareOrigin(value);
    if (!origin) continue;
    const url = new URL(origin);
    const directUi =
      url.protocol === 'http:' &&
      input.uiPort !== undefined &&
      Number(url.port) === input.uiPort &&
      (url.hostname === 'localhost' || url.hostname === input.host);
    if (
      directUi ||
      url.host === input.uiIngressAuthority ||
      input.tailscaleServeOrigins.includes(origin)
    )
      add(origin, 'allowed-origin');
  }
  if (
    input.uiPort &&
    input.host &&
    input.host !== '0.0.0.0' &&
    input.host !== '::' &&
    !['127.0.0.1', 'localhost', '[::1]', '::1'].includes(input.host)
  ) {
    const authority =
      input.host.includes(':') && !input.host.startsWith('[')
        ? `[${input.host}]`
        : input.host;
    add(`http://${authority}:${input.uiPort}`, 'bound-host');
  }
  if (input.uiPort) add(`http://localhost:${input.uiPort}`, 'station-loopback');
  // The gate compares exact strings, so admission is checked on the
  // normalized origin a browser presents, not the configured spelling.
  return Promise.all(
    [...sources]
      .slice(0, MAX_OPTIONS)
      .map(async ([origin, from]): Promise<AccountSharingOriginOption> => {
        let unavailable: AccountSharingOriginOption['unavailable'];
        try {
          authenticationOrigin(origin);
          if (!(await input.originPolicy.admits(origin)))
            unavailable = 'not-a-browser-origin';
        } catch {
          unavailable = 'requires-https';
        }
        return {
          origin,
          sources: [...from],
          ...(unavailable ? { unavailable } : {}),
        };
      }),
  );
}

/** The origin an apply request named, when it is a selectable option. */
export function offeredAccountSharingOrigin(
  options: readonly AccountSharingOriginOption[],
  requested: string,
): string | undefined {
  const match = options.find(
    (option) => option.origin === requested && !option.unavailable,
  );
  return match?.origin;
}

/** Password sign-in requires both account admission and browser admission.
 * A pairing-only address, an API listener or a consent page is never a guest UI. */
export async function invitationRoutes(
  accounts: { publicOrigin: string; allowedBrowserOrigins?: readonly string[] },
  originPolicy: Pick<StationOriginPolicy, 'admits'>,
  apiPort: number,
  dynamicRoutesEnabled: () => boolean,
  consentOrigin?: string | null,
) {
  const defaultOrigin = accounts.publicOrigin;
  if (!dynamicRoutesEnabled() || !isSharingOrigin(defaultOrigin))
    return undefined;
  const passwordOrigins: string[] = [];
  for (const origin of new Set(accounts.allowedBrowserOrigins)) {
    if (
      origin === defaultOrigin ||
      origin === consentOrigin ||
      !isSharingOrigin(origin)
    )
      continue;
    if (Number(new URL(origin).port || 443) === apiPort) continue;
    if (await originPolicy.admits(origin)) passwordOrigins.push(origin);
  }
  return passwordOrigins.length && dynamicRoutesEnabled()
    ? { defaultOrigin, passwordOrigins }
    : undefined;
}
