import { useConnections } from '@kontourai/station-connect';
import type { ReactNode } from 'react';
import {
  useStationRoutesPreview,
  useStationRoutesQuery,
} from '../connections/useStationRoutes';
import { InlineLink } from '../InlineLink';
import './secureConnection.css';

/**
 * A page served over plain HTTP from another computer gets no microphone from
 * the browser, whichever speech service is chosen. Dictation and Talk fail
 * for this one reason, so both ask here for the way forward.
 */
export function microphoneNeedsSecureConnection() {
  return typeof window !== 'undefined' && window.isSecureContext === false;
}

export interface SecureConnectionRecovery {
  description: string;
  action: ReactNode;
}

/**
 * The HTTPS origin a reported address names, or `null` when it is not one
 * the link may use. The address is the Station's own report, read as data:
 * it is parsed, and only its origin is kept, so nothing it carries beyond
 * scheme, host and port (a path, a query, a fragment) can change where the
 * link goes. An address that is not HTTPS, does not parse, or carries a
 * user name or password (`https://station.example@elsewhere.example` names
 * `elsewhere.example`) is refused.
 */
export function secureOrigin(reported: string): string | null {
  let url: URL;
  try {
    url = new URL(reported);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || url.username || url.password) return null;
  return url.origin;
}

/** This page's path on another address of the same Station. */
function sameplace(origin: string) {
  // The fragment stays behind: it is where a sign-in link carries its secret.
  return `${origin}${window.location.pathname}${window.location.search}`;
}

/**
 * What the active Station's own routes offer. An HTTPS address it reports is
 * opened at this same page; the browser holds no sign-in for that address,
 * so the person signs in there. With none reported, the Routes settings hold
 * the setup. `null` when the routes cannot be read, or there is nowhere to
 * send the person: the caller keeps its plain sentence.
 */
function useRecovery(onNavigate?: () => void): SecureConnectionRecovery | null {
  const { activeConnection } = useConnections();
  const routes = useStationRoutesQuery(activeConnection, true);
  const routesSettings = useStationRoutesPreview();
  if (!routes.data) return null;
  const secure = routes.data.routes
    .map((route) => secureOrigin(route.url))
    .find((origin) => origin !== null);
  if (secure)
    return {
      description:
        'The microphone needs HTTPS. This Station has an HTTPS address, where you sign in again.',
      action: (
        <a
          className="button button--primary secure-connection-open"
          href={sameplace(secure)}
        >
          Open over HTTPS
        </a>
      ),
    };
  if (!routesSettings) return null;
  return {
    description:
      'The microphone needs HTTPS, and this Station reports no HTTPS address yet.',
    action: (
      <InlineLink
        className="button button--secondary"
        to="/settings?view=devices&highlight=station-routes"
        onNavigate={onNavigate}
      >
        Set up HTTPS
      </InlineLink>
    ),
  };
}

function Insecure({
  onNavigate,
  children,
}: {
  onNavigate?: () => void;
  children: (recovery: SecureConnectionRecovery | null) => ReactNode;
}) {
  return children(useRecovery(onNavigate));
}

/**
 * Hands `children` the recovery when the microphone is what is missing
 * (`when`) and the page is insecure. Otherwise the routes are not read and
 * `children` gets `null`.
 */
export function SecureConnectionGate({
  when,
  onNavigate,
  children,
}: {
  when: boolean;
  onNavigate?: () => void;
  children: (recovery: SecureConnectionRecovery | null) => ReactNode;
}) {
  return when && microphoneNeedsSecureConnection() ? (
    <Insecure onNavigate={onNavigate}>{children}</Insecure>
  ) : (
    children(null)
  );
}
