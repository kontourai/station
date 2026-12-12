import { z } from 'zod';
import {
  createSelectedStationControlMcpServer,
  type StationControlToolRegistry,
} from '../../tools/station-control-mcp-server.js';
import { jsonToolResult } from '../../tools/station-control-shared.js';
import type { OutsideAgentCaller } from './mcp-dispatch.js';

const label = z.string().min(1).max(256);
const agent = z.object({ slug: label, name: label });
const projections = {
  list_agents: agent,
  get_agent: agent,
  list_models: z.object({ modelId: label, modelName: label.optional() }),
  list_skills: z.object({ name: label }),
  list_registry_skills: z.object({ id: label }),
  list_registry_integrations: z.object({ id: label }),
};
type CatalogName = keyof typeof projections;

// The source owns audience and plugin visibility. It must supply public
// metadata only, with an explicit stable scope, never a slug-derived default.
type Entry<T> = {
  scope: OutsideAgentCaller['projectScope'];
  metadata: T;
};
export type OutsidePublicCatalog = {
  [K in Exclude<CatalogName, 'get_agent'>]: (
    caller: OutsideAgentCaller,
  ) => Promise<readonly Entry<z.input<(typeof projections)[K]>>[]>;
};

function definitions() {
  const tools = new Map<
    CatalogName,
    { description: string; shape: z.ZodRawShape }
  >();
  // Reuse the shipped input contracts. Never dispatch a Session callback
  // (those use the internal API). A changed selector requires a new review.
  createSelectedStationControlMcpServer(
    Object.keys(projections),
    (name, description, shape) => {
      if (!Object.hasOwn(projections, name) || !shape) return;
      if (Object.keys(shape).join(',') !== (name === 'get_agent' ? 'slug' : ''))
        return;
      tools.set(name as CatalogName, { description, shape });
    },
    'station-control',
    'bearer-exposed',
  );
  return tools;
}
let shared: ReturnType<typeof definitions> | undefined;

export function registerOutsideCatalog(
  registry: Pick<StationControlToolRegistry, 'tool'>,
  catalog: Set<string>,
  source: OutsidePublicCatalog,
  caller: (name: string) => OutsideAgentCaller,
) {
  shared ??= definitions();
  for (const [name, { description, shape }] of shared) {
    catalog.add(name);
    registry.tool(name, description, shape, async (args) => {
      const actor = caller(name);
      try {
        const rows =
          await source[name === 'get_agent' ? 'list_agents' : name](actor);
        const scope = caller(name).projectScope;
        const data = [];
        for (const row of rows) {
          if (row.scope.kind !== scope.kind) continue;
          if (
            row.scope.kind === 'project' &&
            (scope.kind !== 'project' ||
              row.scope.projectId !== scope.projectId)
          )
            continue;
          const item = projections[name].parse(row.metadata);
          if (name === 'get_agent') {
            if ('slug' in item && item.slug === args.slug)
              return jsonToolResult({ success: true, data: item });
          } else {
            data.push(item);
          }
        }
        return name === 'get_agent'
          ? jsonToolResult({ success: false, error: 'Agent not found' })
          : jsonToolResult({ success: true, data });
      } catch {
        return jsonToolResult({ success: false, error: 'Catalog unavailable' });
      }
    });
  }
}
