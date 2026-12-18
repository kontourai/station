/**
 * ConsentChannelService — the runtime's handle on the distinct-origin consent
 * surface (archive#3677).
 *
 * It owns the {@link ConsentTransactionStore} (shared between the main API,
 * which CREATES transactions and answers status polls, and the consent
 * listener, which renders reviews and accepts decisions) plus the truthful
 * availability state of the listener itself.
 *
 * Failure policy (owner decision 3): the consent listener being down makes
 * every authority-bearing approval UNAVAILABLE — reported truthfully, never
 * degraded open — while Station's main surface stays usable. The state here
 * is what the approval-request routes consult before minting a review URL.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import type { StationRoutesResponse } from '@kontourai/station-contracts/station-routes';
import {
  ConsentTransactionStore,
  LOCAL_CONSENT_TENANT,
} from './consent-transactions.js';

/**
 * Transaction-bound decision session cookie (the bearer-only-UI path): the
 * main API mints it when it creates a transaction for a verified principal.
 * It carries exactly "may decide this transaction" — never a general bearer.
 * Cookies are host-scoped, not port-scoped, so it reaches the consent
 * listener on the same hostname.
 */
export const CONSENT_SESSION_COOKIE = 'station-consent';
// A distinct name avoids ambiguity with the broader /consent cookie when
// the browser also sends a task review's transaction-path cookie.
export const TASK_REVIEW_COOKIE = 'station-task-review';

type ConsentChannelState =
  | { readonly status: 'listening'; readonly port: number }
  | { readonly status: 'unavailable'; readonly reason: string };

/** The path the consent listener serves a review at, for URL construction. */
function consentReviewPath(transactionId: string): string {
  return `/consent/${encodeURIComponent(transactionId)}`;
}

export class ConsentChannelService {
  readonly store: ConsentTransactionStore;
  readonly tenantId = LOCAL_CONSENT_TENANT;
  #state: ConsentChannelState = {
    status: 'unavailable',
    reason: 'The consent listener has not started.',
  };

  /**
   * The configured HTTPS consent origin (`STATION_TRUSTED_CONSENT_ORIGIN`,
   * already validated by `parseTrustedConsentOrigin`), or null for the
   * default per-request http URL.
   */
  readonly #legacyOrigin: string | null;
  readonly #publication = new AsyncLocalStorage<
    NonNullable<StationRoutesResponse['publication']>
  >();
  readonly #resolvePublication?: () => Promise<
    NonNullable<StationRoutesResponse['publication']>
  >;
  readonly #reviewOrigins = new Map<
    string,
    { partition: string; transactionId: string; origin: string }
  >();

  constructor(
    options: {
      now?: () => number;
      trustedOrigin?: string | null;
      resolvePublication?: () => Promise<
        NonNullable<StationRoutesResponse['publication']>
      >;
    } = {},
  ) {
    this.store = new ConsentTransactionStore({ now: options.now });
    this.#legacyOrigin = options.trustedOrigin ?? null;
    this.#resolvePublication = options.resolvePublication;
  }

  get trustedOrigin(): string | null {
    const publication = this.#publication.getStore();
    return publication ? publication.consentOrigin : this.#legacyOrigin;
  }

  get publication(): StationRoutesResponse['publication'] {
    const publication = this.#publication.getStore();
    return publication?.status === 'disabled' ? undefined : publication;
  }

  async withPublication<T>(operation: () => Promise<T>): Promise<T> {
    if (!this.#resolvePublication) return operation();
    return this.#publication.run(await this.#resolvePublication(), operation);
  }

  acceptsReviewOrigin(
    transactionId: string,
    partition: string,
    origin: string,
  ): boolean {
    if (this.publication && origin !== this.trustedOrigin) return false;
    const pinned = this.#reviewOrigins.get(
      JSON.stringify([partition, transactionId]),
    );
    return pinned === undefined || pinned.origin === origin;
  }

  state(): ConsentChannelState {
    return this.#state;
  }

  markListening(port: number): void {
    this.#state = { status: 'listening', port };
  }

  markUnavailable(reason: string): void {
    this.#state = { status: 'unavailable', reason };
  }

  /**
   * The absolute review URL for a transaction, preserving the REQUEST-VISIBLE
   * hostname and changing only the port (owner decision 4): `localhost`,
   * `127.0.0.1`, a LAN IP, and a MagicDNS name are different cookie hosts and
   * must not be collapsed to any one of them. When
   * `STATION_TRUSTED_CONSENT_ORIGIN` is configured, that exact origin is
   * issued instead.
   *
   * `requestHostHeader` is the `Host` header of the request that asked for
   * the URL. `null` when the listener is unavailable or the header is
   * unusable — callers must refuse rather than guess a hostname.
   */
  reviewUrlFor(
    requestHostHeader: string | undefined,
    transactionId: string,
    partition: string = this.tenantId,
  ): string | null {
    const state = this.#state;
    if (state.status !== 'listening') return null;
    if (!/^[A-Za-z0-9:_-]{1,128}$/.test(partition)) return null;
    const path =
      consentReviewPath(transactionId) +
      (partition === this.tenantId
        ? ''
        : `?scope=${encodeURIComponent(partition)}`);
    // A configured HTTPS origin is the operator's statement of where the
    // consent listener is reachable; the request's Host plays no part.
    if (this.trustedOrigin !== null) {
      if (this.publication) {
        for (const [key, review] of this.#reviewOrigins) {
          if (!this.store.get(review.partition, review.transactionId))
            this.#reviewOrigins.delete(key);
        }
        const key = JSON.stringify([partition, transactionId]);
        const pinned = this.#reviewOrigins.get(key);
        if (pinned !== undefined && pinned.origin !== this.trustedOrigin)
          return null;
        this.#reviewOrigins.set(key, {
          partition,
          transactionId,
          origin: this.trustedOrigin,
        });
      }
      return `${this.trustedOrigin}${path}`;
    }
    if (this.publication) return null;
    if (!requestHostHeader) return null;
    let hostname: string;
    try {
      hostname = new URL(`http://${requestHostHeader}`).hostname;
    } catch {
      return null;
    }
    if (!hostname) return null;
    // WHATWG URL keeps IPv6 hostnames bracketed (`[::1]`), so the value is
    // already authority-ready.
    return `http://${hostname}:${state.port}${path}`;
  }
}
