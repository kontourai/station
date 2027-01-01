import type { PublisherTelemetryDeclaration } from './plugin-telemetry.js';
import type { SkillExperienceContributionV1 } from './skill-experience.js';
import type { WorkspacePaneHostContributionV1 } from './workspace-pane-host-contribution.js';

/** Published Agent Plugins portable manifest schema supported by Station v1. */
export const AGENT_PLUGIN_MANIFEST_SCHEMA_1_0 =
  'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json' as const;

/** Matching portable MCP configuration schema. */
export const AGENT_PLUGIN_MCP_SCHEMA_1_0 =
  'https://agent-plugins.org/schemas/1.0.0/mcp.schema.json' as const;

/** Station-owned Agent Plugins extension namespace and directory name. */
export const STATION_AGENT_PLUGIN_EXTENSION_ID =
  'io.kontourai.station' as const;

/**
 * Agent Plugins 1.0 name grammar: 1-64 lowercase ASCII letters, digits,
 * hyphens, or periods; alphanumeric endpoints; no repeated `--` or `..`.
 */
export const AGENT_PLUGIN_NAME_PATTERN =
  /^(?!.*(?:--|\.\.))[a-z0-9](?:[a-z0-9.-]{0,62}[a-z0-9])?$/;

export function isAgentPluginName(value: unknown): value is string {
  return typeof value === 'string' && AGENT_PLUGIN_NAME_PATTERN.test(value);
}

export interface AgentPluginAuthor {
  name?: string;
  email?: string;
  url?: string;
}

export interface AgentPluginExtensionsV1 {
  [namespace: string]: object | undefined;
  [STATION_AGENT_PLUGIN_EXTENSION_ID]?: StationAgentPluginExtensionV1;
}

/** Closed portable Agent Plugins 1.0 manifest shape. */
export interface AgentPluginManifestV1 {
  $schema: typeof AGENT_PLUGIN_MANIFEST_SCHEMA_1_0;
  name: string;
  version?: string;
  description?: string;
  author?: AgentPluginAuthor;
  homepage?: string;
  repository?: string;
  license?: string;
  keywords?: string[];
  /** Unknown namespaces stay opaque; only Station's namespace is interpreted. */
  extensions?: AgentPluginExtensionsV1;
}

interface StationPluginSettingBaseV1 {
  key: string;
  title: string;
  description?: string;
  required?: boolean;
}

export type StationPluginSettingV1 =
  | (StationPluginSettingBaseV1 & { type: 'string'; default?: string })
  | (StationPluginSettingBaseV1 & { type: 'number'; default?: number })
  | (StationPluginSettingBaseV1 & { type: 'boolean'; default?: boolean })
  | {
      key: string;
      title: string;
      type: 'select';
      description?: string;
      default?: string;
      required?: boolean;
      options: Array<{ title: string; value: string }>;
    };

/** A requested secret slot. Values remain in Station's secret authority. */
export interface StationPluginSecretReferenceV1 {
  key: string;
  title: string;
  description?: string;
  required?: boolean;
}

export type PluginCommandIcon =
  | 'agent'
  | 'chat'
  | 'command'
  | 'plugin'
  | 'project'
  | 'search';

export type PluginCommandRequirement =
  | 'active-chat'
  | 'plugin-server'
  | 'project'
  | 'session'
  | 'task';

interface PluginCommandArgumentBase {
  label: string;
  required?: boolean;
}

export type PluginCommandArgument =
  | (PluginCommandArgumentBase & { kind: 'text' })
  | (PluginCommandArgumentBase & {
      kind: 'url';
      allowedHosts: string[];
    })
  | (PluginCommandArgumentBase & {
      kind: 'project' | 'task' | 'session' | 'file' | 'registry-item';
    });

export type PluginCommandIntent =
  | { kind: 'navigate'; surfaceId: string }
  | {
      kind: 'seed-composer';
      text: string;
      argumentMode?: 'append' | 'replace';
    }
  | {
      kind: 'invoke-declared-plugin-operation';
      operationId: string;
      argumentMode?: 'body';
    };

/** Versioned inert row; all execution remains Station-owned and authorized. */
export interface PluginCommandContribution {
  version: '1.0';
  id: string;
  title: string;
  subtitle?: string;
  icon?: PluginCommandIcon;
  keywords?: string[];
  requires?: PluginCommandRequirement[];
  argument?: PluginCommandArgument;
  intent: PluginCommandIntent;
}

/** Null omits the role. Inherit keeps the local Agent's policy, [] selects no Skills. */
export type ReviewRoleV1 = null | 'inherit' | string[];

export interface ReviewDefaultsV1 {
  order: 'downstream-impact' | 'oldest-first';
  coordinator: ReviewRoleV1;
  reviewer: ReviewRoleV1;
  /** An optional existing destination. Null keeps the review in chat. */
  view: { version: '1.0'; descriptorId: string } | null;
  routine: 'daily' | 'weekly' | null;
}

/** Inert author choices. The enclosing package owns publisher attribution and version. */
export interface PluginReviewV1 {
  version: '1.0';
  id: string;
  question: string;
  /** Author-reported revisions used to make this copy. Never a publisher or installation credential. */
  lineage?: Array<{ name: string; version: string; packageDigest: string }>;
  skills: Array<{ name: string; requires?: string[] }>;
  defaults: ReviewDefaultsV1;
  setup?: Partial<
    Record<
      'project' | 'coordinator' | 'reviewer' | 'order' | 'view' | 'routine',
      string
    >
  >;
}

/** Recipient-only. The digest pins the review and every bundled Skill together. */
export interface ReviewBindingV1 {
  version: '1.0';
  packageDigest: string;
  project: string;
  agents: { coordinator?: string; reviewer?: string };
  overrides: Partial<ReviewDefaultsV1>;
}

/** Generic candidate fields that could move to a future portable revision. */
export interface StationPluginGenericOverlayV1 {
  permissions?: string[];
  settings?: StationPluginSettingV1[];
  secretReferences?: StationPluginSecretReferenceV1[];
  dependencies?: Array<{ name: string; version: string }>;
}

/**
 * Station's v1 client extension. Host-only declarations intentionally remain
 * opaque here where an existing owning contract performs stricter parsing.
 */
export interface StationAgentPluginExtensionV1
  extends StationPluginGenericOverlayV1 {
  schemaVersion: '1.0';
  telemetry?: PublisherTelemetryDeclaration;
  title?: string;
  sdkVersion?: string;
  entrypoint?: string;
  serverModule?: string;
  build?: string;
  capabilities?: string[];
  commands?: PluginCommandContribution[];
  experiences?: SkillExperienceContributionV1[];
  review?: PluginReviewV1;
  links?: unknown;
  agents?: unknown[];
  workspacePanes?: unknown[];
  workspacePaneHost?: WorkspacePaneHostContributionV1;
  operationalEventSubscriptions?: unknown[];
  chatChannels?: unknown[];
  automationTriggers?: unknown[];
  standingAgentTemplates?: unknown[];
  providers?: unknown[];
  integrations?: unknown;
  tools?: unknown;
  knowledge?: unknown;
  prompts?: unknown;
}
