import {
  registerAppResource,
  registerAppTool,
} from '@modelcontextprotocol/ext-apps/server';
import {
  McpServer,
  type RegisteredTool,
  type StandardSchemaWithJSON,
  type ToolCallback,
} from '@modelcontextprotocol/server';
import { z } from 'zod';
import { registerAgentTools } from './station-control-agent-tools.js';
import { registerAppearanceTools } from './station-control-appearance-tools.js';
import { registerAssessmentTools } from './station-control-assessment-tools.js';
import { registerAutomationProposalTools } from './station-control-automation-proposal-tools.js';
import { registerBasisTools } from './station-control-basis-tools.js';
import { registerBoardTools } from './station-control-board-tools.js';
import { registerCatalogTools } from './station-control-catalog-tools.js';
import { registerDeclarePullRequestTools } from './station-control-declare-pull-request-tools.js';
import { registerDeviceTools } from './station-control-device-tools.js';
import {
  STATION_CONTROL_DISCOVERY_TOOL_NAMES,
  StationControlDisclosure,
} from './station-control-disclosure.js';
import { registerHtmlReplyTools } from './station-control-html-reply-tools.js';
import { listedForModels } from './station-control-listed-schema.js';
import { registerMilestoneTools } from './station-control-milestone-tools.js';
import { registerNotifyTools } from './station-control-notify-tools.js';
import { registerOperationsTools } from './station-control-operations-tools.js';
import { registerPersonalBoardTools } from './station-control-personal-board-tools.js';
import { registerPlatformTools } from './station-control-platform-tools.js';
import {
  evaluateStationControlPolicy,
  personOnlyApplies,
  type StationControlPolicyCaller,
  type StationControlRefusal,
  stationControlRefusal,
  stationControlRefusalBody,
  stationControlToolListable,
  stationControlToolPolicy,
} from './station-control-policy.js';
import { registerProjectActivityTools } from './station-control-project-activity-tools.js';
import { registerProjectLibraryTools } from './station-control-project-library-tools.js';
import { registerProjectMemoryTools } from './station-control-project-memory-tools.js';
import { registerReviewGuideTools } from './station-control-review-guide-tools.js';
import { registerScheduleTools } from './station-control-schedule-tools.js';
import { registerSessionInventoryTools } from './station-control-session-inventory-tools.js';
import { registerSessionSearchTools } from './station-control-session-search-tools.js';
import { registerSessionTools } from './station-control-session-tools.js';
import {
  getStationControlCaller,
  jsonToolResult,
} from './station-control-shared.js';
import { registerStorageTools } from './station-control-storage-tools.js';
import { registerTaskBriefTools } from './station-control-task-brief-tools.js';
import { registerTaskMemoryTools } from './station-control-task-memory-tools.js';
import { registerTaskThreadTools } from './station-control-task-thread-tools.js';
import { registerTerminalTools } from './station-control-terminal-tools.js';
import { stationToolFamily } from './station-control-tool-families.js';
import { registerTroubleshootTools } from './station-control-troubleshoot-tools.js';
import { registerWalkthroughTools } from './station-control-walkthrough-tools.js';
import { registerWorkClaimTools } from './station-control-work-claim-tools.js';
import { registerWorkDiscoveryTools } from './station-control-work-discovery-tools.js';
import { registerWorkloadTools } from './station-control-workload-tools.js';
import { registerKnowledgeDataTools } from './station-knowledge-tools.js';

/**
 * #2377 slice A: the tool-side half of the station-control authority table.
 * Refuses with the SAME typed code the server guard would answer, before the
 * tool makes its call, so an agent learns what to do without a round trip
 * (the shape `browserAgentCallerRefusal` set). The server guard remains the
 * enforcement point; this can only refuse earlier, never allow more.
 *
 * Skipped where it has nothing to add: tools not in the table (the browser
 * tools, whose own refusal is unchanged), route-enforced tools (`notify_user`
 * answers `caller-required` itself), and tools that call no route
 * (`install_plugin` only explains). Every other tool is checked, reads of
 * data that belongs to no person included (slice D: a caller-less call is
 * refused whatever it asks for), so a caller-less or owner-less session
 * learns why here, whatever envelope the tool's SDK call would have put the
 * server's code in.
 */
