import {
  MAX_STATION_ROUTES,
  type StationRoutesResponse,
} from '@kontourai/station-contracts/station-routes';
import { parseTrustedConsentOrigin } from '../consent/consent-origin.js';
import { createPublicIngressOriginResolver } from '../tailscale/public-ingress-origin.js';
import { resolveTailscaleAuthority } from '../tailscale/tailscale-authority.js';
import {
  APP_ORIGIN_INDETERMINATE,
  type AppOriginObservation,
} from './lan-discovery.js';

/** How often an unchanged app address is asked of Tailscale again. */
const SETTLED_ORIGIN_MS = 60_000;

type Publication = NonNullable<StationRoutesResponse['publication']>;

export class RoutePublications {
  private readonly app: ReturnType<typeof createPublicIngressOriginResolver>;
  /** The last app address named to nearby devices, and how often in a row. */
  private nearby?: { origin: string; looks: number; at: number };

  constructor(
    private readonly input: {
      appPorts: readonly number[];
      consentPort: number;
      enabled: () => boolean;
      configuredOrigin: () => string | undefined | Promise<string | undefined>;
      legacyOrigin: string | null;
      cli?: Parameters<typeof createPublicIngressOriginResolver>[0]['cli'];
    },
  ) {
    let authority: Awaited<ReturnType<typeof resolveTailscaleAuthority>>;
    const cli =
      input.cli ??
      (async (args: readonly string[]) => {
        if (authority?.kind !== 'trusted')
          authority = await resolveTailscaleAuthority();
        // No Tailscale this Station may run (absent or untrusted) is a settled
        // answer, not a failed lookup.
        if (authority.kind !== 'trusted')
          return { stdout: '', exitCode: null, unavailable: true };
        return authority.command(args);
      });
    this.app = createPublicIngressOriginResolver({
      localPorts: input.appPorts,
      cli,
    });
  }

  /**
   * The single app address Nearby discovery may name: present only while the
   * preview is on and exactly one owned HTTPS app origin exists. Several, or
   * none, leave the hint out rather than choose one. A lookup that failed,
   * timed out or found Tailscale offline is `indeterminate`, so the caller can
   * keep what it last advertised instead of withdrawing on a transient miss.
   *
   * Each lookup starts the Tailscale CLI twice, so a caller that only looks
   * again and again passes `mayRepeat`: once two lookups in a row gave the same
   * address, it gets that one for a minute. `changed` asks anew after Station
   * itself changed its addresses, past even a second-old answer. The address is
   * only a hint; who may connect is decided elsewhere, by its own lookup.
   */
  async nearbyAppOrigin(
    look: { mayRepeat?: boolean; changed?: boolean } = {},
  ): Promise<AppOriginObservation> {
    if (!this.input.enabled()) {
      this.nearby = undefined;
      return undefined;
    }
    const last = look.mayRepeat ? this.nearby : undefined;
    if (
      last &&
      last.looks > 1 &&
      performance.now() - last.at < SETTLED_ORIGIN_MS
    )
      return last.origin;
    this.nearby = undefined;
    if (look.changed) this.app.invalidate();
    const at = performance.now();
    const observed = await this.app.ownedOriginsObservation();
    if (observed.outcome === 'indeterminate') return APP_ORIGIN_INDETERMINATE;
    if (observed.origins.length !== 1) return undefined;
    const origin = observed.origins[0]!;
    this.nearby = {
      origin,
      looks: last?.origin === origin ? last.looks + 1 : 1,
      at,
    };
    return origin;
  }

  async resolve(): Promise<Publication> {
    if (!this.input.enabled()) {
      return {
        consentOrigin: this.input.legacyOrigin,
        source: this.input.legacyOrigin ? 'configured' : 'unavailable',
        appOrigins: [],
        status: 'disabled',
      };
    }
    const configured = await this.input.configuredOrigin();
    const origin =
      configured === undefined
        ? this.input.legacyOrigin
        : parseTrustedConsentOrigin(configured);
    const [appOrigins, consentOrigins] = await Promise.all([
      this.app.ownedOrigins(),
      this.app.ownedOrigins([this.input.consentPort]),
    ]);
    const publishedAppOrigins = appOrigins.slice(0, MAX_STATION_ROUTES);
    if (origin)
      return {
        consentOrigin: appOrigins.includes(origin) ? null : origin,
        source: 'configured',
        appOrigins: publishedAppOrigins,
        status: appOrigins.includes(origin) ? 'unavailable' : 'ready',
      };
    const candidates = consentOrigins.filter((candidate) =>
      appOrigins.some(
        (app) =>
          new URL(app).hostname === new URL(candidate).hostname &&
          app !== candidate,
      ),
    );
    const consentOrigin = candidates.length === 1 ? candidates[0]! : null;
    return {
      consentOrigin,
      source: consentOrigin ? 'tailscale' : 'unavailable',
      appOrigins: publishedAppOrigins,
      status: consentOrigin
        ? 'ready'
        : candidates.length > 1
          ? 'ambiguous'
          : 'unavailable',
    };
  }
}
