/**
 * #6048 slice 3: Connect a device says why a phone cannot reach this Station
 * and offers the one step that fixes it. Mounted by
 * `configureDevicePairingHostRoutes`, which supplies the caller checks; the
 * Tailscale work lives in `services/connections/tailscale-serve-exposure.ts`.
 *
 * Graduated from the `host-reachability` Feature Preview on 2026-12-21; a
 * hosted runtime never mounts the options and answers 404. Everyone may read
 * the diagnosis. Make reachable is a Developer tools action (2026-12-24): a
 * publish is refused with `developer_tools_off` unless its request says
 * Developer tools is on, or this home kept the action because its preview was
 * saved on (`hostReachabilityKept`). That is what the panel offers, not an
 * authority. Removal only ever turns a mapping off and never needs it, so
 * anyone who tried sharing can undo it. Publishing and removal are refused
 * under a managed policy that keeps Station on this computer, and to anyone
 * but the operator on this computer.
 */
import {
  isTrustedConsentOrigin,
  STATION_REACHABILITY_PATH,
  STATION_TAILNET_PUBLISH_PATH,
  STATION_TAILNET_UNPUBLISH_PATH,
  type StationReachability,
  type StationRoute,
  type StationTailnetPublishError,
  type StationTailnetPublishRequest,
} from '@kontourai/station-contracts/station-routes';
import type { Context } from 'hono';
import {
  createTailnetExposureQueue,
  diagnoseStationReachability,
  publishStationOnTailnet,
  type StationEndpointProbe,
  type TailscaleRunner,
  unpublishStationFromTailnet,
} from '../../services/connections/tailscale-serve-exposure.js';
import type { StationHttpApp } from '../bootstrap/station-http-app.js';

export interface StationReachabilityRouteOptions {
  /** True under a managed policy that allows no remote clients. */
  readonly localClientsOnly: () => boolean;
  /**
   * True when this home keeps Make reachable without Developer tools (its
   * `host-reachability` preview was saved on), read at each request.
   */
  readonly publishKept: () => boolean;
  /** This Station's API port: what a Serve mapping proxies to. */
  readonly apiPort: number;
  /** This Station's routes answer (`GET /api/system/routes`). */
  readonly routes: () => Promise<readonly StationRoute[]>;
  /** Whether the API listener accepts connections from this computer only. */
  readonly loopbackOnly: () => boolean;
  readonly environmentId: () => Promise<string>;
  readonly runner: TailscaleRunner;
  /** Forget cached Serve lookups after a change. */
  readonly invalidate: () => void;
  readonly probe?: StationEndpointProbe;
  readonly probeDeadlineMs?: number;
  readonly probeIntervalMs?: number;
}

const ERROR_STATUS: Record<StationTailnetPublishError, 403 | 409 | 502 | 504> =
  {
    managed_policy: 403,
    developer_tools_off: 403,
    tailscale_unavailable: 409,
    magicdns_off: 409,
    no_free_port: 409,
    serve_failed: 502,
    probe_mismatch: 409,
    probe_unreachable: 504,
    not_owned: 409,
    port_taken: 409,
    serve_unverified: 502,
    remove_failed: 502,
  };

/** The refusal body: the code, and what may still be shared. */
function failureBody(outcome: {
  readonly error: StationTailnetPublishError;
  readonly detail?: string;
  readonly origin?: string;
  readonly teardown?: string;
}) {
  return {
    error: outcome.error,
    ...(outcome.detail ? { detail: outcome.detail } : {}),
    ...(outcome.origin ? { origin: outcome.origin } : {}),
    ...(outcome.teardown ? { teardown: outcome.teardown } : {}),
  };
}

type HonoApp = StationHttpApp;