function withToolSideRefusal<
  Callback extends (input: never, ...rest: never[]) => unknown,
>(name: string, callback: Callback): Callback {
  const policy = stationControlToolPolicy(name);
  if (!policy || policy.enforcedBy === 'route' || policy.routes.length === 0)
    return callback;
  const guarded = async (
    ...args: Parameters<Callback>
  ): Promise<ReturnType<Callback> | ReturnType<typeof jsonToolResult>> => {
    const input: unknown = args[0];
    // A person-only request is refused before any caller lookup: no caller
    // could take it.
    const refusal: StationControlRefusal | undefined = personOnlyApplies(
      policy,
      input,
    )
      ? stationControlRefusal('station_control_person_only')
      : evaluateStationControlPolicy(policy, {
          caller: await getStationControlCaller(),
          body: input,
        });
    if (refusal) return jsonToolResult(stationControlRefusalBody(refusal));
    return Reflect.apply(callback, undefined, args) as ReturnType<Callback>;
  };
  // The SDK types a callback by its schema; `guarded` takes exactly the same
  // arguments and returns either the callback's result or a tool result.
  return guarded as Callback;
}

function stationControlToolMetadata(name: string) {
  const group = stationToolFamily(name) ?? 'Station';
  const policy = stationControlToolPolicy(name);
  return {
    title: name
      .replaceAll('_', ' ')
      .replace(/^./, (letter) => letter.toUpperCase()),
    _meta: { 'ai.kontour/tool-group': group },
    ...(policy
      ? { annotations: { readOnlyHint: policy.toolClass === 'read-only' } }
      : {}),
  };
}

/**
 * The small registration surface shared by Station's built-in control tools.
 * It keeps the domain modules independent of transport while registering
 * native v2 tools with object schemas.
 */
interface StationControlAppCatalog {
  tools: {
    name: string;
    originalName: string;
    serverId: 'station-control';
    _meta: Record<string, unknown>;
  }[];
  resources: Parameters<StationControlToolRegistry['resource']>[2][];
}

/**
 * Tools a session is offered only while a condition holds (a Feature
 * Preview being on). It decides the list alone: the tool's route selects the
 * preview again on every call, so a list built earlier grants nothing.
 */
const offeredWhen = new Map<string, () => boolean>();

/**
 * Offer `name` to sessions only while `offered` answers true. The static
 * catalog and a caller-less stdio child (whose calls the route refuses) are
 * not built for a session and list every tool, as before.
 */
export function offerStationControlToolWhen(
  name: string,
  offered: () => boolean,
): void {
  offeredWhen.set(name, offered);
}

/**
 * Whether `name` is offered to a session right now. For a list that is built
 * once and reused (the native engine's tool metadata): cache the definitions,
 * and ask this each time a Session's own list is made from them.
 */
export function stationControlToolOffered(name: string): boolean {
  try {
    return offeredWhen.get(name)?.() !== false;
  } catch {
    // A condition that cannot be read withholds its tool.
    return false;
  }
}

export class StationControlToolRegistry {
  private readonly families = new Map<string, RegisteredTool[]>();

  constructor(
    private readonly server: McpServer,
    private readonly catalog?: (
      name: string,
      description: string,
      shape?: z.ZodRawShape,
    ) => void,
    private readonly allowedTools?: readonly string[],
    private readonly apps?: StationControlAppCatalog,
    /**
     * The calling session's credential assurance, when the server is built
     * for one session. A tool whose static requirements that credential can
     * never meet is not registered, so `tools/list` does not offer it
     * (`stationControlToolListable`). Absent (the catalog, the stdio child
     * with no caller): every tool is registered, as before.
     */
    private readonly listableFor?: StationControlPolicyCaller['assurance'],
    private readonly disclosure?: StationControlDisclosure,
    /**
     * List a tool whose offer condition is false too. Only for a caller that
     * keeps the definitions and applies {@link stationControlToolOffered}
     * itself when it makes each Session's list.
     */
    private readonly everyOfferedTool?: boolean,
  ) {}

