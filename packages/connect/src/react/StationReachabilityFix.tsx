import {
  parseStationReachability,
  parseStationTailnetPublication,
  parseStationTailnetPublishFailure,
  STATION_REACHABILITY_PATH,
  STATION_TAILNET_PUBLISH_PATH,
  STATION_TAILNET_UNPUBLISH_PATH,
  type StationReachability,
  type StationTailnetPublication,
  type StationTailnetPublishRequest,
} from '@kontourai/station-contracts/station-routes';
import {
  type CSSProperties,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';
import { currentDeviceNoun } from '../core/currentDevice';
import {
  primaryBtnStyle,
  secondaryBtnStyle,
} from './connection-manager-modal/styles';

const primaryLinkStyle: CSSProperties = {
  ...primaryBtnStyle,
  display: 'inline-flex',
  alignItems: 'center',
  textDecoration: 'none',
};

/**
 * #6048 slice 3: when no address a phone can reach exists, say why and offer
 * the one action that fixes it, instead of a blank address field.
 *
 * The diagnosis comes from the Station (`GET /api/pairing/reachability`) and
 * is shown to everyone. Make reachable is a Developer tools action: the host
 * app says whether Developer tools is on (`developerTools`), and a host that
 * kept the action for a home whose preview was saved on says so
 * (`publishKept`). Any other answer (404 from an older host or with its
 * preview off, a refusal, a network failure) leaves `reachability` null, and
 * the pairing panel keeps its manual address form exactly as before.
 */

type Fetcher = (path: string, init?: RequestInit) => Promise<Response>;

const TAILSCALE_DOWNLOAD_URL = 'https://tailscale.com/download';
const TAILSCALE_DNS_SETTINGS_URL = 'https://login.tailscale.com/admin/dns';

export function useStationReachability(fetcher: Fetcher, enabled: boolean) {
  const [reachability, setReachability] = useState<StationReachability | null>(
    null,
  );
  // The host's fetcher is rebuilt on every render; reading it through a ref
  // keeps this one read per mount instead of one per re-render. Each read
  // runs Tailscale on the host.
  const fetcherRef = useRef(fetcher);
  fetcherRef.current = fetcher;
  const reload = useCallback(async () => {
    let next: StationReachability | null = null;
    try {
      const response = await fetcherRef.current(STATION_REACHABILITY_PATH);
      if (response.ok) next = parseStationReachability(await response.json());
    } catch {
      next = null;
    }
    setReachability(next);
    return next;
  }, []);
  useEffect(() => {
    if (!enabled) return;
    void reload();
  }, [enabled, reload]);
  return { reachability, reload };
}

const PUBLISH_ERRORS: Record<string, string> = {
  get managed_policy() {
    return `Your organization's policy keeps this Station ${currentDeviceNoun().onStationComputer}.`;
  },
  developer_tools_off:
    'Turn on developer tools on this device, then try again.',
  get approval_requires_operator() {
    return `Only the person signed in ${currentDeviceNoun().onStationComputer} can do this.`;
  },
  tailscale_unavailable:
    'Tailscale stopped answering. Check that it is running.',
  magicdns_off: 'Turn on MagicDNS and HTTPS in Tailscale, then try again.',
  no_free_port:
    'Every HTTPS port Station tries is in use in Tailscale Serve. Free one, then try again.',
  serve_failed:
    "Tailscale couldn't share this Station. Check that Tailscale is running, then try again.",
  probe_mismatch:
    'That address answered as a different Station, so Station removed it.',
  probe_unreachable:
    "The new address didn't answer in time, so Station removed it. Try again.",
  not_owned: 'That address serves something else, so Station left it alone.',
  port_taken: 'Another app took that port just now. Try again.',
  serve_unverified:
    "Tailscale took the change but didn't confirm it, so this Station may be shared.",
  remove_failed: "Station couldn't stop sharing this address.",
};

/** An address a failed change may have left shared, and how to undo it. */
export interface StrandedAddress {
  origin: string;
  teardown?: string;
}

/** What went wrong, and what may still be shared. */
export interface TailnetFailure {
  error: string;
  stranded?: StrandedAddress;
}

async function readError(response: Response): Promise<TailnetFailure> {
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    body = undefined;
  }
  const failure = parseStationTailnetPublishFailure(body);
  if (failure)
    return {
      error: PUBLISH_ERRORS[failure.error] ?? PUBLISH_ERRORS.serve_failed!,
      ...(failure.origin
        ? {
            stranded: {
              origin: failure.origin,
              ...(failure.teardown ? { teardown: failure.teardown } : {}),
            },
          }
        : {}),
    };
  // Refusals from outside this feature (authority) carry only a code.
  const code =
    body && typeof body === 'object'
      ? (body as { error?: unknown }).error
      : undefined;
  if (typeof code === 'string' && PUBLISH_ERRORS[code])
    return { error: PUBLISH_ERRORS[code]! };
  return {
    error: `Station couldn't change Tailscale Serve (HTTP ${response.status}).`,
  };
}