export function configureStationReachabilityRoutes(
  app: HonoApp,
  input: {
    readonly reachability: StationReachabilityRouteOptions | undefined;
    readonly isPrincipalCurrent: (request: Request) => boolean;
    readonly mayChangeReachability: (c: Context) => boolean;
    readonly approvalRequiresOperator: (c: Context) => Response;
  },
): void {
  const options = input.reachability;
  const queue = createTailnetExposureQueue();
  /** 404 where this Station does not serve the routes (hosted). */
  const unavailable = (c: Context): Response | undefined =>
    options ? undefined : c.json({ error: 'not_found' }, 404);
  const refuseChange = (c: Context): Response | undefined => {
    if (!input.isPrincipalCurrent(c.req.raw))
      return c.json({ error: 'unauthorized' }, 401);
    if (!input.mayChangeReachability(c))
      return input.approvalRequiresOperator(c);
    if (options!.localClientsOnly())
      return c.json({ error: 'managed_policy' }, ERROR_STATUS.managed_policy);
    return undefined;
  };

  app.get(STATION_REACHABILITY_PATH, async (c) => {
    const refusal = unavailable(c);
    if (refusal) return refusal;
    if (!input.isPrincipalCurrent(c.req.raw))
      return c.json({ error: 'unauthorized' }, 401);
    const reachability = options!;
    c.header('Cache-Control', 'no-store');
    let routes: readonly StationRoute[] = [];
    try {
      routes = await reachability.routes();
    } catch {
      routes = [];
    }
    const loopbackOnly = reachability.loopbackOnly();
    if (reachability.localClientsOnly()) {
      // The policy is the reason; Tailscale is not consulted.
      return c.json({
        code: routes.length > 0 ? 'reachable' : 'no-tailscale',
        listener: loopbackOnly ? 'loopback' : 'network',
        published: [],
        canPublish: false,
        managedPolicy: true,
      } satisfies StationReachability);
    }
    const diagnosis = await diagnoseStationReachability({
      runner: reachability.runner,
      routes,
      loopbackOnly,
      apiPort: reachability.apiPort,
    });
    if (!input.isPrincipalCurrent(c.req.raw))
      return c.json({ error: 'unauthorized' }, 401);
    return c.json({
      ...diagnosis,
      canPublish: input.mayChangeReachability(c),
      ...(reachability.publishKept() ? { publishKept: true } : {}),
    } satisfies StationReachability);
  });

  app.post(STATION_TAILNET_PUBLISH_PATH, async (c) => {
    const refusal = unavailable(c) ?? refuseChange(c);
    if (refusal) return refusal;
    const reachability = options!;
    let request: StationTailnetPublishRequest | null = null;
    try {
      request = (await c.req.json()) as StationTailnetPublishRequest | null;
    } catch {
      request = null;
    }
    if (request?.developerTools !== true && !reachability.publishKept())
      return c.json(
        { error: 'developer_tools_off' },
        ERROR_STATUS.developer_tools_off,
      );
    const environmentId = await reachability.environmentId();
    const outcome = await queue(() =>
      publishStationOnTailnet({
        runner: reachability.runner,
        apiPort: reachability.apiPort,
        environmentId,
        probe: reachability.probe,
        probeDeadlineMs: reachability.probeDeadlineMs,
        probeIntervalMs: reachability.probeIntervalMs,
      }),
    );
    reachability.invalidate();
    if (!outcome.ok)
      return c.json(failureBody(outcome), ERROR_STATUS[outcome.error]);
    return c.json(
      { origin: outcome.origin, configured: outcome.configured },
      outcome.configured ? 201 : 200,
    );
  });

  app.post(STATION_TAILNET_UNPUBLISH_PATH, async (c) => {
    const refusal = options
      ? refuseChange(c)
      : c.json({ error: 'not_found' }, 404);
    if (refusal) return refusal;
    const reachability = options!;
    let origin: unknown;
    try {
      origin = ((await c.req.json()) as { origin?: unknown } | null)?.origin;
    } catch {
      origin = undefined;
    }
    if (typeof origin !== 'string' || !isTrustedConsentOrigin(origin))
      return c.json({ error: 'invalid_request' }, 400);
    const target = origin;
    const outcome = await queue(() =>
      unpublishStationFromTailnet({
        runner: reachability.runner,
        apiPort: reachability.apiPort,
        origin: target,
      }),
    );
    reachability.invalidate();
    if (!outcome.ok)
      return c.json(failureBody(outcome), ERROR_STATUS[outcome.error]);
    return c.json({ status: 'removed', origin: target });
  });
}
