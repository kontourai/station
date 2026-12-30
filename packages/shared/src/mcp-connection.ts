/**
 * MCP Client Factory — creates MCP clients from tool definitions.
 *
 * Supports stdio, SSE, and Streamable HTTP transports.
 * Used by both the core server and CLI dev server.
 */

import { AsyncLocalStorage } from 'node:async_hooks';
import {
  type ToolServerEventStreamFrame,
  type ToolServerEventStreamInput,
} from '@kontourai/station-contracts/tool';
import {
  expandSecureArgumentReferences,
  hideRefusedArguments,
  MISSING_TOOL_SERVER_ARGUMENT_VALUE,
  secureReferenceNames,
  TOOL_SERVER_ARGUMENTS_UNVERIFIED,
  toolServerSecureEnvironmentNames,
  UNSAVED_TOOL_SERVER_SECURE_FIELD,
} from '@kontourai/station-contracts/tool-server-arguments';
import {
  type AuthProvider,
  Client,
  type ElicitResult,
  type FetchLike,
  type OAuthClientProvider,
  ProtocolError,
  ProtocolErrorCode,
  SSEClientTransport,
  StreamableHTTPClientTransport,
  type Transport,
} from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { z } from 'zod';
import {
  type ChildWorkloadLaunch,
  prepareChildWorkload,
  spawnChildWorkload,
  withoutStationCredentials,
} from './child-workload.js';
import { encodeMcpEventHeader } from './mcp-event-headers.js';
import { observeMcpEventStream } from './mcp-event-stream.js';
import { isObjectRecord } from './object-record.js';
import {
  type ClaudeDesktopConfig,
  normalizeMcpToolDef,
} from './portability.js';
import type { ToolDef } from './types.js';

export type { MCPToolUICsp } from './mcp-ui-csp.js';
// The CSP builder lives in a node-free module so the browser UI can import it as
// a value without dragging this file's MCP SDK transports into the web bundle.
export { buildMcpUiCsp, safeCspDomains } from './mcp-ui-csp.js';

export interface MCPToolInfo {
  name: string; // prefixed: "{serverId}_{toolName}"
  originalName: string; // raw name from MCP server
  serverId: string;
  description?: string;
  readOnly?: boolean;
  inputSchema?: any;
  _meta?: Record<string, unknown>;
  ui?: MCPToolUIMetadata;
}

/** Declared permission-policy requests from resource-content metadata. */
export interface MCPToolUIPermissions {
  camera?: unknown;
  microphone?: unknown;
  geolocation?: unknown;
  clipboardWrite?: unknown;
}

export interface MCPToolUIMetadata {
  resourceUri: string;
}

export type MCPToolUIResolutionStatus =
  | 'invalid_ref'
  | 'missing_server'
  | 'missing_tool'
  | 'missing_resource'
  | 'render_revoked'
  | 'unsupported'
  | 'success';

export interface MCPToolUIResolution {
  status: MCPToolUIResolutionStatus;
  ref: string;
  serverId?: string;
  toolName?: string;
  resourceUri?: string;
  reason?: string;
}

/**
 * Who answers a server's form elicitation: the one Station turn whose tool
 * call is in flight on this connection. `params` is the SDK-validated
 * `elicitation/create` params; `signal` aborts when the server cancels.
 */
export type MCPElicitationRoute = (request: {
  serverId: string;
  params: unknown;
  signal: AbortSignal;
}) => Promise<ElicitResult>;

type EventStreamReceiver = (frame: ToolServerEventStreamFrame) => Promise<void>;
type EventStreamScope = {
  receive: EventStreamReceiver;
  signal: AbortSignal;
  send?: Promise<void>;
};

export interface MCPConnection {
  client: Client;
  serverId: string;
  tools: MCPToolInfo[];
  negotiation: MCPNegotiation;
  close: () => Promise<void>;
  disconnect: () => Promise<void>;
  readEventStream?: (
    input: ToolServerEventStreamInput,
    receive: EventStreamReceiver,
    signal: AbortSignal,
    headers?: Record<string, string>,
  ) => Promise<void>;
  /**
   * Run `operation` with `route` answering an elicitation the server sends
   * while one of its requests is in flight. Present on owned connections.
   * A connection is shared across turns and callers, and the client cannot
   * tell which in-flight request an elicitation belongs to, so the connection
   * counts every request in flight on it that could elicit, bridged or not
   * (see `NON_ELICITING_METHODS_2026` for the ones that cannot): an elicitation is
   * routed only when exactly one request is in flight and that request has a
   * route, and is refused otherwise rather than shown to a person who may not
   * own it.
   */
  withElicitationRoute?: <T>(
    route: MCPElicitationRoute,
    operation: () => Promise<T>,
  ) => Promise<T>;
  /** Present on owned connections; false after a local retirement fence. */
  isUsable?: () => boolean;
  /**
   * The server's current catalog, which also shows that it still answers.
   * `undefined` when it offers none, or while other work is under way on the
   * connection, which must not be judged by how soon it answers this. With
   * `whileBusy` it is asked all the same.
   */
  readTools?: (
    timeoutMs: number,
    options?: { whileBusy?: boolean },
  ) => Promise<MCPToolInfo[] | undefined>;
  localState?: () => ReturnType<MCPPreparedConnection['inspect']>;
}

