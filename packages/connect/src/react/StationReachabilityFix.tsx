import {
  parseStationReachability,
  parseStationTailnetPublication,
  parseStationTailnetPublishFailure,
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
import { currentDeviceNoun } from '../core/currentDevice';
import {
  primaryBtnStyle,
  secondaryBtnStyle,
} from './connection-manager-modal/styles';

const primaryLinkStyle: CSSProperties = {
  ...primaryBtnStyle,
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  textDecoration: 'none',
};

/**
 * #6048 slice 3: when no address a phone can reach exists, say why and offer
 * the one action that fixes it, instead of a blank address field.
 *
 * The diagnosis comes from the Station (`GET /api/pairing/reachability`),
 * which answers only while its "Reachable from your phone" Feature
 * Preview is on. Any other answer (404 from an older host or with the preview
 * off, a refusal, a network failure) leaves `reachability` null, and the
 * pairing panel keeps its manual address form exactly as before.
 */

type Fetcher = (path: string, init?: RequestInit) => Promise<Response>;

/** Each look runs Tailscale on the host, so it isn't constant. */
const REACHABILITY_WATCH_MS = 4_000;

const TAILSCALE_DOWNLOAD_URL = 'https://tailscale.com/download';
const TAILSCALE_DNS_SETTINGS_URL = 'https://login.tailscale.com/admin/dns';

export function useStationReachability(
  fetcher: Fetcher,
  enabled: boolean,
  /** Look again while a step is missing: only where the steps are shown. */
  watch = true,
) {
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
      // A failed look says nothing new; only an answer replaces the last one.
      else if (response.status >= 500) return null;
    } catch {
      return null;
    }
    setReachability(next);
    return next;
  }, []);
  // While a step is missing the person is doing it somewhere else, so this
  // looks again by itself: every few seconds, and at once when they come back.
  const waiting =
    enabled &&
    watch &&
    reachability !== null &&
    reachability.code !== 'reachable';
  useEffect(() => {
    if (enabled) void reload();
  }, [enabled, reload]);
  useEffect(() => {
    if (!waiting) return;
    const look = () => {
      if (!document.hidden) void reload();
    };
    const timer = setInterval(look, REACHABILITY_WATCH_MS);
    window.addEventListener('focus', look);
    return () => {
      clearInterval(timer);
      window.removeEventListener('focus', look);
    };
  }, [waiting, reload]);
  return { reachability, reload };
}

