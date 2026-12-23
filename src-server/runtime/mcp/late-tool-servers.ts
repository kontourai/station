import type { MCPLocalConnectionCustody } from '@kontourai/station-shared/mcp';
import { awaitSettlementWithin } from '../../utils/bounded-async.js';
import { getLoadedMCPToolProvenance } from '../tools/mcp-tool-names.js';
import {
  type ToolServerConnectionStatus,
  type ToolServerConnections,
  toolServerConnectionsFor,
} from './tool-server-connections.js';
import { failedToolServerStatus } from './tool-server-failure.js';

/** A message waits this long for tools that are still on their way. */
const MESSAGE_WAIT_MS = 5_000;

interface LateToolServersDeps {
  custody: MCPLocalConnectionCustody;
  /** Every running Station-engine Agent's tool servers. */
  agentServers(): Iterable<readonly [slug: string, servers: string[]]>;
  agentTools(slug: string): readonly unknown[];
  statuses(): Map<string, ToolServerConnectionStatus>;
  isPublished(connection: unknown): boolean;
  /** False while Station starts, reloads, or must reload: that reads the
   * connection itself, and `publish` is called again when it is done. */
  ready(): boolean;
  /** Takes a turn with every other change to the running Agents. */
  serialize(operation: () => Promise<void>): Promise<void>;
  /** Rebuild one Agent with the tools it can have now. */
  rebuild(slug: string): Promise<void>;
  changed(): void;
  logger(): {
    info(message: string, meta?: Record<string, unknown>): void;
    error(message: string, meta?: Record<string, unknown>): void;
  };
}

/**
 * Gives an Agent the tools of a server that answered after the Agent was
 * built. Only the Agents that went without are rebuilt, through the builder
 * every Agent goes through, so a late tool meets the same checks as any other.
 */
export class LateToolServers {
  readonly connections: ToolServerConnections;
  private readonly events = new Map<string, { error?: unknown }>();
  private publishing: Promise<void> = Promise.resolve();

  constructor(private readonly deps: LateToolServersDeps) {
    this.connections = toolServerConnectionsFor(deps.custody);
    this.connections.ownedBy({
      connected: (toolId) => this.record(toolId, {}),
      failed: (toolId, error) => this.record(toolId, { error }),
      inUse: (connection) => deps.isPublished(connection),
    });
  }

  /** Wait briefly for tools a message would otherwise go without. */
  async waitFor(slug: string): Promise<void> {
    const servers =
      [...this.deps.agentServers()].find(([agent]) => agent === slug)?.[1] ??
      [];
    const waiting = servers.filter((toolId) =>
      this.connections.isFirstAttempt(toolId),
    );
    if (waiting.length === 0 && this.events.size === 0) return;
    await awaitSettlementWithin(
      Promise.all(
        waiting.map((toolId) => this.connections.settled(toolId)),
      ).then(() => this.publishing),
      MESSAGE_WAIT_MS,
    );
  }

  /** Publish what has arrived, once Station can take it. */
  publish(): Promise<void> {
    if (this.events.size === 0) return Promise.resolve();
    this.publishing = this.deps
      .serialize(async () => {
        if (!this.deps.ready()) return;
        const events = [...this.events];
        this.events.clear();
        await this.publishAll(events);
      })
      .catch((error: unknown) => {
        this.deps.logger().error('Could not add late tool servers', { error });
      });
    return this.publishing;
  }

  private record(toolId: string, event: { error?: unknown }): void {
    this.events.set(toolId, event);
    void this.publish();
  }

  private async publishAll(
    events: Array<[string, { error?: unknown }]>,
  ): Promise<void> {
    const connected = new Set<string>();
    for (const [toolId, event] of events) {
      if (!('error' in event)) connected.add(toolId);
      else if (this.deps.statuses().get(toolId)?.connecting)
        this.deps
          .statuses()
          .set(toolId, failedToolServerStatus(toolId, event.error));
    }
    for (const [slug, servers] of [...this.deps.agentServers()]) {
      const missing = servers.filter(
        (toolId) => connected.has(toolId) && !this.hasToolsOf(slug, toolId),
      );
      if (missing.length === 0) continue;
      try {
        await this.deps.rebuild(slug);
        this.deps
          .logger()
          .info('Agent given late tool servers', { agent: slug, missing });
      } catch (error) {
        // A change made meanwhile has a reload of its own on the way.
        this.deps.logger().error('Could not give an Agent its late tools', {
          agent: slug,
          missing,
          error,
        });
      }
    }
    this.deps.changed();
  }

  private hasToolsOf(slug: string, toolId: string): boolean {
    return this.deps
      .agentTools(slug)
      .some(
        (tool) => getLoadedMCPToolProvenance(tool)?.integrationId === toolId,
      );
  }
}

const extendedFrom = new WeakMap<object, object>();

/**
 * Record that `next` replaced `previous` only to add tools. A turn that began
 * on the earlier part keeps its tools: nothing it was allowed to do has
 * changed. Any other change publishes parts with no such history, and they
 * refuse that turn as before.
 */
export function extendGeneration(previous: unknown, next: unknown): void {
  if (isObject(previous) && isObject(next) && previous !== next)
    extendedFrom.set(next, previous);
}

/** Whether `candidate` is `current`, or was only added to since. */
export function isSameGeneration(
  current: unknown,
  candidate: unknown,
): boolean {
  for (let part = current; isObject(part); part = extendedFrom.get(part))
    if (part === candidate) return true;
  return false;
}

function isObject(value: unknown): value is object {
  return typeof value === 'object' && value !== null;
}
