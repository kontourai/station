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
import { TERMINAL_TICKET_PATH } from '@kontourai/station-contracts/terminal-transport';
import type { WebSocket } from 'ws';
import { pinnedVoiceUpgrade } from '../routes/operations/voice.js';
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
import {
  registerTerminalGateway,
  TerminalGateway,
} from '../services/terminal/terminal-gateway.js';
import type { TerminalSessions } from '../services/terminal/terminal-sessions.js';
import { TerminalTickets } from '../services/terminal/terminal-tickets.js';
import type { Logger } from '../utils/logger.js';
import type { VoiceSessionService } from '../voice/voice-session.js';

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

interface UploadApp {
  put(
    path: string,
    handler: (c: {
      req: { raw: Request; param(name: string): string };
      json: (body: unknown) => Response;
    }) => Promise<Response>,
  ): void;
}

interface TicketApp {
  post(
    path: string,
    handler: (c: {
      req: { raw: Request };
      json: (body: unknown, status?: number) => Response;
    }) => Response,
  ): void;
}

export async function startPinnedHostStation(options: {
  homeDir: string;
  /** The `pinnedLocalHost` setting; on by default here. */
  privateConnection?: boolean;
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
  const state = { privateConnection: options.privateConnection ?? true };
  const audit: HostEnrollmentAuditRecord[] = [];
  const issued: Array<{
    purpose: string;
    deviceId: string;
    deviceName: string;
  }> = [];
  const pinned = new PinnedHostListener({ homeDir, intervalMs: 20 });
  pinned.setSwitch(() => state.privateConnection);
  // One set of browser sign-in links for both exchanges, as production has.
  const uiBootstrap = new UiBootstrapCapabilities();
  let plainOrigin: string | undefined;
  const ownOrigins: string[] = [];
  // The production voice upgrade, over a voice service that reports the
  // session it was asked for and echoes what it receives.
  pinned.setVoiceUpgrade(
    pinnedVoiceUpgrade({
      createSession: (
        ws: WebSocket,
        session: { agentSlug?: string; principalId?: string },
      ) => {
        ws.send(
          JSON.stringify({
            type: 'voice-session',
            agentSlug: session.agentSlug ?? null,
            principalId: session.principalId ?? null,
          }),
        );
        ws.on('message', (data, binary) => ws.send(data, { binary }));
      },
    } as unknown as VoiceSessionService),
  );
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
      // The production ticket route and gateway, over terminal sessions that
      // hold no shell: a socket is admitted by a ticket, and an unknown
      // command gets the host's own error frame back.
      const tickets = new TerminalTickets<Request>();
      (app as unknown as TicketApp).post(TERMINAL_TICKET_PATH, (c) => {
        const request = c.req.raw;
        const principal = getRuntimeAuthenticatedRequestPrincipal(request);
        if (!principal) return c.json({ success: false }, 403);
        const ticket = tickets.mint(request, `device:${principal.deviceId}`);
        return ticket
          ? c.json({ success: true, data: ticket })
          : c.json({ success: false }, 429);
      });
      // The upload leaf the middleware admits by its stage grant alone,
      // answering what it received so a test sees exactly what arrived.
      (app as unknown as UploadApp).put(
        '/api/orchestration/attachment-staging/:stageId',
        async (c) =>
          c.json({
            stageId: c.req.param('stageId'),
            authorization: c.req.raw.headers.get('authorization'),
            body: await c.req.raw.text(),
          }),
      );
      registerTerminalGateway(
        app,
        new TerminalGateway<Request>({
          sessions: {
            onChange: () => () => undefined,
          } as unknown as TerminalSessions<Request>,
          tickets,
          reserved: () => false,
        }),
      );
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
      // Stand-ins for the reads the desktop app makes on its own (the
      // tray's client count, the notification feed, the nearby admission
      // check and a plugin bundle), in the shapes their readers parse. The
      // real authentication middleware admits each, so a reader that reaches
      // one with a 200 was admitted with its credential; each names the
      // credential's mint kind where the shape has room.
      (app as unknown as ProbeApp).get('/api/client-presence/summary', (c) =>
        c.json({
          connectedClients: 1,
          connectedDevices: 1,
          observedAt: Date.now(),
        }),
      );
      (app as unknown as ProbeApp).get('/api/notifications/deliveries', (c) => {
        const principal = getRuntimeAuthenticatedRequestPrincipal(c.req.raw);
        return c.json({
          success: true,
          data: {
            surface: 'desktop',
            entries: [],
            cursor: 0,
            epoch: principal?.mintKind ?? 'none',
            now: new Date().toISOString(),
          },
        });
      });
      (app as unknown as ProbeApp).get(
        '/api/feature-previews/desktop-nearby/admission',
        (c) => {
          const principal = getRuntimeAuthenticatedRequestPrincipal(c.req.raw);
          return c.json({
            success: true,
            data: { enabled: principal?.mintKind === 'desktop-host' },
          });
        },
      );
      (app as unknown as ProbeApp).get(
        '/api/plugins/probe/bundle.js',
        (c) =>
          new Response(
            `/* ${getRuntimeAuthenticatedRequestPrincipal(c.req.raw)?.mintKind ?? 'none'} */`,
            { headers: { 'content-type': 'application/javascript' } },
          ),
      );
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
    setPrivateConnection: async (enabled: boolean) => {
      state.privateConnection = enabled;
      await pinned.reconcile();
    },
    stop: () => provider.stop(),
  };
}

export type PinnedHostStation = Awaited<
  ReturnType<typeof startPinnedHostStation>
>;