/**
 * Whether to offer Make reachable: the operator here, with Developer tools on
 * in this app or the action kept by the host.
 */
export function offersTailnetPublish(
  reachability: StationReachability,
  developerTools: boolean,
): boolean {
  return (
    reachability.canPublish &&
    (developerTools || reachability.publishKept === true)
  );
}

/** Runs the publish route; the verified origin, or what went wrong. */
export async function publishOnTailnet(
  fetcher: Fetcher,
  developerTools = false,
): Promise<StationTailnetPublication | TailnetFailure> {
  try {
    const request: StationTailnetPublishRequest = developerTools
      ? { developerTools: true }
      : {};
    const response = await fetcher(STATION_TAILNET_PUBLISH_PATH, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(request),
    });
    if (!response.ok) return await readError(response);
    const publication = parseStationTailnetPublication(await response.json());
    return publication ?? { error: PUBLISH_ERRORS.serve_failed! };
  } catch {
    return {
      error: "Couldn't reach this Station. Check the connection and try again.",
    };
  }
}

/** Runs the removal route; `null` on success, else what went wrong. */
export async function unpublishFromTailnet(
  fetcher: Fetcher,
  origin: string,
): Promise<TailnetFailure | null> {
  try {
    const response = await fetcher(STATION_TAILNET_UNPUBLISH_PATH, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ origin }),
    });
    return response.ok ? null : await readError(response);
  } catch {
    return {
      error: "Couldn't reach this Station. Check the connection and try again.",
      stranded: { origin },
    };
  }
}

/** The sentence that says why, and what kind of fix applies. */
function diagnosisCopy(reachability: StationReachability): {
  reason: string;
  fix: 'publish' | 'install' | 'open-tailscale' | 'dns' | 'none';
} {
  if (reachability.managedPolicy)
    return {
      reason: `Your organization's policy keeps this Station ${currentDeviceNoun().onStationComputer}, so phones can't connect.`,
      fix: 'none',
    };
  switch (reachability.code) {
    case 'not-published':
      return {
        reason:
          "Tailscale is ready, but this Station isn't shared on your tailnet yet.",
        fix: 'publish',
      };
    case 'serve-elsewhere':
      return {
        reason: `Tailscale is sharing other apps ${currentDeviceNoun().onStationComputer}, but not Station.`,
        fix: 'publish',
      };
    case 'magicdns-off':
      return {
        reason:
          reachability.detail === 'https-off'
            ? 'Tailscale needs HTTPS certificates turned on for your tailnet.'
            : 'Tailscale needs MagicDNS turned on for your tailnet.',
        fix: 'dns',
      };
    case 'lan-http-only':
      return {
        reason:
          'This Station answers only plain HTTP on your local network. A pairing code needs HTTPS.',
        fix:
          reachability.detail === 'not-installed'
            ? 'install'
            : 'open-tailscale',
      };
    case 'no-tailscale':
      return reachability.detail === 'signed-out'
        ? {
            reason: `Tailscale is installed but signed out ${currentDeviceNoun().onStationComputer}.`,
            fix: 'open-tailscale',
          }
        : reachability.detail === 'stopped'
          ? {
              reason: `Tailscale isn't running ${currentDeviceNoun().onStationComputer}.`,
              fix: 'open-tailscale',
            }
          : {
              reason:
                'Your phone needs a secure address to reach this Station. Tailscale gives it one.',
              fix: 'install',
            };
    default:
      return { reason: '', fix: 'none' };
  }
}