/** Local SDK resources only. Never a child-process or remote-effect drain receipt. */
export interface MCPPreparedConnection {
  connect(): Promise<MCPConnection>;
  retainForOAuth(): void;
  finishAuth(params: URLSearchParams): Promise<void>;
  close(): Promise<void>;
  inspect(): {
    phase:
      | 'prepared'
      | 'connecting'
      | 'connected'
      | 'failed'
      | 'oauth'
      | 'closing'
      | 'close-failed'
      | 'closed';
    pendingOperations: number;
  };
}

export interface MCPNegotiation {
  era: 'modern' | 'legacy';
  protocolVersion?: string;
  serverInfo?: { name: string; version: string };
  serverCapabilities?: Record<string, unknown>;
  extensionIds: string[];
  fellBackToLegacy: boolean;
  discoverResult?: Record<string, unknown>;
}

export interface MCPManagerOptions {
  /** Negotiate on the process explicitly authorized for this check. */
  singleStdioProcess?: boolean;
  /** OAuth provider for remote HTTP transports. */
  authProvider?: OAuthClientProvider | AuthProvider;
  /** Internal OAuth seam used to complete a browser redirect round trip. */
  onTransport?: (transport: Transport) => void;
  /**
   * Wraps the fetch a remote transport uses, including the SDK's OAuth
   * requests (registration, code exchange), so the OAuth provider can check
   * each authorization-server request immediately before it is sent.
   */
  authorizationFetch?: (fetch: FetchLike) => FetchLike;
  /** Called when a server connects or fails */
  onStatus?: (
    serverId: string,
    status: 'connected' | 'failed',
    error?: string,
  ) => void;
  /** Called after version negotiation and before tool discovery. */
  onNegotiated?: (serverId: string, negotiation: MCPNegotiation) => void;
}

/**
 * Requests that cannot lead to an elicitation on the 2026-07-28 revision,
 * where only `tools/call`, `prompts/get` and `resources/read` may answer
 * `input_required` and a server can no longer send `elicitation/create` as
 * a request of its own. They are not counted as in flight, so a catalog
 * read does not make a turn's form ambiguous. The 2025 era sets no such
 * limit (a server may send a request during any client request, and stdio
 * does not say which), so there every request counts.
 */
const NON_ELICITING_METHODS_2026: ReadonlySet<string> = new Set([
  'tools/list',
  'prompts/list',
  'resources/list',
  'resources/templates/list',
  'ping',
  'completion/complete',
  'events/list',
  'events/poll',
  'events/stream',
]);

/** The JSON-RPC method each client helper sends. */
const CLIENT_HELPER_METHODS: Readonly<Record<string, string>> = {
  callTool: 'tools/call',
  getPrompt: 'prompts/get',
  readResource: 'resources/read',
  listTools: 'tools/list',
  listPrompts: 'prompts/list',
  listResources: 'resources/list',
  listResourceTemplates: 'resources/templates/list',
  ping: 'ping',
  complete: 'completion/complete',
};

/** The JSON-RPC method a guarded client call sends, when it can be read. */
function clientRequestMethod(
  property: string | symbol,
  args: readonly unknown[],
): string | undefined {
  if (typeof property !== 'string') return undefined;
  if (Object.hasOwn(CLIENT_HELPER_METHODS, property))
    return CLIENT_HELPER_METHODS[property];
  if (property === 'request' && isObjectRecord(args[0]))
    return typeof args[0].method === 'string' ? args[0].method : undefined;
  return undefined;
}

function hasForbiddenElicitationField(request: unknown): boolean {
  if (
    !isObjectRecord(request) ||
    request.method !== 'elicitation/create' ||
    !isObjectRecord(request.params)
  )
    return false;
  const schema = request.params.requestedSchema;
  return (
    isObjectRecord(schema) &&
    isObjectRecord(schema.properties) &&
    Object.hasOwn(schema.properties, '__proto__')
  );
}

function hasForbiddenInputRequiredField(message: unknown): boolean {
  if (
    !isObjectRecord(message) ||
    !isObjectRecord(message.result) ||
    message.result.resultType !== 'input_required' ||
    !isObjectRecord(message.result.inputRequests)
  )
    return false;
  return Object.values(message.result.inputRequests).some(
    hasForbiddenElicitationField,
  );
}

const MCP_APPS_EXTENSION_ID = 'io.modelcontextprotocol/ui';
const MCP_APPS_MIME_TYPE = 'text/html;profile=mcp-app';

/**
 * Client capabilities Station declares. Form-mode elicitation only: URL mode
 * sends the person to a third-party page Station cannot vouch for, so it is
 * not declared and the SDK refuses it. Sampling is not declared.
 */
export const STATION_MCP_CLIENT_CAPABILITIES = {
  elicitation: { form: {} },
  extensions: {
    'io.modelcontextprotocol/events': {},
    [MCP_APPS_EXTENSION_ID]: {
      mimeTypes: [MCP_APPS_MIME_TYPE],
    },
  },
};

/**
 * Create an MCP client from a tool definition.
 * Returns the connected client with its tool catalog.
 */
