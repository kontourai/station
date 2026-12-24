/**
 * A dedicated WebSocket listener bound through the listener link.
 *
 * `new WebSocketServer({ port })` creates and binds its own HTTP server, which
 * cannot listen on a handle the supervisor holds. This creates that server
 * here instead, answering non-upgrade requests exactly as `ws` does for a
 * port it owns, so clients see no difference.
 */
import { createServer, type Server, STATUS_CODES } from 'node:http';
import type { Socket } from 'node:net';
import { type ServerOptions, WebSocketServer } from 'ws';
import { errorMessage } from '../../utils/error-message.js';
import { createLogger } from '../../utils/logger.js';
import {
  closeStableListener,
  type ListenAddress,
  listenerLink,
  type SupervisorListenerName,
} from './supervisor-link.js';

const logger = createLogger({ name: 'websocket-listener' });

/**
 * Closing it stops the listener at once, as `ws` does for a port it owns.
 * With an external server `ws` would leave the port bound until every client
 * had gone, since it emits 'close' only then.
 */
class StableWebSocketServer extends WebSocketServer {
  private readonly listener: Server;

  constructor(options: ServerOptions & { server: Server }) {
    super(options);
    this.listener = options.server;
  }

  override close(callback?: (error?: Error) => void): void {
    void closeStableListener(this.listener);
    super.close(callback);
  }
}

/** Whether a listener has its port, and if not, why. */
export type WebSocketListenerState =
  | { status: 'starting' | 'listening'; port: number }
  | { status: 'unavailable'; port: number; portInUse: boolean };

const states = new Map<SupervisorListenerName, WebSocketListenerState>();

/** Undefined when this process never started it, or closed it. */
export function webSocketListenerState(
  name: SupervisorListenerName,
): WebSocketListenerState | undefined {
  return states.get(name);
}

/** How long a refused port is left alone before it is asked for again. */
const RETRY_MS = 10_000;

/**
 * Another program can hold the port. That costs this one listener, never the
 * server: it is asked for again until it is free, and `webSocketListenerState`
 * says meanwhile that it is not there.
 */
export function startWebSocketListener(
  name: SupervisorListenerName,
  address: ListenAddress,
  options: Omit<ServerOptions, 'port' | 'host' | 'server' | 'noServer'>,
  { retryMs = RETRY_MS }: { retryMs?: number } = {},
): WebSocketServer {
  // The same response `ws` sends from the HTTP server it creates for `port`.
  const server = createServer((_req, res) => {
    const body = STATUS_CODES[426] as string;
    res.writeHead(426, {
      'Content-Length': body.length,
      'Content-Type': 'text/plain',
    });
    res.end(body);
  });
  const wss = new StableWebSocketServer({ ...options, server });
  const link = listenerLink();
  // A socket ws upgraded is this WebSocket server's to end, so a drain stops
  // waiting for it. Reported from ws's own 'connection' event, not a second
  // 'upgrade' listener on the server: one that outlived ws's (removed on
  // close) would leave later Upgrade requests unanswered.
  wss.on('connection', (_ws, req) => link.upgraded(req.socket as Socket));
  let retry: NodeJS.Timeout | undefined;
  let closed = false;
  const report = (state: WebSocketListenerState) => {
    if (!closed) states.set(name, state);
  };
  // `ws` forwards the HTTP server's errors here, a refused port among them,
  // and one that nobody listens to would end the process.
  wss.on('error', (error) => {
    if (states.get(name)?.status === 'listening')
      logger.error('WebSocket listener failed', {
        listener: name,
        error: errorMessage(error),
      });
  });
  // Not its 'close' event, which waits for the last client.
  const close = wss.close.bind(wss);
  wss.close = (callback) => {
    if (!closed) states.delete(name);
    closed = true;
    clearTimeout(retry);
    close(callback);
  };
  const bind = (refusedBefore: boolean) => {
    link.listen(name, server, address).then(
      ({ port }) => {
        report({ status: 'listening', port });
        logger.info(
          refusedBefore
            ? 'WebSocket listener has its port now'
            : 'WebSocket listener listening',
          { listener: name, port },
        );
      },
      (error: unknown) => {
        const code = (error as NodeJS.ErrnoException | null)?.code;
        report({
          status: 'unavailable',
          port: address.port,
          portInUse: code === 'EADDRINUSE',
        });
        if (!refusedBefore)
          logger.error('WebSocket listener failed to bind', {
            listener: name,
            port: address.port,
            error: errorMessage(error),
          });
        // A refusal without a code is not the system's: this generation is
        // draining, and the next one opens its own listeners.
        if (closed || code === undefined) return;
        retry = setTimeout(() => bind(true), retryMs);
        retry.unref();
      },
    );
  };
  report({ status: 'starting', port: address.port });
  bind(false);
  return wss;
}
