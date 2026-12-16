/**
 * #5996: a person's engine and model choice for a plugin-contributed Agent.
 *
 * A plugin update replaces `<home>/agents/<slug>/` whole, so a choice saved
 * into the plugin's `agent.json` would be lost on the next update. Like the
 * approval overrides beside it (`agent-approval-overrides.ts`), the choice is
 * kept OUTSIDE the plugin-owned directory, in a Station-owned file at the home
 * root that no plugin install or update writes:
 *
 *   <home>/plugin-agent-overrides.json
 *   { "version": 1, "agents": { "<slug>": {
 *       "plugin": "<name>",
 *       "execution": { "agentConnectionId": "claude", "modelId": "…" },
 *       "model": "…" } } }
 *
 * Field ownership follows the KiroCrew precedent: the plugin author owns the
 * prompt, tools, MCP servers and the rest of the definition; the person owns
 * which engine and model run it. `execution` records the person's whole
 * engine selection ({@link ENGINE_SELECTION_FIELDS}) as one choice, because a
 * model id or credential profile only means something on the engine it was
 * picked for: a field absent from a recorded selection is one the person
 * cleared. `model` is recorded on its own.
 *
 * An entry applies only while the Agent is still owned by the SAME plugin it
 * was recorded for, so another plugin later contributing that slug does not
 * inherit it. Applied at the read seam (`loadAgentConfig`,
 * `capturePluginAgentInvocation`), so the plugin's own `agent.json` keeps the
 * author's values and an update can change them underneath an Agent the
 * person never configured.
 */
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import type {
  AgentExecutionConfig,
  AgentSpec,
} from '@kontourai/station-contracts/agent';
import { withEffectiveAgentApprovalMode } from './agent-approval-overrides.js';
import { pluginAgentOwner } from './plugin-agent-ownership.js';

const OVERRIDES_FILE = 'plugin-agent-overrides.json';

/** The `execution` fields that together say which engine and model run. */
export const ENGINE_SELECTION_FIELDS = [
  'agentConnectionId',
  'modelConnectionId',
  'modelId',
  'runtimeOptions',
  'modelOptions',
  'credentialProfileRef',
] as const satisfies readonly (keyof AgentExecutionConfig)[];

export type EngineSelection = Pick<
  AgentExecutionConfig,
  (typeof ENGINE_SELECTION_FIELDS)[number]
>;

interface OverrideEntry {
  plugin: string;
  execution?: EngineSelection;
  model?: string;
}

interface OverridesDocument {
  version: 1;
  agents: Record<string, OverrideEntry>;
}