export function prepareMCPConnection(
  def: ToolDef,
  opts?: MCPManagerOptions,
  isCurrent: () => boolean = () => true,
): MCPPreparedConnection {
  const normalized = normalizeTransportConfig(def);
  // Normalization is effect-free. The caller owns this handle before either
  // constructor runs, including a partial constructor/observer failure.
  let transport: Transport | undefined;
  let client: Client | undefined;
  let phase: ReturnType<MCPPreparedConnection['inspect']>['phase'] = 'prepared';
  let retired = false;
  let activity = 0;
  const pending = new Set<Promise<void>>();
  let connecting: Promise<MCPConnection> | undefined;
  let closing: Promise<void> | undefined;
  // Every client request in flight on this connection, with the route of
  // the `withElicitationRoute` operation that issued it, if any. A request is
  // registered by the guarded client itself, so no caller can leave one out.
  type ElicitationScope = { route: MCPElicitationRoute; open: boolean };
  const inFlight = new Set<{ scope: ElicitationScope | undefined }>();
  const elicitationScope = new AsyncLocalStorage<ElicitationScope>();
  const eventScope = new AsyncLocalStorage<EventStreamScope>();
  function inFlightRequest<T>(operation: () => T): T {
    const scope = elicitationScope.getStore();
    const entry = { scope: scope?.open ? scope : undefined };
    inFlight.add(entry);
    try {
      const value = operation();
      if (value && typeof (value as { then?: unknown }).then === 'function')
        return Promise.resolve(value).finally(() =>
          inFlight.delete(entry),
        ) as T;
      inFlight.delete(entry);
      return value;
    } catch (error) {
      inFlight.delete(entry);
      throw error;
    }
  }
  const current = () => !retired && isCurrent() === true;
  const assertCurrent = () => {
    if (!current())
      throw new Error('MCP local connection is no longer current');
  };
  function track<T>(operation: () => T): T {
    let settle!: () => void;
    const settled = new Promise<void>((resolve) => {
      settle = resolve;
    });
    pending.add(settled);
    activity++;
    const finish = () => {
      activity++;
      pending.delete(settled);
      settle();
    };
    try {
      const value = operation();
      if (value && typeof (value as { then?: unknown }).then === 'function')
        return Promise.resolve(value).finally(finish) as T;
      finish();
      return value;
    } catch (error) {
      finish();
      throw error;
    }
  }
  // SDK-internal close calls and our close use the same exact in-flight
  // promise. Later activity requires another close; rejection is retryable
  // only after that close actually settled, never by overlapping it.
  function closeOnce(operation: () => Promise<void>) {
    let flight: Promise<void> | undefined;
    let unsettled = false;
    let successful = false;
    let closedActivity = -1;
    return () => {
      if (flight && (unsettled || (successful && closedActivity === activity)))
        return flight;
      unsettled = true;
      successful = false;
      closedActivity = activity;
      flight = Promise.resolve()
        .then(operation)
        .then(
          () => {
            successful = true;
          },
          (error) => {
            throw error;
          },
        )
        .finally(() => {
          unsettled = false;
        });
      return flight;
    };
  }
  let closeTransport = async () => {};
  let closeClient = async () => {};
  async function closePair() {
    const results = await Promise.allSettled([closeClient(), closeTransport()]);
    if (results.some((result) => result.status === 'rejected'))
      throw new Error('MCP local SDK cleanup did not settle successfully');
  }
  const handle: MCPPreparedConnection = {
    inspect: () => ({ phase, pendingOperations: pending.size }),
    connect() {
      assertCurrent();
      if (connecting) return connecting;
      phase = 'connecting';
      connecting = track(() =>
        Promise.resolve().then(async () => {
          try {
            assertCurrent();
            transport = createMCPTransport(
              normalized,
              opts?.authProvider,
              opts?.authorizationFetch,
              () => eventScope.getStore(),
              opts?.singleStdioProcess,
            );
            const rawTransport = transport;
            const originalTransportClose =
              rawTransport.close.bind(rawTransport);
            const physicalClose = closeOnce(originalTransportClose);
            rawTransport.close = physicalClose;
            // SDK stdio negotiation temporarily wraps close to cancel its probe.
            // Preserve that hook without making the wrapper recurse into itself.
            let currentTransportClose = physicalClose;
            closeTransport = () => currentTransportClose();
            const guardedTransport = new Proxy(rawTransport, {
              get(target, property) {
                if (property === 'close') return currentTransportClose;
                if (property === 'constructor') return target.constructor;
                const value = Reflect.get(target, property, target);
                if (typeof value !== 'function') return value;
                return (...args: unknown[]) => {
                  // SDK negotiation may close/restart a transport. Once retired,
                  // no later start/send may resurrect that local handle.
                  assertCurrent();
                  return track(() => {
                    const stream =
                      property === 'send' &&
                      isObjectRecord(args[0]) &&
                      args[0].method === 'events/stream'
                        ? eventScope.getStore()
                        : undefined;
                    stream?.signal.throwIfAborted();
                    const result = Reflect.apply(value, target, args);
                    if (stream)
                      stream.send = Promise.resolve(result).then(
                        () => {},
                        () => {},
                      );
                    if (
                      result &&
                      typeof (result as { then?: unknown }).then === 'function'
                    )
                      return Promise.resolve(result).then((settled) => {
                        assertCurrent();
                        return settled;
                      });
                    assertCurrent();
                    return result;
                  });
                };
              },
              set(target, property, value) {
                if (property === 'onmessage' && typeof value === 'function') {
                  const onmessage: NonNullable<Transport['onmessage']> = (
                    ...args
                  ) => {
                    const message = args[0];
                    if (
                      'id' in message &&
                      (hasForbiddenElicitationField(message) ||
                        hasForbiddenInputRequiredField(message))
                    ) {
                      const refusal = {
                        jsonrpc: '2.0' as const,
                        id: message.id,
                        error: {
                          code: ProtocolErrorCode.InvalidParams,
                          message:
                            'Station refuses MCP elicitation fields named __proto__.',
                        },
                      };
                      // Legacy asks need a wire reply; a modern input-required
                      // result must fail the owning client call before decoding.
                      if ('method' in message) {
                        if (!current()) return;
                        void track(() => target.send(refusal)).catch((error) =>
                          target.onerror?.(
                            error instanceof Error
                              ? error
                              : new Error('MCP refusal could not be sent'),
                          ),
                        );
                      } else value(refusal, args[1]);
                      return;
                    }
                    value(...args);
                  };
                  return Reflect.set(target, property, onmessage, target);
                }
                if (property === 'close') {
                  currentTransportClose = value;
                  return true;
                }
                return Reflect.set(target, property, value, target);
              },
            });
            client = new Client(
              { name: 'station', version: '0.1.0' },
              {
                capabilities: STATION_MCP_CLIENT_CAPABILITIES,
                versionNegotiation: {
                  mode: 'auto',
                  ...(def.timeouts?.startupMs
                    ? { probe: { timeoutMs: def.timeouts.startupMs } }
                    : {}),
                },
              },
            );
            const rawClient = client;
            // Legacy servers send this as a request; on the 2026-07-28 era the
            // SDK fulfils an embedded `input_required` through this same
            // handler. Neither tells the handler which request it belongs to
            // (the context carries no originating request id), so it is
            // answered only when one request is in flight and it has a route.
            rawClient.setRequestHandler(
              'elicitation/create',
              async (request, ctx) => {
                const requests = [...inFlight];
                const route =
                  requests.length === 1 && requests[0].scope?.open
                    ? requests[0].scope.route
                    : undefined;
                if (!route)
                  throw new ProtocolError(
                    ProtocolErrorCode.InvalidRequest,
                    requests.length > 1
                      ? 'Station cannot tell which of several concurrent requests on this server this elicitation belongs to.'
                      : 'No Station turn is waiting on this server, so nobody can answer this elicitation.',
                  );
                return route({
                  serverId: def.id,
                  params: request.params,
                  signal: ctx.mcpReq.signal,
                });
              },
            );
            const originalClose = rawClient.close.bind(rawClient);
            closeClient = closeOnce(originalClose);
            rawClient.close = closeClient;
            opts?.onTransport?.(guardedTransport);
            assertCurrent();
            await rawClient.connect(guardedTransport);
            assertCurrent();
            opts?.onStatus?.(def.id, 'connected');
            const negotiation = describeNegotiation(rawClient);
            opts?.onNegotiated?.(def.id, negotiation);

            // Discover tools
            assertCurrent();
            const describeTools = (
              catalog: Awaited<ReturnType<Client['listTools']>>['tools'],
            ): MCPToolInfo[] =>
              catalog.map((t) => ({
                name: `${def.id}_${t.name}`,
                originalName: t.name,
                serverId: def.id,
                description: t.description,
                readOnly: t.annotations?.readOnlyHint,
                inputSchema: t.inputSchema,
                _meta: isObjectRecord((t as { _meta?: unknown })._meta)
                  ? (t as { _meta: Record<string, unknown> })._meta
                  : undefined,
                ui: extractMCPToolUIMetadata(t),
              }));
            const tools = negotiation.serverCapabilities?.tools
              ? describeTools((await rawClient.listTools()).tools)
              : [];
            assertCurrent();

            const guardedClient = new Proxy(rawClient, {
              get(target, property) {
                if (property === 'close') return handle.close;
                if (property === 'constructor') return target.constructor;
                const value = Reflect.get(target, property, target);
                if (typeof value !== 'function') return value;
                return (...args: unknown[]) => {
                  assertCurrent();
                  if (phase !== 'connected')
                    throw new Error('MCP local connection is unavailable');
                  const run = () => Reflect.apply(value, target, args);
                  return track(() =>
                    negotiation.era === 'modern' &&
                    NON_ELICITING_METHODS_2026.has(
                      clientRequestMethod(property, args) ?? '',
                    )
                      ? run()
                      : inFlightRequest(run),
                  );
                };
              },
              set: (target, property, value) =>
                Reflect.set(target, property, value, target),
            });
            phase = 'connected';
            return {
              client: guardedClient,
              serverId: def.id,
              tools,
              negotiation,
              close: handle.close,
              disconnect: handle.close,
              isUsable: () => current() && phase === 'connected',
              localState: handle.inspect,
              readTools: async (timeoutMs, options) => {
                assertCurrent();
                if (
                  !negotiation.serverCapabilities?.tools ||
                  (pending.size && !options?.whileBusy)
                )
                  return undefined;
                const { tools: catalog } = await guardedClient.listTools(
                  undefined,
                  { timeout: timeoutMs, cacheMode: 'refresh' },
                );
                return describeTools(catalog);
              },
              readEventStream: async (input, receive, signal, headers) => {
                const controller = new AbortController();
                const scope: EventStreamScope = {
                  receive,
                  signal: AbortSignal.any([signal, controller.signal]),
                };
                try {
                  await eventScope.run(scope, () =>
                    guardedClient.request(
                      { method: 'events/stream', params: { ...input } },
                      z.object({}),
                      { signal: scope.signal, timeout: 65_000, headers },
                    ),
                  );
                } finally {
                  controller.abort();
                  await scope.send;
                }
              },
              withElicitationRoute: async (route, operation) => {
                const scope: ElicitationScope = { route, open: true };
                try {
                  return await elicitationScope.run(scope, operation);
                } finally {
                  // Work this operation started but did not await, or that
                  // inherits its async context later, no longer has a route.
                  scope.open = false;
                }
              },
            };
          } catch (error) {
            if (!retired) phase = 'failed';
            opts?.onStatus?.(def.id, 'failed', 'Tool server connection failed');
            throw error;
          }
        }),
      );
      return connecting;
    },
    retainForOAuth() {
      assertCurrent();
      if (phase !== 'failed' || !transport || !('finishAuth' in transport))
        throw new Error('MCP OAuth continuation is unavailable');
      phase = 'oauth';
    },
    async finishAuth(params) {
      assertCurrent();
      if (phase !== 'oauth' || !transport || !('finishAuth' in transport))
        throw new Error('MCP OAuth continuation is unavailable');
      await track(() =>
        (
          transport as Transport & {
            finishAuth(value: URLSearchParams): Promise<void>;
          }
        ).finishAuth(params),
      );
      assertCurrent();
    },
    close() {
      retired = true;
      if (phase === 'closed') return Promise.resolve();
      if (closing) return closing;
      phase = 'closing';
      closing = (async () => {
        const before = activity;
        await closePair();
        // A timeout outside this promise does not release custody. In
        // particular late connect/discovery must finish before the final close.
        while (pending.size) await Promise.all([...pending]);
        if (activity !== before) await closePair();
        phase = 'closed';
      })().catch((error) => {
        phase = 'close-failed';
        closing = undefined;
        throw error;
      });
      return closing;
    },
  };
  return handle;
}

