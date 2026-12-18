import {
  MEDIA_UPLOAD_POLICIES,
  mediaUploadPolicy,
} from '@kontourai/station-contracts/walkthrough';
import {
  configureHttpKeepAlive,
  configureHttpReceive,
} from '@kontourai/station-shared/http-upload';
/**
 * VoltAgent's Hono surface mutates Zod's object helpers while loading its
 * vendored OpenAPI adapter. MCP builds its auth schemas with those helpers, so
 * MCP must initialize first. Keep that compatibility ordering at this one
 * production seam; runtime callers only need VoltAgent's narrow Hono interface.
 */
import '@modelcontextprotocol/server';

import type { Server as HttpServer } from 'node:http';
import { createAdaptorServer } from '@hono/node-server';
import type { IServerProvider, ServerProviderFactory } from '@voltagent/core';
import {
  createVoltAgentApp,
  type HonoServerConfig,
} from '@voltagent/server-hono';
import { runOutsidePinnedHostScope } from '../../security/pinned-host-scope.js';
import type { LanDiscovery } from '../../services/connections/lan-discovery.js';
import type { LanListeners } from '../../services/connections/lan-listener.js';
import type { PinnedHostListener } from '../../services/connections/pinned-host-listener.js';
import {
  type TerminalGateway,
  terminalGatewayFor,
} from '../../services/terminal/terminal-gateway.js';
import {
  closeStableListener,
  type ListenerLink,
  listenDirect,
  listenerLink,
} from '../bootstrap/supervisor-link.js';

/**
 * Station's API server provider. It builds the same app VoltAgent's own Hono
 * provider builds (`createVoltAgentApp`) but binds through the listener link,
 * so a supervised generation can listen on the API socket its supervisor
 * holds. VoltAgent's provider cannot: it probe-binds the port first and
 * refuses one that is in use. Station disables the framework WebSocket, and
 * the provider's startup banner and announcements are console output only.
 *
 * `lanListeners`, when given, may add Wi-Fi listeners beside a loopback-only
 * API listener (the `lan-listener` Feature Preview): each serves this same
 * app, so the same authorization middleware and terminal capacity, and is
 * tracked for a supervisor drain but not held across generations.
 *
 * `pinnedHost`, when given, may add the pinned TLS listener for the Station
 * app and CLI on this computer (the `pinned-local-host` Feature Preview,
 * #6019). It serves this same app too and is held the same way.
 */
export function stationHonoServer(
  config: HonoServerConfig & { port: number },
  link: () => ListenerLink = listenerLink,
  discovery?: LanDiscovery,
  lanListeners?: LanListeners,
  pinnedHost?: PinnedHostListener,
): ServerProviderFactory {
  return (deps): IServerProvider => {
    let servers: HttpServer[] = [];
    let running = false;
    let terminalGateway: TerminalGateway<Request> | undefined;
    return {
      isRunning: () => running,
      async start() {
        if (running) throw new Error('Server is already running');
        const { app } = await createVoltAgentApp(deps, config, config.port);
        const hostname = config.hostname || '0.0.0.0';
        const configureServer = (server: HttpServer) => {
          configureHttpReceive(
            server,
            (method, path) =>
              mediaUploadPolicy(method, path, MEDIA_UPLOAD_POLICIES),
            MEDIA_UPLOAD_POLICIES.walkthrough.totalMs,
          );
          configureHttpKeepAlive(server);
        };
        const createServer = () => {
          const next = createAdaptorServer({
            // #6019: a plain listener is never the pinned one, even when it
            // was opened while a pinned request was being handled.
            fetch: (request, env) =>
              runOutsidePinnedHostScope(() => app.fetch(request, env)),
            // The request URL's host when a request names none (HTTP/1.0
            // without Host), as VoltAgent's own provider passes it.
            hostname,
          }) as HttpServer;
          configureServer(next);
          return next;
        };
        const next = createServer();
        const starting = [next];
        terminalGateway = terminalGatewayFor(app);
        let port: number;
        try {
          ({ port } = await link().listen('api', next, {
            port: config.port,
            host: hostname,
          }));
          const address = next.address();
          if (
            address &&
            typeof address === 'object' &&
            !['0.0.0.0', '::', '127.0.0.1'].includes(
              address.address.replace(/^::ffff:/, ''),
            )
          ) {
            const local = createServer();
            starting.push(local);
            await link().listen('api-local', local, {
              port,
              host: '127.0.0.1',
            });
          }
          for (const listening of starting) {
            terminalGateway?.mount(listening, link());
          }
        } catch (error) {
          terminalGateway?.stop();
          terminalGateway = undefined;
          await Promise.all(starting.map(closeStableListener));
          throw error;
        }
        servers = starting;
        running = true;
        if (lanListeners) {
          const gateway = terminalGateway;
          await lanListeners.attach({
            primary: next,
            createServer,
            listen: (server, address) =>
              link().listenUnheld?.(server, address) ??
              listenDirect(server, address),
            // Mounted once it listens; a bind that fails mounts nothing.
            mount: gateway
              ? (server) => gateway.mount(server, link())
              : undefined,
          });
        }
        if (pinnedHost) {
          const gateway = terminalGateway;
          await pinnedHost.attach({
            fetch: (request, env) => app.fetch(request, env as never),
            configure: configureServer,
            listen: (server, address) =>
              link().listenUnheld?.(server, address) ??
              listenDirect(server, address),
            mount: gateway
              ? (source) => gateway.mount(source, link())
              : undefined,
          });
        }
        await discovery?.bound(next, lanListeners);
        return { port };
      },
      async stop() {
        if (!running) return;
        running = false;
        terminalGateway?.stop();
        terminalGateway = undefined;
        await lanListeners?.detach();
        await pinnedHost?.detach();
        await discovery?.stop();
        const stopping = servers;
        servers = [];
        // Not awaited, as with VoltAgent's provider: open streams must not
        // hold shutdown until their clients leave.
        for (const server of stopping) void closeStableListener(server);
      },
    };
  };
}