function overridesPath(projectHomeDir: string): string {
  return join(projectHomeDir, OVERRIDES_FILE);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function readOverrides(projectHomeDir: string): OverridesDocument {
  const path = overridesPath(projectHomeDir);
  if (!existsSync(path)) return { version: 1, agents: {} };
  // A corrupt file is an error, not "no override": reading it as absent would
  // silently move the person's Agent back onto the plugin's engine.
  const parsed: unknown = JSON.parse(readFileSync(path, 'utf-8'));
  const stored =
    isRecord(parsed) && isRecord(parsed.agents) ? parsed.agents : {};
  const agents: Record<string, OverrideEntry> = {};
  for (const [slug, entry] of Object.entries(stored)) {
    if (!isRecord(entry) || typeof entry.plugin !== 'string') continue;
    const { execution, model } = entry;
    if (execution !== undefined && !isRecord(execution)) continue;
    if (model !== undefined && typeof model !== 'string') continue;
    agents[slug] = {
      plugin: entry.plugin,
      ...(execution ? { execution: engineSelectionOf(execution) } : {}),
      ...(model !== undefined ? { model } : {}),
    };
  }
  return { version: 1, agents };
}

function writeOverrides(
  projectHomeDir: string,
  document: OverridesDocument,
): void {
  const path = overridesPath(projectHomeDir);
  mkdirSync(dirname(path), { recursive: true });
  const temporary = `${path}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(temporary, JSON.stringify(document, null, 2), {
    encoding: 'utf-8',
    mode: 0o600,
  });
  renameSync(temporary, path);
}

/** The engine selection fields `execution` sets, and nothing else. */
export function engineSelectionOf(
  execution: AgentExecutionConfig | Record<string, unknown> | null | undefined,
): EngineSelection {
  const selection: Record<string, unknown> = {};
  const source: Record<string, unknown> = { ...(execution ?? {}) };
  for (const field of ENGINE_SELECTION_FIELDS) {
    const value = source[field];
    if (value === undefined || value === null || value === '') continue;
    if (isRecord(value) && Object.keys(value).length === 0) continue;
    selection[field] = value;
  }
  return selection as EngineSelection;
}

export function sameEngineSelection(
  left: EngineSelection,
  right: EngineSelection,
): boolean {
  return ENGINE_SELECTION_FIELDS.every(
    (field) => JSON.stringify(left[field]) === JSON.stringify(right[field]),
  );
}

/**
 * `spec` with the person's recorded engine selection and model applied, when
 * the Agent is plugin-owned and the entry was recorded for its plugin.
 */
function withPluginAgentEngineOverride(
  projectHomeDir: string,
  slug: string,
  spec: AgentSpec,
): AgentSpec {
  const plugin = pluginAgentOwner(join(projectHomeDir, 'agents', slug));
  if (!plugin) return spec;
  const entry = readOverrides(projectHomeDir).agents[slug];
  if (!entry || entry.plugin !== plugin) return spec;
  let next = spec;
  if (entry.execution) {
    const execution: Record<string, unknown> = { ...(spec.execution ?? {}) };
    for (const field of ENGINE_SELECTION_FIELDS) delete execution[field];
    Object.assign(execution, engineSelectionOf(entry.execution));
    const { execution: _authored, ...rest } = next;
    next =
      Object.keys(execution).length > 0
        ? { ...rest, execution: execution as AgentExecutionConfig }
        : (rest as AgentSpec);
  }
  if (entry.model !== undefined) next = { ...next, model: entry.model };
  return next;
}

/**
 * Every operator override of a plugin-owned Agent applied: the approval
 * posture and tool grants (`agent-approval-overrides.ts`) and the engine and
 * model choice. The read seam all Agent readers go through.
 */
export function withPluginAgentOperatorOverrides(
  projectHomeDir: string,
  slug: string,
  spec: AgentSpec,
): AgentSpec {
  return withPluginAgentEngineOverride(
    projectHomeDir,
    slug,
    withEffectiveAgentApprovalMode(projectHomeDir, slug, spec),
  );
}

/** Whether an engine choice is recorded for this Agent under `plugin`. */
export function hasPluginAgentEngineOverride(
  projectHomeDir: string,
  slug: string,
  plugin: string,
): boolean {
  const entry = readOverrides(projectHomeDir).agents[slug];
  return entry?.plugin === plugin && entry.execution !== undefined;
}

/**
 * Record the person's choice for a plugin-owned Agent owned by `plugin`. A
 * field left `undefined` keeps what the entry already records for that
 * plugin. The caller holds the Agent identity lock.
 */
export function writePluginAgentEngineOverride(
  projectHomeDir: string,
  slug: string,
  plugin: string,
  choice: { execution?: EngineSelection; model?: string },
): void {
  const document = readOverrides(projectHomeDir);
  const previous = document.agents[slug];
  document.agents[slug] = {
    ...(previous?.plugin === plugin ? previous : {}),
    plugin,
    ...(choice.execution
      ? { execution: engineSelectionOf(choice.execution) }
      : {}),
    ...(choice.model !== undefined ? { model: choice.model } : {}),
  };
  writeOverrides(projectHomeDir, document);
}