/** Compatibility helper; supported owners use prepareMCPConnection before awaiting. */
export async function connectMCP(
  def: ToolDef,
  opts?: MCPManagerOptions,
): Promise<MCPConnection> {
  const prepared = prepareMCPConnection(def, opts);
  try {
    return await prepared.connect();
  } catch (error) {
    // Keep the failed call pending while cleanup is pending. A rejected cleanup
    // carries the prepared handle non-enumerably for explicit caller recovery.
    try {
      await prepared.close();
    } catch {
      const failure = new Error('MCP local SDK cleanup failed');
      Object.defineProperty(failure, 'localConnection', { value: prepared });
      throw failure;
    }
    throw error;
  }
}

function describeNegotiation(client: Client): MCPNegotiation {
  const era = client.getProtocolEra() ?? 'legacy';
  const serverInfo = client.getServerVersion();
  const capabilities = client.getServerCapabilities();
  const discover = client.getDiscoverResult();
  const extensions = isObjectRecord(capabilities?.extensions)
    ? capabilities.extensions
    : undefined;

  return {
    era,
    protocolVersion: client.getNegotiatedProtocolVersion(),
    serverInfo: serverInfo
      ? { name: serverInfo.name, version: serverInfo.version }
      : undefined,
    serverCapabilities: isObjectRecord(capabilities)
      ? (capabilities as Record<string, unknown>)
      : undefined,
    extensionIds: extensions ? Object.keys(extensions).sort() : [],
    fellBackToLegacy: era === 'legacy',
    discoverResult: isObjectRecord(discover)
      ? (discover as Record<string, unknown>)
      : undefined,
  };
}

