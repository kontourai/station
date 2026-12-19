/**
 * A Station with the pinned local listener (#6019), for tests on both sides
 * of it: the Vitest suite uses it in process, and the desktop app's Rust
 * tests start it through `pinned-host-station-cli.ts`.
 *
 * Nothing here is a stand-in: the real enrollment routes and authentication
 * middleware are served by the real API server provider, with the real
 * pinned listener beside the plain one.
 */
import { join } from 'node:path';
import { configureRuntimeHttp } from '../runtime/bootstrap/runtime-http.js';
import { stationHttpServer } from '../runtime/bootstrap/station-http-server.js';
import { DIRECT_LISTENER_LINK } from '../runtime/bootstrap/supervisor-link.js';
import {
  configureHostEnrollmentRoutes,
  type HostEnrollmentAuditRecord,
} from '../runtime/routes/host-enrollment-routes.js';
import {
  configureDevicePairingPublicRoutes,
  configureRuntimePublicRoutes,
} from '../runtime/routes/runtime-routes.js';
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
import { createStationOriginPolicy } from '../security/station-browser-origins.js';
import { UiBootstrapCapabilities } from '../security/ui-bootstrap-capabilities.js';
import { PinnedHostListener } from '../services/connections/pinned-host-listener.js';
import type { EventBus } from '../services/orchestration/event-bus.js';
import { EnvironmentSecurityService } from '../services/ssh/environment-security-service.js';
import type { Logger } from '../utils/logger.js';

/** An authenticated route that reports what the middleware decided. */
export const PINNED_HOST_PROBE_PATH = '/api/auth/status';
const RUNNING_TURNS_PATH = '/api/system/core-update/running-turns';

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
  /**
   * Serves the local-grant exchanges with a secret in the home, as every
   * production boot does. Off by default: without it they refuse.
   */
  localGrant?: boolean;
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
  // One set of browser sign-in links for both exchanges, as production has.
  const uiBootstrap = new UiBootstrapCapabilities();
  let plainOrigin: string | undefined;
  const ownOrigins: string[] = [];
  const config = {
    port: 0,
    hostname: '127.0.0.1',
    configure: (app) => {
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
          // The Station's own origin, known once the plain listener binds.
          originPolicy: createStationOriginPolicy({
            configured: [],
            isOwnedOrigin: async (origin) => ownOrigins.includes(origin),
          }),
        },
      });
      configureRuntimePublicRoutes(app as never, security);
      configureDevicePairingPublicRoutes(app as never, security.devicePairing, {
        ...(options.localGrant
          ? {
              localGrant: {
                secretPath: join(homeDir, 'runtime', 'local-grant.secret'),
              },
            }
          : {}),
        uiBootstrapCapabilities: uiBootstrap,
        // A browser redeems its link from the Station's own origin.
        originPolicy: { admits: async (origin) => origin === plainOrigin },
      });
      configureHostEnrollmentRoutes(app as never, {
        pairing: security.devicePairing,
        listener: () => pinned,
        uiBootstrap,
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
      // A stand-in for the running-turns read a restart makes, naming the
      // credential that reached it in place of a turn's title.
      (app as unknown as ProbeApp).get(RUNNING_TURNS_PATH, (c) => {
        const principal = getRuntimeAuthenticatedRequestPrincipal(c.req.raw);
        return c.json({
          turns: [{ title: principal?.mintKind ?? null, engine: 'probe' }],
          hiddenCount: 0,
        });
      });
      // The startup guard production runs: an unclassified route stops boot.
      assertRuntimeHttpRouteCoverage(
        (app as unknown as { routes: RuntimeHttpRouteRegistration[] }).routes,
      );
    },
  } satisfies Parameters<typeof stationHttpServer>[0];
  const provider = stationHttpServer(
    config,
    () => DIRECT_LISTENER_LINK,
    undefined,
    undefined,
    pinned,
  );
  const { port } = await provider.start();
  const plain = `http://127.0.0.1:${port}`;
  plainOrigin = plain;
  ownOrigins.push(plain);
  return {
    homeDir,
    security,
    pinned,
    audit,
    issued,
    uiBootstrap,
    plain,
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