  private disclose(name: string, tool: RegisteredTool): RegisteredTool {
    if (!this.disclosure) return tool;
    const execute = tool.executor;
    tool.update({
      callback: (args, context) =>
        this.disclosure?.current()
          ? execute(args, context)
          : jsonToolResult(
              stationControlRefusalBody(
                stationControlRefusal('station_control_caller_required'),
              ),
            ),
    });
    const family =
      stationControlToolMetadata(name)._meta['ai.kontour/tool-group'];
    const members = this.families.get(family) ?? [];
    members.push(tool);
    this.families.set(family, members);
    if (!this.disclosure.has(family)) tool.disable();
    return tool;
  }

  registerDiscovery(): void {
    const disclosure = this.disclosure;
    if (!disclosure) return;
    const callerCurrent = async () =>
      disclosure.current() && (await getStationControlCaller()) !== null;
    this.server.registerTool(
      STATION_CONTROL_DISCOVERY_TOOL_NAMES.listFamilies,
      {
        description:
          'List available Station tool families. Load a family to discover its tools.',
        inputSchema: listedForModels(z.object({})),
        annotations: { readOnlyHint: true },
      },
      async () => {
        if (!(await callerCurrent()) || !disclosure.current())
          return jsonToolResult(
            stationControlRefusalBody(
              stationControlRefusal('station_control_caller_required'),
            ),
          );
        return jsonToolResult({
          families: [...this.families].map(([name, tools]) => ({
            name,
            toolCount: tools.length,
            loaded: disclosure.has(name),
          })),
        });
      },
    );
    this.server.registerTool(
      STATION_CONTROL_DISCOVERY_TOOL_NAMES.loadFamily,
      {
        description:
          'Load one Station tool family. Visibility never grants permission to call its tools.',
        inputSchema: listedForModels(
          z.object({ family: z.string().min(1).max(80) }),
        ),
        annotations: { readOnlyHint: true },
      },
      async ({ family }, context) => {
        if (!(await callerCurrent()) || !disclosure.current())
          return jsonToolResult(
            stationControlRefusalBody(
              stationControlRefusal('station_control_caller_required'),
            ),
          );
        const tools = this.families.get(family);
        if (!tools)
          return jsonToolResult({
            error: 'Unknown tool family',
            code: 'tool_family_unavailable',
          });
        if (!disclosure.load(family))
          return jsonToolResult(
            stationControlRefusalBody(
              stationControlRefusal('station_control_caller_required'),
            ),
          );
        for (const tool of tools) tool.enable();
        // `enable()` announces the change on the server's standalone stream,
        // which the stateless HTTP route does not keep: each request builds
        // its own server. Sending it as a notification related to THIS call
        // puts it on the call's own response stream, where an HTTP client
        // reads it before the result (Codex 0.167 with
        // `features.mcp_tool_list_changed` re-lists on it; see
        // scripts/qualify-tool-disclosure.ts). Stateful transports may also
        // get the standalone copy; a duplicate only prompts another list.
        await context.mcpReq.notify({
          method: 'notifications/tools/list_changed',
        });
        return jsonToolResult({
          family,
          loaded: true,
          toolCount: tools.length,
        });
      },
    );
  }

  /** Whether this server offers `name` at all. */
  private offers(name: string): boolean {
    if (this.allowedTools && !this.allowedTools.includes(name)) return false;
    if (this.listableFor === undefined) return true;
    if (!this.everyOfferedTool && !stationControlToolOffered(name))
      return false;
    const policy = stationControlToolPolicy(name);
    return !policy || stationControlToolListable(policy, this.listableFor);
  }