function extractMCPToolUIMetadata(
  tool: unknown,
): MCPToolUIMetadata | undefined {
  if (!isObjectRecord(tool)) return undefined;

  const meta = isObjectRecord(tool._meta) ? tool._meta : undefined;
  const ui = isObjectRecord(meta?.ui) ? meta.ui : undefined;
  const resourceUri =
    typeof ui?.resourceUri === 'string'
      ? ui.resourceUri
      : typeof meta?.['ui/resourceUri'] === 'string'
        ? meta['ui/resourceUri']
        : undefined;
  return resourceUri ? { resourceUri } : undefined;
}

/**
 * Call a tool on an MCP connection.
 */
export async function callTool(
  conn: MCPConnection,
  toolName: string,
  args: Record<string, unknown> = {},
): Promise<any> {
  // Accept both prefixed ("server_tool") and raw ("tool") names
  const originalName = toolName.startsWith(`${conn.serverId}_`)
    ? toolName.slice(conn.serverId.length + 1)
    : toolName;

  const result = await conn.client.callTool({
    name: originalName,
    arguments: args,
  });
  return result;
}

function originBoundLiteralHeaderFetch(
  endpoint: string,
  literals: Record<string, string>,
  fetchImpl: typeof globalThis.fetch = globalThis.fetch.bind(globalThis),
): FetchLike {
  const endpointOrigin = new URL(endpoint).origin;
  return async (input, init) => {
    const requestUrl = typeof input === 'string' ? new URL(input) : input;
    if (requestUrl.origin !== endpointOrigin) {
      return fetchImpl(input, { ...init, redirect: 'error' });
    }
    const headers = new Headers(literals);
    new Headers(init?.headers).forEach((value, name) => {
      // The SDK/client is always the final writer. This automatically covers
      // future generated HTTP or MCP headers without a driftable denylist.
      headers.set(name, value);
    });
    return fetchImpl(input, { ...init, headers, redirect: 'error' });
  };
}

