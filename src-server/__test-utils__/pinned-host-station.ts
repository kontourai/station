/**
 * A Station with the pinned local listener (#6019), for tests on both sides
 * of it: the Vitest suite uses it in process, and the desktop app's Rust
 * tests start it through `pinned-host-station-cli.ts`.
 *
 * Nothing here is a stand-in: the real enrollment routes and authentication
 * middleware are served by the real API server provider, with the real
 * pinned listener beside the plain one.
 */
import type { ServerProviderDeps } from '@voltagent/core';
import { configureRuntimeHttp } from '../runtime/bootstrap/runtime-http.js';
import { DIRECT_LISTENER_LINK } from '../runtime/bootstrap/supervisor-link.js';
import { stationHonoServer } from '../runtime/frameworks/voltagent-hono-runtime.js';
import {
  configureHostEnrollmentRoutes,
  type HostEnrollmentAuditRecord,
} from '../runtime/routes/host-enrollment-routes.js';
import { configureRuntimePublicRoutes } from '../runtime/routes/runtime-routes.js';
import {
  assertRuntimeHttpRouteCoverage,
  type RuntimeHttpRouteRegistration,
} from '../security/pairing-route-scopes.js';
import {
  getRuntimeAuthenticatedRequestPrincipal,
  isBoundLocalGrantMintedOperator,
  isBoundRuntimeLocalOperator,
  isRuntimeRequestPrincipalCurrent,
} from '../security/runtime-request-security.js';
import { PinnedHostListener } from '../services/connections/pinned-host-listener.js';
import type { EventBus } from '../services/orchestration/event-bus.js';
import { EnvironmentSecurityService } from '../services/ssh/environment-security-service.js';
import type { Logger } from '../utils/logger.js';

/** An authenticated route that reports what the middleware decided. */
export const PINNED_HOST_PROBE_PATH = '/api/auth/status';

const quiet = () => undefined;
const logger: Logger = {
  info: quiet,
  warn: quiet,
  error: quiet,
  debug: quiet,
  trace: quiet,
  fatal: quiet,
  child: () => logger,
  setLevel: quiet,
  getLevel: () => 'info' as const,
};

interface ProbeApp {
  get(
    path: string,
    handler: (c: {
      req: { raw: Request };
      json: (body: unknown) => Response;
    }) => Response | Promise<Response>,
  ): void;
}

export async function startPinnedHostStation(options: {
  homeDir: string;
  preview?: boolean;
  /** Called by the probe route, inside the request that reached it. */
  onProbe?: (request: Request) => void | Promise<void>;
}) {
  const { homeDir } = options;
  const security = new EnvironmentSecurityService({ homeDir });
  await security.initialize();
  const state = { preview: options.preview ?? true };
  const audit: HostEnrollmentAuditRecord[] = [];
  const issued: Array<{
    purpose: string;
    deviceId: string;
    deviceName: string;
  }> = [];
  const pinned = new PinnedHostListener({ homeDir, intervalMs: 20 });
  pinned.setPreview(() => state.preview);
  const config = {
    port: 0,
    hostname: '127.0.0.1',
    enableWebSocket: false,
    configureFullApp: ({ app }) => {
      // The order production uses: the security boundary first, so every
      // route below is admitted by it.
      configureRuntimeHttp({
        app: app as never,
        logger,
        eventBus: { emit: quiet } as unknown as EventBus,
        security: {
          verifyCredential: (credential, request) =>
            request
              ? security.authorizeCredential(credential, request)
              : security.verifyCredential(credential),
          recognizeCredential: (credential) =>
            security.verifyCredential(credential),
          resolveGrantedScope: (credential) =>
            security.resolveGrantedScope(credential),
          resolveCredentialAuthority: (credential) =>
            security.devicePairing.identifyDevice(credential)
              ? 'device-credential'
              : undefined,
          resolveCredentialDeviceId: (credential) =>
            security.identifyDevice(credential)?.id,
          resolveCredentialLocality: (credential) =>
            security.credentialLocality(credential),
          resolveCredentialMintKind: (credential) =>
            security.credentialMintKind(credential),
          allowedOrigins: [],
        },
      });
      configureRuntimePublicRoutes(app as never, security);
      configureHostEnrollmentRoutes(app as never, {
        pairing: security.devicePairing,
        listener: () => pinned,
        audit: (record) => audit.push(record),
        issued: (event) => issued.push(event),
      });
      (app as unknown as ProbeApp).get(PINNED_HOST_PROBE_PATH, async (c) => {
        await options.onProbe?.(c.req.raw);
        const principal = getRuntimeAuthenticatedRequestPrincipal(c.req.raw);
        return c.json({
          mintKind: principal?.mintKind ?? null,
          locality: principal?.locality ?? null,
          localOperator: isBoundRuntimeLocalOperator(c.req.raw),
          mayApprove: isBoundLocalGrantMintedOperator(c.req.raw),
        });
      });
      // The startup guard production runs: an unclassified route stops boot.
      assertRuntimeHttpRouteCoverage(
        (app as unknown as { routes: RuntimeHttpRouteRegistration[] }).routes,
      );
    },
  } as Parameters<typeof stationHonoServer>[0];
  const provider = stationHonoServer(
    config,
    () => DIRECT_LISTENER_LINK,
    undefined,
    undefined,
    pinned,
  )({} as ServerProviderDeps);
  const { port } = await provider.start();
  return {
    homeDir,
    security,
    pinned,
    audit,
    issued,
    plain: `http://127.0.0.1:${port}`,
    /** Whether a request's principal would still be admitted, checked now. */
    isCurrent: (request: Request) =>
      isRuntimeRequestPrincipalCurrent(request, security),
    setPreview: async (enabled: boolean) => {
      state.preview = enabled;
      await pinned.reconcile();
    },
    stop: () => provider.stop(),
  };
}

export type PinnedHostStation = Awaited<
  ReturnType<typeof startPinnedHostStation>
>;