  tool<Shape extends z.ZodRawShape>(
    name: string,
    description: string,
    shape: Shape,
    callback: ToolCallback<z.ZodObject<Shape>>,
    options?: { replay: 'safe' | 'unsafe' },
  ) {
    if (!this.offers(name)) return;
    this.catalog?.(name, description, shape);
    const metadata = stationControlToolMetadata(name);
    return this.disclose(
      name,
      this.server.registerTool(
        name,
        {
          ...metadata,
          _meta: {
            ...metadata._meta,
            ...(options ? { 'ai.kontour/durable-replay': options.replay } : {}),
          },
          description,
          inputSchema: listedForModels(z.object(shape)),
        },
        withToolSideRefusal(name, callback),
      ),
    );
  }

  toolWithSchema<Schema extends StandardSchemaWithJSON>(
    name: string,
    description: string,
    inputSchema: Schema,
    callback: ToolCallback<Schema>,
  ) {
    if (!this.offers(name)) return;
    this.catalog?.(name, description);
    return this.disclose(
      name,
      this.server.registerTool(
        name,
        {
          ...stationControlToolMetadata(name),
          description,
          inputSchema: listedForModels(inputSchema),
        },
        withToolSideRefusal(name, callback),
      ),
    );
  }

  appTool<Schema extends StandardSchemaWithJSON>(
    name: string,
    description: string,
    inputSchema: Schema,
    config: {
      _meta: Record<string, unknown>;
      annotations?: {
        title?: string;
        readOnlyHint?: boolean;
        destructiveHint?: boolean;
        idempotentHint?: boolean;
        openWorldHint?: boolean;
      };
    },
    unguardedCallback: ToolCallback<Schema>,
  ) {
    // @modelcontextprotocol/server v2 and ext-apps currently publish distinct
    // structural ServerContext types. The helper only calls registerTool;
    // keep the compatibility cast at this one adapter while still using the
    // official metadata normalization rather than reimplementing it.
    if (!this.offers(name)) return;
    this.catalog?.(name, description);
    this.apps?.tools.push({
      name,
      originalName: name,
      serverId: 'station-control',
      _meta: config._meta,
    });
    const callback = withToolSideRefusal(name, unguardedCallback);
    const metadata = stationControlToolMetadata(name);
    return this.disclose(
      name,
      registerAppTool(
        this.server as unknown as Parameters<typeof registerAppTool>[0],
        name,
        {
          description,
          inputSchema: listedForModels(inputSchema),
          ...metadata,
          ...config,
          _meta: { ...metadata._meta, ...config._meta },
          annotations: {
            ...metadata.annotations,
            ...config.annotations,
          },
        } as unknown as Parameters<typeof registerAppTool>[2],
        callback as unknown as Parameters<typeof registerAppTool>[3],
      ),
    );
  }

  resource(
    name: string,
    uri: string,
    resource: {
      uri: string;
      mimeType: 'text/html;profile=mcp-app';
      text: string;
      _meta: {
        ui: { csp: { connectDomains: string[]; resourceDomains: string[] } };
      };
    },
  ) {
    this.apps?.resources.push(resource);
    return registerAppResource(
      this.server as unknown as Parameters<typeof registerAppResource>[0],
      name,
      uri,
      { mimeType: resource.mimeType, _meta: resource._meta },
      async () => ({ contents: [resource] }),
    );
  }
}

/**
 * One definition backs both protocol eras and every transport. The v2 server
 * entry supplies native 2026-07-28 discovery/envelope handling; its serving
 * adapters provide the explicit legacy compatibility boundary.
 */
export function createStationControlMcpServer(): McpServer {
  return createSelectedStationControlMcpServer();
}