const CHILD_SECURE_NAMES = Symbol('child secure environment names');
type MCPChildDefinition = ToolDef & { [CHILD_SECURE_NAMES]?: string[] };

export function withMCPChildEnvironment(
  definition: ToolDef,
  env: ToolDef['env'],
): ToolDef {
  const child: MCPChildDefinition = {
    ...definition,
    env,
    [CHILD_SECURE_NAMES]: toolServerSecureEnvironmentNames(definition),
  };
  delete child.secretEnvRefs;
  return child;
}

function suppressSpawnDetails(error: Error): void {
  error.message = 'Could not start the tool server program.';
  error.stack = undefined;
  const spawnError = error as Error & {
    spawnargs?: string[];
    path?: string;
    syscall?: string;
  };
  delete spawnError.spawnargs;
  delete spawnError.path;
  delete spawnError.syscall;
}

// The pinned SDK negotiates in place for custom stdio transports.
class SingleProcessStdioTransport extends StdioClientTransport {}

export class MissingToolServerArgumentValueError extends Error {
  constructor() {
    super(MISSING_TOOL_SERVER_ARGUMENT_VALUE);
  }
}

export class ToolServerArgumentClassificationError extends Error {
  constructor() {
    super(TOOL_SERVER_ARGUMENTS_UNVERIFIED);
  }
}

/**
 * An argument references a secure field the definition declared as required
 * (`requiredEnvNames`) but whose value was never saved, as after a reviewed
 * create before its secrets are entered, or an import.
 */
export class UnsavedToolServerSecureFieldError extends Error {
  constructor() {
    super(UNSAVED_TOOL_SERVER_SECURE_FIELD);
  }
}

type StdioLaunchParameters = ConstructorParameters<
  typeof StdioClientTransport
>[0];
type StdioSpawn = NonNullable<StdioLaunchParameters['spawnProcess']>;

/**
 * The managed pre-spawn checks for a stdio tool server's arguments. It
 * refuses, before anything is prepared or spawned, a reference to a declared
 * secure field that was never saved, an argument list the classifier could
 * not verify, and a secure reference with no value, and
 * returns how to build the child's argv: secure references resolved, legacy
 * hidden arguments kept opaque. The stored definition and the transport's
 * own parameters keep the placeholders.
 */
function planSecureStdioArguments(
  parameters: StdioLaunchParameters,
  resolvedEnv: Readonly<Record<string, string>>,
  secureNames: readonly string[],
  requiredNames: readonly string[] = [],
) {
  if (
    secureReferenceNames(parameters.args ?? []).some(
      (name) =>
        requiredNames.includes(name) &&
        (!secureNames.includes(name) || !Object.hasOwn(resolvedEnv, name)),
    )
  )
    throw new UnsavedToolServerSecureFieldError();
  const { hiddenIndexes, hideCommand, classificationFailed } =
    hideRefusedArguments(
      parameters.args ?? [],
      secureNames,
      parameters.command,
    );
  if (classificationFailed) throw new ToolServerArgumentClassificationError();
  const literalIndexes = new Set(hiddenIndexes);
  const usedSecureNames = secureReferenceNames(
    (parameters.args ?? []).filter((_, index) => !literalIndexes.has(index)),
  ).filter((name) => secureNames.includes(name));
  if (
    usedSecureNames.some(
      (name) => !Object.hasOwn(resolvedEnv, name) || !resolvedEnv[name],
    )
  ) {
    throw new MissingToolServerArgumentValueError();
  }
  const privateLaunch =
    literalIndexes.size > 0 || usedSecureNames.length > 0 || hideCommand;
  return {
    privateLaunch: Boolean(privateLaunch),
    childArgs(args: readonly string[]): string[] {
      // A legacy hidden argument stays opaque. Moving the whole argument into
      // one secure field yields the same bytes on the next launch.
      const expanded =
        expandSecureArgumentReferences(args, resolvedEnv, usedSecureNames) ??
        [];
      return expanded.map((arg, index) =>
        literalIndexes.has(index) ? (args[index] as string) : arg,
      );
    },
  };
}

/** Spawns a child whose argv may carry a secure value, keeping it out of errors. */
function spawnPrivately(
  privateLaunch: boolean,
  spawnChild: () => ReturnType<StdioSpawn>,
): ReturnType<StdioSpawn> {
  try {
    const child = spawnChild();
    if (privateLaunch) child.prependListener('error', suppressSpawnDetails);
    return child;
  } catch (error) {
    if (privateLaunch)
      throw new Error('Could not start the tool server program.');
    throw error;
  }
}

