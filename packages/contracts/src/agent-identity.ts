/** Clean, persisted identities used by the post-synthetic Agent schema. */

declare const agentIdBrand: unique symbol;
declare const engineConnectionIdBrand: unique symbol;

export type AgentId = string & { readonly [agentIdBrand]: 'AgentId' };
export type EngineConnectionId = string & {
  readonly [engineConnectionIdBrand]: 'EngineConnectionId';
};
/** Canonical identity for an engine implementation. */
export type EngineId = string;

export type AgentIdentity =
  | { kind: 'agent'; id: AgentId }
  | { kind: 'engine-connection'; id: EngineConnectionId };

/**
 * Plugin contributions must provide globally unique clean IDs. IDs are stable
 * names, never synthetic prefixes or opaque UUID replacements.
 */
export const CLEAN_ID_PATTERN = /^[a-z](?:[a-z0-9-]{0,62}[a-z0-9])?$/;
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/**
 * The reserved identity of Station's own default Agent. It is an AGENT id and
 * never an engine-connection id — `ReservedStationIdentityError` below is
 * thrown for any attempt to register an engine connection called this.
 *
 * Exported (station#3662) so the places that have to know "this is Station's
 * own Agent" spell it the same way instead of re-typing the literal: the
 * registry seed, the Station-engine instance registry, and the authored-prompt
 * requirement all key off this one identity.
 */
export const STATION_AGENT_ID = 'station';

/**
 * #4388: what people see the built-in Agent called. Display only: its id
 * stays `station`, and the Station engine keeps the name "Station".
 */
export const STATION_AGENT_DISPLAY_NAME = 'Station Assistant';

/** #4388: the name homes created before the rename stored for it. */
export const LEGACY_STATION_AGENT_NAME = 'Station';

export function isStationAgentIdentity(slug?: string | null): boolean {
  return slug === STATION_AGENT_ID;
}

interface AgentOrigin {
  engineDefault?: boolean;
  provenance?: { origin: string };
}

/** Detection marks an engine row even once the registry has written its file. */
export function isEngineProvenanceAgent(agent: AgentOrigin): boolean {
  return (
    agent.engineDefault === true ||
    agent.provenance?.origin === 'engine-detection'
  );
}

/** An authored agent can share an app’s name or be its execution default. */
export function isDetectedEngineApp(
  agent: AgentOrigin & { slug: string },
): boolean {
  return !isStationAgentIdentity(agent.slug) && isEngineProvenanceAgent(agent);
}

export class ReservedStationIdentityError extends Error {
  readonly code = 'STATION_ID_RESERVED';

  constructor() {
    super(
      "STATION_ID_RESERVED: 'station' is reserved for Station's default Agent.",
    );
  }
}

export function assertCleanIdentity(value: string): void {
  if (!CLEAN_ID_PATTERN.test(value) || UUID_PATTERN.test(value)) {
    throw new Error(
      `Invalid clean identity '${value}'. Use lowercase letters, digits, and hyphens; start with a letter and keep it to 64 characters.`,
    );
  }
}

export function agentId(value: string): AgentId {
  assertCleanIdentity(value);
  return value as AgentId;
}

/**
 * `'<plugin>:<agent>'`: an Agent named together with the installed plugin that
 * contributed it, as plugin authors write it (`'my-plugin:assistant'`). It is
 * a reference, never an identity: the Agent's identity is the clean
 * {@link AgentId} after the colon.
 */
export type QualifiedPluginAgentId = `${string}:${string}`;

export interface PluginAgentReference {
  /** The contributing plugin's name, as the agent catalog's `plugin` field. */
  pluginId: string;
  agentId: AgentId;
}

/**
 * Splits a {@link QualifiedPluginAgentId} into the plugin it names and the
 * clean Agent identity, or `undefined` when either half is not one.
 *
 * It splits at the LAST colon. The Agent half is a clean identity, which can
 * never hold a colon, while a plugin name is only refused path separators; so
 * the last colon is the only unambiguous boundary.
 */
export function parseQualifiedPluginAgentId(
  value: string,
): PluginAgentReference | undefined {
  const boundary = value.lastIndexOf(':');
  if (boundary <= 0) return undefined;
  const pluginId = value.slice(0, boundary);
  const agent = value.slice(boundary + 1);
  if (pluginId.trim() !== pluginId) return undefined;
  if (!CLEAN_ID_PATTERN.test(agent) || UUID_PATTERN.test(agent))
    return undefined;
  return { pluginId, agentId: agent as AgentId };
}

export function engineConnectionId(value: string): EngineConnectionId {
  assertCleanIdentity(value);
  return value as EngineConnectionId;
}

export function engineId(value: string): EngineId {
  assertCleanIdentity(value);
  return value as EngineId;
}

export function parseEngineId(value: unknown): EngineId | undefined {
  if (typeof value !== 'string') return undefined;
  try {
    return engineId(value);
  } catch {
    return undefined;
  }
}

export function parseEngineConnectionId(
  value: unknown,
): EngineConnectionId | undefined {
  if (typeof value !== 'string') return undefined;
  try {
    return engineConnectionId(value);
  } catch {
    return undefined;
  }
}