export function createSelectedStationControlMcpServer(
  allowedTools?: readonly string[],
  catalog?: (name: string, description: string, shape?: z.ZodRawShape) => void,
  profile: 'station-control' | 'station-knowledge' = 'station-control',
  /** The session credential's assurance; see `StationControlToolRegistry`. */
  listableFor?: StationControlPolicyCaller['assurance'],
  disclosure?: StationControlDisclosure,
  /** See `StationControlToolRegistry`'s `everyOfferedTool`. */
  everyOfferedTool?: boolean,
): McpServer {
  const server = new McpServer(
    {
      name: profile,
      version: '2.0.0',
    },
    {
      capabilities: { tools: disclosure ? { listChanged: true } : {} },
      cacheHints: {
        'server/discover': { ttlMs: 300_000, cacheScope: 'private' },
        'tools/list': {
          ttlMs: disclosure ? 0 : 300_000,
          cacheScope: 'private',
        },
      },
    },
  );
  const registry = new StationControlToolRegistry(
    server,
    catalog,
    allowedTools,
    undefined,
    listableFor,
    disclosure,
    everyOfferedTool,
  );
  if (profile === 'station-knowledge') {
    registerKnowledgeDataTools(registry);
    registry.registerDiscovery();
    return server;
  }
  registerDeviceTools(registry);
  registerAgentTools(registry);
  registerWorkDiscoveryTools(registry);
  registerMilestoneTools(registry);
  registerBoardTools(registry);
  registerPersonalBoardTools(registry);
  registerAppearanceTools(registry);
  registerCatalogTools(registry);
  registerOperationsTools(registry);
  registerScheduleTools(registry);
  registerAutomationProposalTools(registry);
  registerTerminalTools(registry);
  registerPlatformTools(registry);
  registerAssessmentTools(registry);
  registerBasisTools(registry);
  registerSessionInventoryTools(registry);
  registerSessionSearchTools(registry);
  registerSessionTools(registry);
  registerProjectActivityTools(registry);
  registerWalkthroughTools(registry);
  registerWorkClaimTools(registry);
  registerNotifyTools(registry);
  registerWorkloadTools(registry);
  registerHtmlReplyTools(registry);
  // #4470: the Station Assistant's troubleshooting playbook and report draft.
  registerTroubleshootTools(registry);
  registerStorageTools(registry);
  registerDeclarePullRequestTools(registry);
  // Epic #4003: the caller's own Task brief.
  registerTaskBriefTools(registry);
  // #5067: the caller's own Project Library.
  registerProjectLibraryTools(registry);
  // #4003: the caller's own Task summary and records.
  registerTaskMemoryTools(registry);
  // #5065: the caller Session's own Project memory.
  registerProjectMemoryTools(registry);
  registerTaskThreadTools(registry);
  registerReviewGuideTools(registry);
  registry.registerDiscovery();
  return server;
}

export function stationControlToolCatalog() {
  const tools: {
    name: string;
    description: string;
    readOnly: boolean;
    group: string;
    title: string;
  }[] = [];
  createSelectedStationControlMcpServer(undefined, (name, description) => {
    tools.push({
      name,
      description,
      group: stationControlToolMetadata(name)._meta['ai.kontour/tool-group'],
      title: stationControlToolMetadata(name).title,
      readOnly: stationControlToolPolicy(name)?.toolClass === 'read-only',
    });
  });
  return tools;
}

let appCatalog: StationControlAppCatalog | undefined;

/** Static shipped definitions and resource bytes, independent of engine connections. */
export function stationControlAppCatalog(): StationControlAppCatalog {
  if (!appCatalog) {
    const catalog: StationControlAppCatalog = { tools: [], resources: [] };
    const registry = new StationControlToolRegistry(
      new McpServer({ name: 'station-control', version: '2.0.0' }),
      undefined,
      undefined,
      catalog,
    );
    registerBasisTools(registry);
    registerSessionInventoryTools(registry);
    appCatalog = catalog;
  }
  return appCatalog;
}