function createStdioTransport(
  parameters: StdioLaunchParameters,
  singleProcess: boolean,
  resolvedEnv: Readonly<Record<string, string>> = {},
  secureNames: readonly string[] = [],
  requiredNames: readonly string[] = [],
): StdioClientTransport {
  const plan = planSecureStdioArguments(
    parameters,
    resolvedEnv,
    secureNames,
    requiredNames,
  );

  // The pinned SDK retains the callback for negotiation siblings.
  const spawnProcess: StdioSpawn = (command, args, options, defaultSpawn) =>
    spawnPrivately(plan.privateLaunch, () =>
      spawnChildWorkload(command, plan.childArgs(args), options, defaultSpawn),
    );
  const ownedParameters = {
    ...parameters,
    spawnProcess,
    ...(plan.privateLaunch && { stderr: 'ignore' as const }),
  };
  return singleProcess
    ? new SingleProcessStdioTransport({ ...ownedParameters, stderr: 'ignore' })
    : new StdioClientTransport(ownedParameters);
}

/**
 * #6081: the managed launcher's secure-argument handling for a caller that
 * owns its child's workload itself (the Strands runtime pairs this with
 * `ownWorkloadTransport`, which retires the workload with the transport).
 *
 * The same checks as the managed launch run first, so an unsaved required
 * field, a classification failure or a missing secure value throws the same
 * Station-owned error
 * before any workload is prepared or child spawned. `secure.values` are the
 * child's own configured and resolved fields, never the inherited process
 * environment; `secure.names` are the definition's secure field names
 * (`toolServerSecureEnvironmentNames`). The workload is prepared for the
 * resolved argv, which exists only at the spawn boundary: the returned
 * transport's parameters keep the placeholders, and a failed spawn's error
 * carries no argv. The transport probes its server in place, so one prepared
 * workload is one process.
 */
export function createWorkloadOwnedStdioTransport(
  parameters: StdioLaunchParameters,
  secure: {
    values?: Readonly<Record<string, string>>;
    names?: readonly string[];
    /** The definition's `requiredEnvNames`: declared secure fields still to be saved. */
    required?: readonly string[];
  } = {},
): {
  transport: StdioClientTransport;
  launch: ChildWorkloadLaunch | undefined;
} {
  const plan = planSecureStdioArguments(
    parameters,
    secure.values ?? {},
    secure.names ?? [],
    secure.required ?? [],
  );
  const launch = prepareChildWorkload(
    parameters.command,
    plan.childArgs(parameters.args ?? []),
    parameters.env,
  );
  const spawnProcess: StdioSpawn = (command, args, options, defaultSpawn) =>
    spawnPrivately(plan.privateLaunch, () =>
      launch
        ? defaultSpawn(launch.command, launch.args, {
            ...options,
            windowsHide: true,
          })
        : defaultSpawn(command, plan.childArgs(args), {
            ...options,
            windowsHide: true,
          }),
    );
  const transport = new SingleProcessStdioTransport({
    ...parameters,
    ...(launch && { env: launch.env as Record<string, string> }),
    spawnProcess,
    ...(plan.privateLaunch && { stderr: 'ignore' as const }),
  });
  return { transport, launch };
}

/**
 * #3483: chooses the `fetch` for a remote transport, or `undefined` for the
 * platform one. The server installs one that pins catalog-supplied servers
 * to checked addresses (`remote-address-guard.ts`). A throw refuses the
 * connection.
 */
export type RemoteTransportFetchPolicy = (
  def: Pick<ToolDef, 'id' | 'transport' | 'endpoint'>,
) => typeof globalThis.fetch | undefined;

let remoteTransportFetchPolicy: RemoteTransportFetchPolicy | undefined;

/** Installs the process-wide remote transport fetch policy; returns the previous one. */
export function setRemoteTransportFetchPolicy(
  policy: RemoteTransportFetchPolicy | undefined,
): RemoteTransportFetchPolicy | undefined {
  const previous = remoteTransportFetchPolicy;
  remoteTransportFetchPolicy = policy;
  return previous;
}

/** The fetch the installed policy chooses for a remote server, if any. */
export function remoteTransportFetch(
  def: Pick<ToolDef, 'id' | 'transport' | 'endpoint'>,
): typeof globalThis.fetch | undefined {
  return remoteTransportFetchPolicy?.(def);
}

/**
 * Set on an OAuth provider whose authorization-server requests must pass
 * through its own fetch guard. The transport factory refuses such a provider
 * without `authorizationFetch`, so no caller can build an unguarded OAuth
 * transport by omission.
 */
export const REQUIRES_AUTHORIZATION_FETCH = Symbol.for(
  'kontourai.station.oauth.requiresAuthorizationFetch',
);

function boundEventResponse(response: Response): Response {
  if (!response.body) return response;
  let bytes = 0;
  const body = response.body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        bytes += chunk.byteLength;
        if (bytes > 512 * 1024)
          throw new Error('MCP Events response exceeds 512 KiB');
        controller.enqueue(chunk);
      },
    }),
  );
  return new Response(body, {
    headers: response.headers,
    status: response.status,
    statusText: response.statusText,
  });
}

