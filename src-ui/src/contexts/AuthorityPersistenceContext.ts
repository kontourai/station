import type { AuthorityObservation } from '@kontourai/station-contracts/authority-observation';
import { createContext, useContext } from 'react';
import type { AuthorityPersistenceStatus } from '../lib/authorityNamespace';

export interface AuthorityPersistenceContextValue {
  status: AuthorityPersistenceStatus;
  /** Verified durable namespace; null while current authority is unverified. */
  namespace: string | null;
  observation: AuthorityObservation | null;
  /**
   * The Station refused this credential (401): a definite "no person", unlike
   * the other 'unavailable' states (no connection, a native relay account not
   * ready yet). Absent means false.
   */
  refused?: boolean;
  /**
   * Who this page last confirmed here, while nobody is confirmed now. It is
   * no permission: it only keeps their unsent words from the next person.
   */
  lastConfirmed?: AuthorityObservation;
  /** Who this page confirmed first here. Words typed before that are theirs. */
  firstConfirmed?: AuthorityObservation;
  /**
   * Present while a device waits for its owner or an observation failed for a reason other than a refusal:
   * reads it again. The connection health signal calls it on reconnect, since
   * a route-only outage (a VPN dropping while Wi-Fi stays up) fires no
   * browser `online` event for the observation's own reconnect retry.
   */
  reobserve?: () => void;
  /**
   * Present with `reobserve`: asks beside the interface, and rebuilds it only
   * when the answer changed. For a returning event stream, which can break
   * again and again, and which the rebuilt interface opens anew.
   */
  askAgain?: () => void;
}

export const AuthorityPersistenceContext =
  createContext<AuthorityPersistenceContextValue>({
    status: 'unavailable',
    namespace: null,
    observation: null,
  });

export function useAuthorityPersistence(): AuthorityPersistenceContextValue {
  return useContext(AuthorityPersistenceContext);
}

/** Boot capability for the current verified authority activation. */
export interface ClientBootstrapReadiness {
  status: 'pending' | 'settled';
  sharedRealtime: boolean;
  authorityKey?: string;
}

export const ClientBootstrapContext = createContext<ClientBootstrapReadiness>({
  status: 'settled',
  sharedRealtime: false,
});

export function useClientBootstrapReadiness(): ClientBootstrapReadiness {
  return useContext(ClientBootstrapContext);
}