const PUBLISH_ERRORS: Record<string, string> = {
  get managed_policy() {
    return `Your organization's policy keeps this Station ${currentDeviceNoun().onStationComputer}.`;
  },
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

/** Runs the publish route; the verified origin, or what went wrong. */
export async function publishOnTailnet(
  fetcher: Fetcher,
): Promise<StationTailnetPublication | TailnetFailure> {
  try {
    const response = await fetcher(STATION_TAILNET_PUBLISH_PATH, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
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

type MissingStep = 'install' | 'open-tailscale' | 'dns' | 'publish';

/** The one step that is missing, or the reason no step can help. */
function missingStep(
  reachability: StationReachability,
): MissingStep | { blocked: string } | null {
  if (reachability.managedPolicy)
    return {
      blocked: `Your organization's policy keeps this Station ${currentDeviceNoun().onStationComputer}, so phones can't connect.`,
    };
  switch (reachability.code) {
    case 'not-published':
    case 'serve-elsewhere':
      return reachability.canPublish
        ? 'publish'
        : {
            blocked: `Only the person signed in ${currentDeviceNoun().onStationComputer} can let a phone reach it.`,
          };
    case 'magicdns-off':
      return 'dns';
    case 'lan-http-only':
    case 'no-tailscale':
      return reachability.detail === 'signed-out' ||
        reachability.detail === 'stopped'
        ? 'open-tailscale'
        : 'install';
    default:
      return null;
  }
}

const STEP_TITLES: Record<MissingStep, () => string> = {
  install: () => `Get Tailscale ${currentDeviceNoun().onStationComputer}`,
  'open-tailscale': () => 'Open Tailscale and sign in',
  dns: () => 'Turn on MagicDNS and HTTPS',
  publish: () => `Let your phone reach ${currentDeviceNoun().stationComputer}`,
};

function stepDetail(step: MissingStep, reachability: StationReachability) {
  switch (step) {
    case 'install':
      return `Your phone needs a private way to reach ${currentDeviceNoun().stationComputer}. Tailscale gives it one. Install it here and on your phone.`;
    case 'open-tailscale':
      return `Open Tailscale ${currentDeviceNoun().onStationComputer} and sign in with the account your phone uses.`;
    case 'dns':
      return reachability.detail === 'https-off'
        ? 'Turn on HTTPS certificates once, in Tailscale’s settings.'
        : 'Turn on MagicDNS and HTTPS certificates once, in Tailscale’s settings.';
    case 'publish':
      return `Station gets a private address that only devices in your own Tailscale network can open. Nothing goes on the public internet.${
        reachability.code === 'serve-elsewhere'
          ? ' Other apps you share keep their addresses.'
          : ''
      }`;
  }
}

/**
 * What still keeps a phone from reaching this Station: one step at a time.
 * The panel watches the Station's own diagnosis, so finishing a step moves
 * this on without anybody asking it to look again.
 */
export function StationReachabilityFix({
  reachability,
  publishing,
  error,
  stranded = null,
  onPublish,
  onStopSharing,
}: {
  reachability: StationReachability;
  publishing: boolean;
  error: string | null;
  /** An address a failed change may have left shared. */
  stranded?: StrandedAddress | null;
  onPublish: () => void;
  onStopSharing?: (origin: string) => void;
}) {
  const missing = missingStep(reachability);
  const step = typeof missing === 'string' ? missing : null;
  // What is already in place, said once; an uninstalled Tailscale has nothing.
  const done =
    step === 'open-tailscale'
      ? 'Tailscale is installed'
      : step === 'dns' || step === 'publish'
        ? 'Tailscale is running here'
        : null;
  const steps = step
    ? [
        ...(done ? [{ title: done, state: 'done' as const }] : []),
        { title: STEP_TITLES[step](), state: 'current' as const },
        { title: 'Scan the code', state: 'next' as const },
      ]
    : [];
  return (
    <section
      aria-label="Let your phone reach this Station"
      className="add-phone__steps"
    >
      {steps.length > 0 && (
        <ol>
          {steps.map(({ title, state }, index) => (
            <li
              key={title}
              data-state={state}
              aria-current={state === 'current' ? 'step' : undefined}
            >
              <span aria-hidden="true">
                {state === 'done' ? '✓' : index + 1}
              </span>
              {title}
              {state === 'done' && <span className="sr-only"> (done)</span>}
            </li>
          ))}
        </ol>
      )}
      <p>
        {step
          ? stepDetail(step, reachability)
          : typeof missing === 'object' && missing
            ? missing.blocked
            : ''}
      </p>
      {step === 'publish' && (
        <button
          type="button"
          style={primaryBtnStyle}
          disabled={publishing}
          onClick={onPublish}
        >
          {publishing ? 'Setting it up…' : 'Set it up'}
        </button>
      )}
      {step === 'install' && (
        <a
          style={primaryLinkStyle}
          href={TAILSCALE_DOWNLOAD_URL}
          target="_blank"
          rel="noopener noreferrer"
        >
          Get Tailscale
        </a>
      )}
      {step === 'dns' && (
        <a
          style={primaryLinkStyle}
          href={TAILSCALE_DNS_SETTINGS_URL}
          target="_blank"
          rel="noopener noreferrer"
        >
          Open Tailscale settings
        </a>
      )}
      {step && step !== 'publish' && (
        <p className="add-phone__quiet">
          Station continues by itself once Tailscale is ready.
        </p>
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
      {reachability.listener === 'network' && step && (
        <p className="add-phone__quiet">
          Station app on your phone, and the same Wi-Fi? Open the app there and
          choose Nearby Stations instead.
        </p>
      )}
    </section>
  );
}
