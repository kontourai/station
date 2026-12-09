import {
  parseStationReachability,
  parseStationTailnetPublication,
  STATION_REACHABILITY_PATH,
  STATION_TAILNET_PUBLISH_PATH,
  STATION_TAILNET_UNPUBLISH_PATH,
  type StationReachability,
  type StationTailnetPublication,
} from '@kontourai/station-contracts/station-routes';
import {
  type CSSProperties,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';
import { primaryBtnStyle } from './connection-manager-modal/styles';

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
 * The diagnosis comes from the Station (`GET /api/pairing/reachability`),
 * which answers only while its "Reachable from Connect a device" Feature
 * Preview is on. Any other answer (404 from an older host or with the preview
 * off, a refusal, a network failure) leaves `reachability` null, and the
 * pairing panel keeps its manual address form exactly as before.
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
  managed_policy:
    "Your organization's policy keeps this Station on this computer.",
  approval_requires_operator:
    'Only the person signed in on this computer can do this.',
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
};

async function readError(response: Response): Promise<string> {
  try {
    const body = (await response.json()) as { error?: unknown };
    if (typeof body.error === 'string' && PUBLISH_ERRORS[body.error])
      return PUBLISH_ERRORS[body.error]!;
  } catch {
    // Fall through to the generic message.
  }
  return `Station couldn't change Tailscale Serve (HTTP ${response.status}).`;
}

/** Runs the publish route; the verified origin, or the message to show. */
export async function publishOnTailnet(
  fetcher: Fetcher,
): Promise<StationTailnetPublication | { error: string }> {
  try {
    const response = await fetcher(STATION_TAILNET_PUBLISH_PATH, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    });
    if (!response.ok) return { error: await readError(response) };
    const publication = parseStationTailnetPublication(await response.json());
    return publication ?? { error: PUBLISH_ERRORS.serve_failed! };
  } catch {
    return {
      error: "Couldn't reach this Station. Check the connection and try again.",
    };
  }
}

/** Runs the removal route; `null` on success, else the message to show. */
export async function unpublishFromTailnet(
  fetcher: Fetcher,
  origin: string,
): Promise<string | null> {
  try {
    const response = await fetcher(STATION_TAILNET_UNPUBLISH_PATH, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ origin }),
    });
    return response.ok ? null : await readError(response);
  } catch {
    return "Couldn't reach this Station. Check the connection and try again.";
  }
}

/** The sentence that says why, and what kind of fix applies. */
function diagnosisCopy(reachability: StationReachability): {
  reason: string;
  fix: 'publish' | 'install' | 'open-tailscale' | 'dns' | 'none';
} {
  if (reachability.managedPolicy)
    return {
      reason:
        "Your organization's policy keeps this Station on this computer, so phones can't connect.",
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
        reason:
          'Tailscale Serve on this computer shares other apps, not this Station.',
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
            reason: 'Tailscale is installed but signed out on this computer.',
            fix: 'open-tailscale',
          }
        : reachability.detail === 'stopped'
          ? {
              reason: "Tailscale isn't running on this computer.",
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
  publishing,
  error,
  onPublish,
  onRecheck,
}: {
  reachability: StationReachability;
  publishing: boolean;
  error: string | null;
  onPublish: () => void;
  onRecheck: () => void;
}) {
  const { reason, fix } = diagnosisCopy(reachability);
  return (
    <section
      aria-label="Make this Station reachable"
      className="pairing-reachability"
    >
      <p className="pairing-quick__notice">{reason}</p>
      {reachability.listener === 'loopback' && !reachability.managedPolicy && (
        <p className="pairing-quick__hint">
          This Station listens only on this computer, so it has no local network
          address to offer.
        </p>
      )}
      {fix === 'publish' &&
        (reachability.canPublish ? (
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
        ) : (
          <p className="pairing-quick__hint">
            Only the person signed in on this computer can make it reachable.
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
    </section>
  );
}
