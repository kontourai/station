/**
 * #6067: a real `OrchestrationService`, the real Agent resolver and the real
 * Station Control credential mint around one engine adapter, for the engines
 * whose only Station tool delivery is the default orchestration set (Muse,
 * the Copilot SDK). A test starts a person's own chat the way the `/chat`
 * route does and reads what reached the engine: its session configuration,
 * and the text of the first turn.
 */
import { join } from 'node:path';
import {
  type AgentSpec,
  STATION_DEFAULT_ORCHESTRATION_TOOLS,
} from '@kontourai/station-contracts/agent';
import type { ClientOrigin } from '@kontourai/station-contracts/client-origin';
import {
  type CapabilityUndelivered,
  SESSION_CAPABILITY_DELIVERY_METADATA_KEY,
  type SessionCapabilityDeliveryMetadata,
} from '@kontourai/station-contracts/provider';
import type { CanonicalRuntimeEvent } from '@kontourai/station-contracts/runtime-events';
import type { ToolDef } from '@kontourai/station-contracts/tool';
import { vi } from 'vitest';
import { builtinStationControlServerPath } from '../../runtime/bootstrap/station-control-runtime-env.js';
import {
  mintStationControlMcpHeaderAuth,
  revokeStationControlMcpToken,
  verifyStationControlMcpTokenEntry,
} from '../../runtime/mcp/station-control-mcp-token.js';
import { EventBus } from '../../services/orchestration/event-bus.js';
import { EventStore } from '../../services/orchestration/event-store.js';
import { OrchestrationService } from '../../services/orchestration/orchestration-service.js';
import { createSessionAgentResolver } from '../../services/orchestration/session-agent-resolution.js';
import type { ProviderAdapterShape } from '../adapter-shape.js';
import type { StationDefaultToolsMcpOptions } from '../adapters/station-default-tools-mcp.js';

export const DEFAULT_TOOLS = [...STATION_DEFAULT_ORCHESTRATION_TOOLS];
export const STATION_PORT = 47_999;
export const STATION_CONTROL_URL = `http://127.0.0.1:${STATION_PORT}/mcp/station-control`;
/** The opening of the first-turn text that names the orchestration tools. */
export const STATION_INSTRUCTIONS_OPEN = '<station_instructions>';

/** The person whose own chat a test starts: the Station's owner. */
export const PERSON_CHAT_OWNER = 'human:test:owner';
const OPERATOR: ClientOrigin = {
  version: 1,
  actor: { kind: 'operator' },
  reported: { version: 1, surface: 'web', build: null },
};

/** The runtime's own mint and revoke (`station-runtime.ts`), on a fixed port. */
export const realStationToolsMint: Required<StationDefaultToolsMcpOptions> = {
  mintStationControlMcpAuth: (threadId, allowedTools) =>
    mintStationControlMcpHeaderAuth(
      STATION_PORT,
      threadId,
      undefined,
      'station-control',
      false,
      undefined,
      allowedTools,
    ),
  revokeStationControlMcpAuth: (threadId) =>
    revokeStationControlMcpToken(threadId),
};

/** The tools a presented bearer serves now; `undefined` once revoked. */
export function toolsServedBy(authorization: string | undefined) {
  const token = authorization?.replace(/^Bearer /, '');
  return token
    ? verifyStationControlMcpTokenEntry(token)?.allowedTools
    : undefined;
}

export interface StationDefaultToolsWorld {
  /** Starts a person's own chat, as the `/chat` route's start does. */
  startPersonChat(
    threadId: string,
    metadata?: Record<string, unknown>,
  ): Promise<void>;
  /** Sends a message through orchestration, which composes the first turn. */
  sendTurn(threadId: string, input: string): Promise<void>;
  events(threadId: string): CanonicalRuntimeEvent[];
  /** The tool server receipt the adapter's `session.configured` carried. */
  toolServersReceipt(
    threadId: string,
  ): SessionCapabilityDeliveryMetadata['toolServers'];
  undelivered(threadId: string): CapabilityUndelivered[];
  close(): Promise<void>;
}

/** A tool server an Agent names, as the tool library stores it. */
export const REPORTS_SERVER = {
  id: 'reports',
  kind: 'mcp',
  transport: 'stdio',
  command: 'reports-mcp',
} as ToolDef;

/**
 * An Agent whose own tool server was reviewed as one instance and has since
 * changed: `staleReview` is the resolver option that reports the instance
 * installed now.
 */
