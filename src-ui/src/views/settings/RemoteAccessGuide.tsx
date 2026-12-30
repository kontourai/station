import {
  checkPairingEndpoint,
  connectionAcceptsRoutes,
  type SavedConnection,
  useConnections,
} from '@kontourai/station-connect';
import { currentDeviceNoun } from '@kontourai/station-connect/current-device';
import { PAIRING_LABELS } from '@kontourai/station-contracts/pairing-copy';
import { isLoopbackOrUnspecifiedHost } from '@kontourai/station-contracts/station-routes';
import { authenticatedFetch } from '@kontourai/station-sdk';
import { Field } from '@kontourai/ui/react';
import { useEffect, useRef, useState } from 'react';
import { ActionRow } from '../../components/ActionRow';
import { Button } from '../../components/Button';
import { DisclosureToggle } from '../../components/DisclosureToggle';
import { InlineLink } from '../../components/InlineLink';
import {
  ArrowRightGlyph,
  CheckGlyph,
  ExternalLinkGlyph,
  GlobeGlyph,
  LockGlyph,
  PhoneGlyph,
  ShieldGlyph,
} from '../../components/icons/Glyph';
import { ErrorState } from '../../components/state';
import { useManagedRemoteClientsRefusal } from '../../hooks/useManagedRemoteClientsRefusal';
import { COMPUTERS_PATH } from '../connections-hub/connection-sections';
import { stationSectionPath } from '../station/station-sections';

interface GuideProps {
  connection: SavedConnection;
  onAdded: () => void;
}

export function RemoteAccessGuide(props: GuideProps) {
  const [open, setOpen] = useState(false);
  const { connection } = props;
  if (
    connection.brokerRoute ||
    connection.nativeBrokerRoute ||
    connection.sshForward
  )
    return null;
  return (
    <>
      <DisclosureToggle
        expanded={open}
        onToggle={() => setOpen(!open)}
        className="station-routes__guide-toggle"
      >
        Set up remote access
      </DisclosureToggle>
      {open && <SetupSteps {...props} />}
    </>
  );
}

const methods = [
  {
    id: 'tailscale',
    name: 'Tailscale',
    via: 'Private network',
    icon: LockGlyph,
    summary: 'Use your private Tailscale network without publishing Station.',
    steps:
      'Join both devices to the same network. On the host, run tailscale serve for the local Station app.',
    guide: 'https://tailscale.com/kb/1312/serve',
  },
  {
    id: 'caddy',
    name: 'Caddy',
    via: 'Your proxy',
    icon: GlobeGlyph,
    summary:
      'Your server accepts public HTTPS traffic. Keep Station’s backend ports private.',
    steps:
      'Point your domain at the Caddy host. Forward HTTPS to the Station app.',
    guide:
      'https://github.com/kontourai/station/blob/main/deploy/public-ingress/README.md',
  },
  {
    id: 'cloudflare',
    name: 'Cloudflare',
    via: 'Public tunnel',
    icon: GlobeGlyph,
    summary:
      'Cloudflare can read web traffic. The tunnel needs no open inbound port.',
    steps:
      'Run cloudflared on the host and point a public hostname at the local Station app.',
    guide: 'https://developers.cloudflare.com/tunnel/get-started/',
  },
  {
    id: 'relay',
    name: 'Self-hosted relay',
    via: 'Encrypted relay',
    icon: ShieldGlyph,
    summary:
      'Keep Station private. A relay invitation adds a separate connection.',
    steps:
      'Run a broker and a TURN server, then start the Station connector. Share a relay invitation and verify the Station key separately.',
    guide:
      'https://github.com/kontourai/station/blob/main/docs/guides/self-hosted-broker.md',
  },
] as const;
type Method = (typeof methods)[number];

function RouteDiagram({ method }: { method: Method }) {
  return (
    <div className="station-routes__diagram">
      <span>
        <PhoneGlyph />
        Your device
      </span>
      <div className="station-routes__line">
        <ArrowRightGlyph />
      </div>
      <span>
        <method.icon />
        {method.via}
      </span>
      <div className="station-routes__line">
        <ArrowRightGlyph />
      </div>
      <span>
        <img src="/favicon.png" alt="" width="24" height="24" />
        Station
      </span>
    </div>
  );
}

function SetupSteps(props: GuideProps) {
  const refusal = useManagedRemoteClientsRefusal();
  const [method, setMethod] = useState<Method>(methods[0]);
  const [details, setDetails] = useState(false);
  if (refusal) return <p className="settings__section-note">{refusal}</p>;
  return (
    <div className="content-stack station-routes__guide">
      <div
        role="radiogroup"
        aria-label="How will you connect?"
        className="station-routes__methods"
      >
        {methods.map((option) => (
          <label key={option.id} className="station-routes__method">
            <input
              type="radio"
              name="remote-access-method"
              value={option.id}
              checked={option === method}
              onChange={() => {
                setMethod(option);
                setDetails(false);
              }}
            />
            {option.id === 'relay' ? (
              <ShieldGlyph className="station-routes__mark" />
            ) : (
              <span
                aria-hidden="true"
                className="station-routes__mark"
                data-provider={option.id}
              />
            )}
            {option.name}
            {option === method && (
              <CheckGlyph className="station-routes__selected" />
            )}
          </label>
        ))}
      </div>
      <div>
        <RouteDiagram method={method} />
        <p aria-live="polite">{method.summary}</p>
        <DisclosureToggle
          className="station-routes__guide-toggle"
          expanded={details}
          onToggle={() => setDetails(!details)}
        >
          Setup instructions
        </DisclosureToggle>
        {details && (
          <div className="content-stack">
            <p>{method.steps}</p>
            {(method.id === 'caddy' || method.id === 'cloudflare') && (
              <p>
                Require sign-in and allow the exact HTTPS origin in Station
                before publishing. Anyone may reach the sign-in page.
              </p>
            )}
            {method.id !== 'relay' && (
              <p>
                Test from your phone with Wi-Fi off, then pair the phone from
                the host.
              </p>
            )}
            <InlineLink
              className="tap-target station-routes__guide-link"
              external
              to={method.guide}
            >
              {method.name} setup guide <ExternalLinkGlyph />
            </InlineLink>
          </div>
        )}
      </div>
      {method.id === 'relay' ? (
        <InlineLink
          className="tap-target station-routes__guide-link"
          to={COMPUTERS_PATH}
        >
          Open relay setup in Computers <ArrowRightGlyph />
        </InlineLink>
      ) : (
        <CheckAddress key={method.id} {...props} />
      )}
    </div>
  );
}