// The current SDK omits Mcp-Name on named Events requests.
function withEventsTransport(
  fetch: FetchLike,
  getStreamScope?: () => EventStreamScope | undefined,
): FetchLike {
  return async (input, init) => {
    const headers = new Headers(init?.headers);
    const method = headers.get('mcp-method');
    if (method === 'events/list')
      return boundEventResponse(await fetch(input, init));
    if (method !== 'events/poll' && method !== 'events/stream')
      return fetch(input, init);
    if (typeof init?.body !== 'string')
      throw new Error('Missing MCP Events request body');
    const request: unknown = JSON.parse(init.body);
    if (
      !isObjectRecord(request) ||
      request.method !== method ||
      !isObjectRecord(request.params) ||
      typeof request.params.name !== 'string' ||
      (typeof request.id !== 'number' && typeof request.id !== 'string')
    )
      throw new Error('Invalid MCP Events request');
    const {
      id,
      params: { name },
    } = request;
    if (!headers.has('mcp-name'))
      headers.set('mcp-name', encodeMcpEventHeader(name));
    const scope = method === 'events/stream' ? getStreamScope?.() : undefined;
    const response = await fetch(input, {
      ...init,
      headers,
      ...(scope && {
        signal: init.signal
          ? AbortSignal.any([init.signal, scope.signal])
          : scope.signal,
      }),
    });
    if (scope && response.ok) {
      if (
        !response.body ||
        !/^text\/event-stream\b/iu.test(
          response.headers.get('content-type') ?? '',
        )
      ) {
        await response.body?.cancel();
        throw new Error('Invalid MCP event stream response');
      }
      // Own the whole response so the SDK cannot resume it or dispatch another request's reply.
      const reply = await observeMcpEventStream(
        response.body,
        { id, name },
        scope.signal,
        scope.receive,
      );
      const headers = new Headers(response.headers);
      headers.set('Content-Type', 'application/json');
      headers.delete('Content-Length');
      headers.delete('Content-Encoding');
      return new Response(JSON.stringify(reply), {
        status: response.status,
        headers,
      });
    }
    return boundEventResponse(response);
  };
}

export function createMCPTransport(
  def: MCPChildDefinition,
  authProvider?: OAuthClientProvider | AuthProvider,
  authorizationFetch?: (fetch: FetchLike) => FetchLike,
  getEventStreamScope?: () => EventStreamScope | undefined,
  singleStdioProcess = false,
): Transport {
  if (
    authProvider &&
    (authProvider as { [REQUIRES_AUTHORIZATION_FETCH]?: unknown })[
      REQUIRES_AUTHORIZATION_FETCH
    ] === true &&
    !authorizationFetch
  )
    throw new Error(
      `Tool '${def.id}': this OAuth provider requires its authorization fetch guard`,
    );
  const remoteFetch = (
    base: FetchLike | undefined = remoteTransportFetch(def),
  ) =>
    authorizationFetch
      ? { fetch: authorizationFetch(base ?? globalThis.fetch.bind(globalThis)) }
      : base
        ? { fetch: base }
        : {};
  const transport = def.transport || (def.command ? 'stdio' : undefined);

  switch (transport) {
    case 'stdio': {
      if (!def.command)
        throw new Error(`Tool '${def.id}': stdio transport requires 'command'`);
      // A definition may have been filtered by its caller. This transport
      // merges the parent again, and can also expand bindings into argv.
      const resolved = withoutStationCredentials(def.env ?? {});
      return createStdioTransport(
        {
          command: def.command,
          args: def.args,
          env: {
            ...withoutStationCredentials(process.env),
            ...resolved,
          } as Record<string, string>,
          cwd: def.cwd,
        },
        singleStdioProcess,
        resolved,
        def[CHILD_SECURE_NAMES],
        def.requiredEnvNames,
      );
    }

    case 'sse':
      if (!def.endpoint)
        throw new Error(`Tool '${def.id}': sse transport requires 'endpoint'`);
      return new SSEClientTransport(new URL(def.endpoint), {
        authProvider,
        ...remoteFetch(),
      });

    case 'streamable-http': {
      if (!def.endpoint)
        throw new Error(
          `Tool '${def.id}': streamable-http transport requires 'endpoint'`,
        );
      const { fetch } = remoteFetch(
        def.headers
          ? originBoundLiteralHeaderFetch(
              def.endpoint,
              def.headers,
              remoteTransportFetch(def),
            )
          : undefined,
      );
      return new StreamableHTTPClientTransport(new URL(def.endpoint), {
        authProvider,
        requestInit: { redirect: 'error' },
        fetch: withEventsTransport(
          fetch ?? globalThis.fetch.bind(globalThis),
          getEventStreamScope,
        ),
      });
    }

    default:
      throw new Error(
        `Tool '${def.id}': cannot determine transport (set 'transport' or 'command')`,
      );
  }
}

function normalizeTransportConfig(def: MCPChildDefinition): MCPChildDefinition {
  const result = normalizeMcpToolDef(def);
  if (!result.normalized) {
    throw new Error(
      result.losses[0]?.message ||
        `Tool '${def.id}': unsupported MCP configuration for transport`,
    );
  }

  const normalized = result.normalized;
  return {
    id: normalized.id,
    kind: 'mcp',
    displayName: normalized.displayName,
    description: normalized.description,
    transport: normalized.transport,
    command: normalized.command,
    args: normalized.args,
    cwd: def.cwd,
    requiredEnvNames: def.requiredEnvNames,
    [CHILD_SECURE_NAMES]: def[CHILD_SECURE_NAMES],
    endpoint: normalized.endpoint,
    headers: def.headers,
    env: normalized.env as ClaudeDesktopConfig['mcpServers'][string]['env'],
    exposedTools: normalized.exposedTools,
    timeouts: normalized.timeouts,
  };
}
