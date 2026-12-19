/**
 * The single-use capabilities a browser on this computer redeems for a
 * sign-in (`#station-ui-bootstrap=<token>`).
 *
 * Two exchanges mint them: the local-grant secret's
 * `pairing/mint-ui-bootstrap` route and, for a Station with the pinned local
 * listener (#6019), host enrollment's `browser` purpose. Both write here, so
 * a link from either is redeemed by the one `pairing/ui-bootstrap` route and
 * a fresh mint for a purpose replaces any unspent link for it, whichever
 * exchange minted that one.
 */
import { randomBytes } from 'node:crypto';

/**
 * What a capability is FOR. Each purpose owns its own slot, so a mint for one
 * cannot invalidate an unspent capability for another (#1259).
 *
 * Closed on purpose: an open vocabulary would let a caller allocate unbounded
 * slots, and would make "which capabilities are live" unanswerable.
 */
export const UI_BOOTSTRAP_PURPOSES = ['launcher', 'api-docs'] as const;
export type UiBootstrapPurpose = (typeof UI_BOOTSTRAP_PURPOSES)[number];

export class UiBootstrapCapabilities {
  readonly #slots = new Map<UiBootstrapPurpose, string>();

  /** Mints a fresh capability for `purpose`, replacing an unspent one. */
  mint(purpose: UiBootstrapPurpose): string {
    const token = randomBytes(32).toString('base64url');
    this.#slots.set(purpose, token);
    return token;
  }

  /** Installs a capability issued elsewhere (the launcher's boot token). */
  set(purpose: UiBootstrapPurpose, token: string): void {
    this.#slots.set(purpose, token);
  }

  get(purpose: UiBootstrapPurpose): string | undefined {
    return this.#slots.get(purpose);
  }

  /** Spends the capability for `purpose`. */
  delete(purpose: UiBootstrapPurpose): void {
    this.#slots.delete(purpose);
  }
}