export function StationReachabilityFix({
  reachability,
  developerTools = false,
  publishing,
  error,
  stranded = null,
  onPublish,
  onRecheck,
  onStopSharing,
}: {
  reachability: StationReachability;
  /** Developer tools is on in this app (Make reachable is one of them). */
  developerTools?: boolean;
  publishing: boolean;
  error: string | null;
  /** An address a failed change may have left shared. */
  stranded?: StrandedAddress | null;
  onPublish: () => void;
  onRecheck: () => void;
  onStopSharing?: (origin: string) => void;
}) {
  const { reason, fix } = diagnosisCopy(reachability);
  return (
    <section
      aria-label="Make this Station reachable"
      className="pairing-reachability"
    >
      {reason && <p className="pairing-quick__notice">{reason}</p>}
      {reachability.listener === 'loopback' && !reachability.managedPolicy && (
        <p className="pairing-quick__hint">
          {`This Station listens only ${currentDeviceNoun().onStationComputer}, so it has no local network address to offer.`}
        </p>
      )}
      {fix === 'publish' &&
        (offersTailnetPublish(reachability, developerTools) ? (
          <>
            <button
              type="button"
              style={primaryBtnStyle}
              disabled={publishing}
              onClick={onPublish}
            >
              {publishing
                ? 'Making reachable…'
                : 'Make reachable on my tailnet'}
            </button>
            <p className="pairing-quick__hint">
              {reachability.code === 'serve-elsewhere'
                ? 'Uses a free HTTPS port. Other apps keep theirs.'
                : 'Only devices on your tailnet can reach it.'}
            </p>
          </>
        ) : reachability.canPublish ? null : (
          <p className="pairing-quick__hint">
            {`Only the person signed in ${currentDeviceNoun().onStationComputer} can make it reachable.`}
          </p>
        ))}
      {fix === 'install' && (
        <div className="pairing-quick__actions">
          <a
            style={primaryLinkStyle}
            href={TAILSCALE_DOWNLOAD_URL}
            target="_blank"
            rel="noopener noreferrer"
          >
            Install Tailscale
          </a>
          <button
            type="button"
            className="pairing-link-btn"
            onClick={onRecheck}
          >
            Check again
          </button>
        </div>
      )}
      {fix === 'open-tailscale' && (
        <div className="pairing-quick__actions">
          <span className="pairing-quick__hint">
            Open Tailscale and sign in, then check again.
          </span>
          <button
            type="button"
            className="pairing-link-btn"
            onClick={onRecheck}
          >
            Check again
          </button>
        </div>
      )}
      {fix === 'dns' && (
        <div className="pairing-quick__actions">
          <a
            style={primaryLinkStyle}
            href={TAILSCALE_DNS_SETTINGS_URL}
            target="_blank"
            rel="noopener noreferrer"
          >
            Open Tailscale DNS settings
          </a>
          <button
            type="button"
            className="pairing-link-btn"
            onClick={onRecheck}
          >
            Check again
          </button>
        </div>
      )}
      {error && (
        <p role="alert" className="pairing-reachability__error">
          {error}
        </p>
      )}
      {stranded && (
        <div className="pairing-reachability__stranded">
          <p className="pairing-quick__hint">
            Shared at <code>{stranded.origin}</code>
          </p>
          {onStopSharing && (
            <button
              type="button"
              style={secondaryBtnStyle}
              disabled={publishing}
              onClick={() => onStopSharing(stranded.origin)}
            >
              Stop sharing
            </button>
          )}
          {stranded.teardown && (
            <p className="pairing-quick__hint">
              Or run <code>{stranded.teardown}</code>{' '}
              {`${currentDeviceNoun().onStationComputer}.`}
            </p>
          )}
        </div>
      )}
    </section>
  );
}