export const STALE_REVIEWED_AGENT = {
  spec: {
    tools: {
      mcpServers: ['reports'],
      mcpServerInstances: { reports: 'reviewed-instance' },
    },
  } as Partial<AgentSpec>,
  staleReview: () => 'instance-installed-since',
};

export function stationDefaultToolsWorld(
  adapter: ProviderAdapterShape,
  tempDir: string,
  spec: Partial<AgentSpec> = {},
  composition: {
    /** The Station-wide switch (`station-default-tools`); on by default here. */
    enabled?: boolean;
    /** The instance of a tool server installed now, as the runtime reads it. */
    toolServerInstanceId?: (id: string) => string | undefined;
  } = {},
): StationDefaultToolsWorld {
  const enabled = () => composition.enabled !== false;
  const store = new EventStore(join(tempDir, 'events.sqlite'));
  // No engine is installed where these tests run; readiness is not their
  // subject.
  (
    adapter as { getPrerequisites?: () => Promise<unknown[]> }
  ).getPrerequisites = async () => [];
  const service = new OrchestrationService({
    stationDefaultToolsEnabled: enabled,
    eventStore: store,
    eventBus: new EventBus(),
    noProjectChatStationHome: tempDir,
    logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    adapterRegistry: {
      register() {},
      get: (provider: string) =>
        provider === adapter.provider ? adapter : undefined,
      list: () => [adapter],
    },
    resolveSessionAgent: createSessionAgentResolver({
      stationDefaultToolsEnabled: enabled,
      loadAgentSpec: async () =>
        ({ name: 'Engine Agent', prompt: '', ...spec }) as AgentSpec,
      resolveToolServer: async (id) =>
        id === 'station-control'
          ? ({
              id,
              kind: 'mcp',
              transport: 'stdio',
              command: 'node',
              args: [builtinStationControlServerPath()],
            } as ToolDef)
          : id === REPORTS_SERVER.id
            ? REPORTS_SERVER
            : null,
      resolveSkillDir: async () => null,
      ...(composition.toolServerInstanceId
        ? { toolServerInstanceId: composition.toolServerInstanceId }
        : {}),
    }),
  } as never);
  const context = {
    userId: PERSON_CHAT_OWNER,
    clientOrigin: OPERATOR,
  } as never;
  const events = (threadId: string) =>
    store
      .listEvents(threadId)
      .map((row) => row.payload as CanonicalRuntimeEvent);
  const toolServersReceipt = (threadId: string) => {
    const configured = events(threadId)
      .filter((event) => event.method === 'session.configured')
      .at(-1) as { metadata?: Record<string, unknown> } | undefined;
    return (
      configured?.metadata?.[SESSION_CAPABILITY_DELIVERY_METADATA_KEY] as
        | SessionCapabilityDeliveryMetadata
        | undefined
    )?.toolServers;
  };
  return {
    async startPersonChat(threadId, metadata = {}) {
      const started = (await service.startSessionInternal(
        {
          type: 'start-session',
          input: {
            threadId,
            provider: adapter.provider,
            metadata: {
              agentSlug: 'engine-agent',
              conversationId: threadId,
              environmentId: 'station',
              // The `/chat` start records whose chat it is.
              userId: PERSON_CHAT_OWNER,
              ...metadata,
            },
          },
        } as never,
        context,
        {
          personChatStart: true as const,
          conversationIdentity: {
            conversationId: threadId,
            environmentId: 'station',
          },
        } as never,
      )) as { status?: string; message?: string };
      if (started.status === 'failed')
        throw new Error(`The start failed: ${started.message}`);
      // The receipt is read off the stored `session.configured`; a start
      // that never stored one must fail the test, not read as "no receipt".
      await vi.waitFor(() => {
        if (
          !events(threadId).some(
            (event) => event.method === 'session.configured',
          )
        )
          throw new Error(
            `No session.configured stored for ${threadId} (stored: ${
              events(threadId)
                .map((event) => event.method)
                .join(', ') || 'nothing'
            })`,
          );
      });
    },
    async sendTurn(threadId, input) {
      // The runtime's own dispatch (no HTTP principal): what is under test is
      // the text orchestration composes for the engine.
      await service.dispatch({
        type: 'sendTurn',
        input: { threadId, input },
      } as never);
    },
    events,
    toolServersReceipt,
    undelivered: (threadId) => toolServersReceipt(threadId)?.undelivered ?? [],
    async close() {
      await service.shutdown();
      store.close();
    },
  };
}