function httpsAddress(value: string) {
  const raw = value.trim();
  if (!/^https:\/\/[^/?#@\\\s]+\/?$/i.test(raw) || !URL.canParse(raw))
    return null;
  const url = new URL(raw);
  if (url.port === '0' || isLoopbackOrUnspecifiedHost(url.hostname))
    return null;
  return url.origin;
}

const problems = {
  'different-station':
    'A different Station answered. Check where the address points.',
  unreachable:
    'The host couldn’t reach Station. Check HTTPS or try again later if DNS just changed.',
  unchecked:
    'Use a device allowed to invite others. If the host can’t check addresses, update Station.',
  unchanged: 'No route was added. Check the saved addresses above.',
};

type AddressResult =
  | keyof typeof problems
  | 'checking'
  | 'same-station'
  | 'added';

function CheckResult({
  result,
  known,
  editable,
}: {
  result?: AddressResult;
  known: boolean;
  editable: boolean;
}) {
  if (!result || result === 'checking') return null;
  if (result === 'added')
    return (
      <p role="status">
        Route added to {currentDeviceNoun().noun}. You may need to sign in at
        the new address.
      </p>
    );
  if (result !== 'same-station')
    return <ErrorState variant="compact" title={problems[result]} />;
  return (
    <p role="status">
      The Station ID matches.{' '}
      {known
        ? 'Already listed.'
        : editable
          ? `Saving lets ${currentDeviceNoun().noun} use the address to connect.`
          : 'Use the address when pairing.'}
    </p>
  );
}

function CheckAddress({ connection, onAdded }: GuideProps) {
  const { apiBase, addRoute } = useConnections();
  const [address, setAddress] = useState('');
  const [result, setResult] = useState<AddressResult>();
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);
  const origin = httpsAddress(address);
  const known = connection.endpoints.some(
    (endpoint) => endpoint.url === origin,
  );
  const saveRoute = connectionAcceptsRoutes(connection) ? addRoute : undefined;
  async function check(endpoint: string) {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setResult('checking');
    const answer = await checkPairingEndpoint(
      (path, init) =>
        authenticatedFetch(apiBase + path, {
          ...init,
          signal: controller.signal,
        }),
      endpoint,
    );
    if (!controller.signal.aborted) setResult(answer);
  }
  return (
    <form
      className="content-stack"
      onSubmit={(event) => {
        event.preventDefault();
        if (origin && result !== 'checking') void check(origin);
      }}
    >
      <Field
        htmlFor="remote-route"
        label="Station HTTPS address"
        hint="Use a trusted domain. The host checks the public Station ID."
      >
        <input
          id="remote-route"
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          className="station-routes__input"
          type="text"
          inputMode="url"
          placeholder="https://station.example.com"
          maxLength={2048}
          value={address}
          onChange={(event) => {
            request.current?.abort();
            setAddress(event.target.value);
            setResult(undefined);
          }}
        />
      </Field>
      {address.trim() && !origin && (
        <p className="settings__section-note">
          Use an HTTPS address another device can reach. Leave off paths,
          passwords and invitation codes.
        </p>
      )}
      <CheckResult
        result={result}
        known={known}
        editable={Boolean(saveRoute)}
      />
      <ActionRow
        primaryFirst
        overflowLabel="More route actions"
        primary={
          result === 'same-station' && origin && saveRoute && !known ? (
            <Button
              key="save"
              variant="primary"
              type="button"
              onClick={() => {
                try {
                  if (!saveRoute(connection.id, origin)) {
                    setResult('unchanged');
                    return;
                  }
                } catch {
                  setResult('unchanged');
                  return;
                }
                setResult('added');
                onAdded();
              }}
            >
              Save route
            </Button>
          ) : (
            <Button
              key="check"
              variant="primary"
              type="submit"
              disabled={!origin || result === 'checking'}
            >
              {result === 'checking' ? 'Checking…' : 'Check address'}
            </Button>
          )
        }
        secondary={
          (result === 'same-station' || result === 'added') && (
            <InlineLink
              className="tap-target station-routes__guide-link"
              to={stationSectionPath('devices')}
            >
              {PAIRING_LABELS.connectDevice} <ArrowRightGlyph />
            </InlineLink>
          )
        }
      />
    </form>
  );
}
