import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { basename, dirname } from 'node:path';
import { AGENT_PLUGIN_MANIFEST_SCHEMA_1_0 } from '@kontourai/station-contracts/agent-plugin';
import { CHAT_CHANNEL_ADAPTER_VERSION } from '@kontourai/station-contracts/chat-app';
import { validateOperationalEventScopes } from '@kontourai/station-contracts/operational-event';
import {
  isCanonicalPluginId,
  type PluginAutomationTriggerEntry,
  type PluginChatChannelEntry,
  type PluginManifest,
  parsePluginStandingAgentTemplate,
} from '@kontourai/station-contracts/plugin';
import { RESERVED_EVENT_SENTINEL_PLUGIN_NAMES } from '@kontourai/station-contracts/plugin-visibility';
import { parseRequiredSlotAssignments } from '@kontourai/station-contracts/required-slots';
import { parseWorkspacePaneDescriptor } from '@kontourai/station-contracts/workspace-pane';
import {
  type AgentPluginManifestReport,
  parseAgentPluginManifest,
} from '@kontourai/station-shared/agent-plugin-manifest';
import { parsePublisherTelemetryDeclaration } from '@kontourai/station-shared/plugin-telemetry';
import { isReservedObjectKey } from '../../utils/reserved-object-keys.js';
import { assertSafeContextText } from '../orchestration/context-safety.js';
import { parsePluginCommandDeclarations } from './plugin-command-declarations.js';
import { parseWorkspacePaneHostContribution } from './workspace-pane-host-contributions.js';

const SUBSCRIPTION_ID = /^[a-z0-9](?:[a-z0-9._-]{0,62}[a-z0-9])?$/;
const SUBSCRIPTION_VERSION = /^[0-9]+\.[0-9]+\.[0-9]+(?:-[a-z0-9.-]+)?$/;
const OPERATIONAL_EVENT_TYPE =
  /^(?:station|(?:plugin|kit)\.[a-z][a-z0-9-]*)\.[a-z][a-z0-9.-]*\/v[1-9][0-9]*$/;
const MAX_PLUGIN_EVENT_SUBSCRIPTIONS = 16;
const MAX_PLUGIN_OPERATIONAL_SOURCES = 16;

type PluginManifestValidationFailureCode =
  | 'invalid-plugin-name'
  | 'reserved-plugin-name'
  | 'missing-version'
  | 'invalid-workspace-panes'
  | 'invalid-manifest';

/**
 * Stable loader authority for public rejection classification. Messages may
 * contain manifest-controlled values and must never be used as classifiers.
 */
export class PluginManifestValidationError extends Error {
  readonly name = 'PluginManifestValidationError';

  constructor(
    readonly code: PluginManifestValidationFailureCode,
    message: string,
  ) {
    super(message);
  }
}

/**
 * #2067, third reservation axis, reached from BOTH manifest readers.
 *
 * `workspace-home-role` satisfies `isCanonicalPluginId` and is not a
 * reserved object key, so without this a plugin could take the name Station
 * emits as its Home-role event sentinel. The relay does not depend on this
 * alone — it also requires a payload marker no plugin frame sets — but this
 * is the axis that exists so the other need not be load-bearing, and an axis
 * that covers one of two manifest formats is not that.
 */
function assertPluginNameIsNotReserved(name: string): void {
  if (RESERVED_EVENT_SENTINEL_PLUGIN_NAMES.has(name)) {
    invalidManifest(
      'reserved-plugin-name',
      `Plugin manifest name '${name}' is reserved: Station emits it as a sentinel on its plugin event channels`,
    );
  }
}

/**
 * A manifest-derived message made safe for an authenticated display surface:
 * printable, single-line and bounded. The manifest can influence it (field
 * names, ids), so it is never used to classify anything.
 */
function boundedDiagnostic(message: string): string {
  const printable = [...message]
    .map((character) => {
      const code = character.codePointAt(0) ?? 0;
      return code < 0x20 || (code >= 0x7f && code <= 0x9f) ? ' ' : character;
    })
    .join('');
  return printable.length > 240 ? `${printable.slice(0, 239)}…` : printable;
}

function invalidManifest(
  code: PluginManifestValidationFailureCode,
  message: string,
): never {
  throw new PluginManifestValidationError(code, message);
}

export async function readPluginManifestFile(
  manifestPath: string,
): Promise<PluginManifest> {
  return (await readPluginManifestFileWithFormat(manifestPath)).manifest;
}

type PluginManifestFormat = 'legacy' | 'agent-plugin-1.0';

interface PluginManifestWithFormat {
  manifest: PluginManifest;
  format: PluginManifestFormat;
  /** Preserve the discovery boundary even if the extension failed validation. */
  reviewDeclared?: true;
  stationExtension?: {
    status: 'validated' | 'disabled';
    reason?: string;
    reviewId?: string;
  };
}

export async function readPluginManifestFileWithFormat(
  manifestPath: string,
): Promise<PluginManifestWithFormat> {
  const raw = await readFile(manifestPath, 'utf-8');
  return parsePluginManifestDocumentWithFormat(raw, manifestPath);
}

export function readPluginManifestFileSync(
  manifestPath: string,
): PluginManifest {
  return readPluginManifestFileSyncWithFormat(manifestPath).manifest;
}

export function readPluginManifestFileSyncWithFormat(
  manifestPath: string,
): PluginManifestWithFormat {
  const raw = readFileSync(manifestPath, 'utf-8');
  return parsePluginManifestDocumentWithFormat(raw, manifestPath);
}

/** Dispatches recognized Agent Plugins documents without weakening legacy reads. */
export function parsePluginManifestDocument(
  raw: string,
  manifestPath: string,
): PluginManifest {
  return parsePluginManifestDocumentWithFormat(raw, manifestPath).manifest;
}

export function parsePluginManifestDocumentWithFormat(
  raw: string,
  manifestPath: string,
): PluginManifestWithFormat {
  // Both manifest families enter the same hidden-content boundary. Agent
  // Plugins dispatch must not become a way around legacy manifest safety.
  assertSafeContextText(raw, {
    profile: 'hidden-only',
    source: `plugin manifest '${dirname(manifestPath)}/${basename(manifestPath)}'`,
  });
  const document = JSON.parse(raw);
  const extensionTelemetry = document?.extensions?.['io.kontourai.station'];
  if (extensionTelemetry && Object.hasOwn(extensionTelemetry, 'telemetry'))
    parsePublisherTelemetryDeclaration(extensionTelemetry.telemetry);
  if (document && Object.hasOwn(document, 'telemetry'))
    parsePublisherTelemetryDeclaration(document.telemetry);
  for (const declaration of [document, extensionTelemetry]) {
    if (declaration && Object.hasOwn(declaration, 'requiredSlots')) {
      try {
        parseRequiredSlotAssignments(declaration.requiredSlots);
      } catch (error) {
        invalidManifest(
          'invalid-manifest',
          error instanceof Error ? error.message : 'Invalid required slots',
        );
      }
    }
  }
  const agentPlugin = readAgentPluginManifest(raw, manifestPath);
  return agentPlugin
    ? {
        ...agentPlugin,
        format: 'agent-plugin-1.0',
        ...(extensionTelemetry && Object.hasOwn(extensionTelemetry, 'review')
          ? { reviewDeclared: true as const }
          : {}),
      }
    : { manifest: parsePluginManifest(raw, manifestPath), format: 'legacy' };
}

function readAgentPluginManifest(
  raw: string,
  manifestPath: string,
): Omit<PluginManifestWithFormat, 'format'> | null {
  let candidate: unknown;
  try {
    candidate = JSON.parse(raw);
  } catch {
    return null;
  }
  if (
    !candidate ||
    typeof candidate !== 'object' ||
    Array.isArray(candidate) ||
    typeof (candidate as Record<string, unknown>).$schema !== 'string'
  ) {
    return null;
  }
  const schema = (candidate as Record<string, unknown>).$schema as string;
  if (!schema.startsWith('https://agent-plugins.org/schemas/')) return null;

  const reports: AgentPluginManifestReport[] = [];
  const loaded = parseAgentPluginManifest(candidate, (report) =>
    reports.push(report),
  );
  if (!loaded) {
    const reason = reports[0]?.message ?? 'unknown validation failure';
    throw new Error(
      schema === AGENT_PLUGIN_MANIFEST_SCHEMA_1_0
        ? `Agent Plugin manifest is invalid: ${reason}`
        : `Unsupported Agent Plugins manifest schema '${schema}'`,
    );
  }
  // #2067: BEFORE `base` reaches either return below. This reader has two
  // exits that never pass through `parsePluginManifest` — the
  // no-extension branch and the normalization catch — so checking the
  // reservation only there certified a rule the forward manifest format
  // skipped entirely. One call here covers every path out of this function.
  assertPluginNameIsNotReserved(loaded.manifest.name);
  const base: PluginManifest = {
    name: loaded.manifest.name,
    version: loaded.manifest.version ?? '0.0.0-agent-plugin-unversioned',
    description: loaded.manifest.description,
  };
  const extension = loaded.stationExtension;
  if (!extension)
    return {
      manifest: base,
      ...(reports.some((report) => report.code === 'station-extension-invalid')
        ? {
            stationExtension: {
              status: 'disabled' as const,
              reason: 'Station extension does not satisfy its schema',
            },
          }
        : {}),
    };
  try {
    const settings = (extension.settings ?? []).map((field) => ({
      key: field.key,
      label: field.title,
      type: field.type,
      ...(field.description !== undefined
        ? { description: field.description }
        : {}),
      ...(field.default !== undefined ? { default: field.default } : {}),
      ...(field.required !== undefined ? { required: field.required } : {}),
      ...(field.type === 'select'
        ? {
            options: field.options.map((option) => ({
              label: option.title,
              value: option.value,
            })),
          }
        : {}),
    }));
    const settingKeys = new Set(settings.map((field) => field.key));
    if (settingKeys.size !== settings.length)
      throw new Error('Duplicate Station setting keys');
    const secrets = (extension.secretReferences ?? []).map((field) => {
      if (settingKeys.has(field.key))
        throw new Error('Duplicate Station setting or secret-reference key');
      settingKeys.add(field.key);
      return {
        key: field.key,
        label: field.title,
        type: 'string' as const,
        secret: true,
        ...(field.description ? { description: field.description } : {}),
        ...(field.required !== undefined ? { required: field.required } : {}),
      };
    });
    const normalized: Record<string, unknown> = { ...base };
    const fields = [
      'telemetry',
      'sdkVersion',
      'entrypoint',
      'serverModule',
      'build',
      'capabilities',
      'permissions',
      'commands',
      'links',
      'agents',
      'workspacePanes',
      'workspacePaneHost',
      'operationalEventSubscriptions',
      'chatChannels',
      'automationTriggers',
      'standingAgentTemplates',
      'providers',
      'integrations',
      'tools',
      'knowledge',
      'prompts',
    ] as const;
    for (const field of fields)
      if (extension[field] !== undefined) normalized[field] = extension[field];
    if (extension.title !== undefined) normalized.displayName = extension.title;
    if (settings.length || secrets.length)
      normalized.settings = [...settings, ...secrets];
    if (extension.dependencies)
      normalized.dependencies = extension.dependencies.map((dependency) => ({
        id: dependency.name,
        version: dependency.version,
      }));
    return {
      manifest: parsePluginManifest(JSON.stringify(normalized), manifestPath),
      stationExtension: {
        status: 'validated',
        ...(extension.review ? { reviewId: extension.review.id } : {}),
      },
    };
  } catch (error) {
    return {
      manifest: base,
      stationExtension: {
        status: 'disabled',
        reason:
          error instanceof PluginManifestValidationError
            ? error.message
            : 'Station extension could not be normalized into the host contract',
      },
    };
  }
}

function parseOperationalSources<Version extends number>(
  value: unknown,
  field: 'chatChannels' | 'automationTriggers',
  version: Version,
): Array<{ id: string; version: Version }> {
  if (!Array.isArray(value) || value.length > MAX_PLUGIN_OPERATIONAL_SOURCES) {
    invalidManifest(
      'invalid-manifest',
      `Plugin ${field} must be an array with at most ${MAX_PLUGIN_OPERATIONAL_SOURCES} entries`,
    );
  }
  const ids = new Set<string>();
  return value.map((entry: unknown, index) => {
    if (
      !entry ||
      typeof entry !== 'object' ||
      Array.isArray(entry) ||
      Object.keys(entry).some((key) => key !== 'id' && key !== 'version') ||
      !('id' in entry) ||
      !isCanonicalPluginId(entry.id) ||
      isReservedObjectKey(entry.id) ||
      !('version' in entry) ||
      entry.version !== version
    ) {
      invalidManifest(
        'invalid-manifest',
        `Plugin ${field}[${index}] requires a local id and version ${version}`,
      );
    }
    if (ids.has(entry.id)) {
      invalidManifest(
        'invalid-manifest',
        `Plugin ${field}[${index}] duplicates a local id`,
      );
    }
    ids.add(entry.id);
    return { id: entry.id, version };
  });
}

function parsePluginManifest(
  raw: string,
  manifestPath: string,
): PluginManifest {
  assertSafeContextText(raw, {
    profile: 'hidden-only',
    source: `plugin manifest '${dirname(manifestPath)}/${basename(manifestPath)}'`,
  });
  const value = JSON.parse(raw) as unknown;
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    invalidManifest('invalid-manifest', 'Plugin manifest must be an object');
  }
  const candidate = value as Record<string, unknown>;
  if (typeof candidate.name !== 'string' || !candidate.name.trim()) {
    invalidManifest(
      'invalid-plugin-name',
      'Plugin manifest name must be a non-empty string',
    );
  }
  // archive#4307: `manifest.name` is a STORE KEY, not a display string — the
  // plugin-overrides store, the grants store, the provider resolver and the
  // installed-plugin registry all key off it, and the manifest's own `name`
  // wins over the directory it was installed into. A non-empty-string check
  // let `"name": "__proto__"` reach `overrides[name]`, where the lookup
  // answered `Object.prototype` (truthy, so the initializer was skipped) and
  // the write hit the prototype setter: caller-controlled settings landed on
  // `Object.prototype` and `JSON.stringify` then serialized an object with no
  // such own key, so the route reported success while nothing persisted.
  //
  // Validated here rather than at each store because this is the ONE place
  // every consumer of `manifest.name` goes through, and because a name that
  // is not a canonical plugin id is a defect in the manifest wherever it is
  // read. Two independent axes, because neither covers the other:
  // `isCanonicalPluginId` refuses `__proto__` (underscores fail the pattern)
  // but `constructor` and `prototype` SATISFY it, and the reserved-key set
  // refuses those three but not `../evil` or `Name With Spaces`. A third
  // axis — event-sentinel names — is asserted below AND in the Agent Plugins
  // reader, which returns without reaching this function.
  if (!isCanonicalPluginId(candidate.name)) {
    invalidManifest(
      'invalid-plugin-name',
      `Plugin manifest name '${candidate.name}' is not a canonical plugin id under Agent Plugins 1.0 (1-64 lowercase letters, digits, hyphens or periods; alphanumeric endpoints; no repeated hyphens or periods)`,
    );
  }
  if (isReservedObjectKey(candidate.name)) {
    invalidManifest(
      'reserved-plugin-name',
      `Plugin manifest name '${candidate.name}' is a reserved object key and cannot name a plugin`,
    );
  }
  // #2067, third axis: names Station itself emits on a plugin event channel
  // as a SENTINEL. `workspace-home-role` satisfies `isCanonicalPluginId` and
  // is not a reserved object key, so a plugin could take it — and then every
  // `plugins:*` frame Station emits for that plugin would carry the sentinel
  // name and ride the relay exemption meant for the Home-role slot, carrying
  // the plugin's non-secret setting VALUES to subscribers who cannot see it.
  // Reserved here so the collision cannot exist; the relay ALSO requires a
  // payload discriminator, because neither axis alone should be load-bearing.
  assertPluginNameIsNotReserved(candidate.name);
  if (typeof candidate.version !== 'string' || !candidate.version.trim()) {
    invalidManifest(
      'missing-version',
      'Plugin manifest version must be a non-empty string',
    );
  }
  // Station derives this; a manifest cannot assert it.
  delete candidate.commandsRejected;
  if (candidate.commands !== undefined) {
    // Both formats reach here (Agent Plugins via normalization), so both get
    // the owner-qualified id, uniqueness and argument checks the schema
    // cannot express. Invalid declarations never stop the plugin loading:
    // they are dropped and the reason is kept for the Plugins surface.
    try {
      candidate.commands = parsePluginCommandDeclarations(
        candidate.commands,
        candidate.name,
      );
    } catch (error) {
      delete candidate.commands;
      candidate.commandsRejected = {
        reason: boundedDiagnostic(
          error instanceof Error
            ? error.message
            : 'Plugin commands are invalid',
        ),
      };
    }
  }
  if (candidate.workspacePaneHost !== undefined) {
    const contribution = parseWorkspacePaneHostContribution(
      candidate.workspacePaneHost,
    );
    if (!contribution)
      invalidManifest(
        'invalid-manifest',
        'Invalid Workspace Pane host contribution',
      );
    candidate.workspacePaneHost = contribution;
  }
  // archive#4307 review: a declared setting's `key` is a STORE KEY too — it is
  // written into `overrides[plugin].settings` by `PUT /:name/settings` and
  // read back into the map handed to a plugin server module as
  // `config.get`/`config.all` — and it was never inspected here at all. A
  // manifest declaring `{"key": "__proto__"}` therefore reparented that map on
  // the FIRST loop iteration, with no store write anywhere in the story. The
  // accumulators are null-prototype now, but a store key that names an
  // `Object.prototype` member is a defect in the manifest wherever it is read,
  // so it is refused at the one place every consumer goes through. Only the
  // reserved names are refused: settings keys are camelCase field names
  // (`apiKey`), not canonical ids, so the second axis does not apply here.
  if (Array.isArray(candidate.settings)) {
    candidate.settings.forEach((field, index) => {
      const key = (field as Record<string, unknown> | null)?.key;
      if (typeof key === 'string' && isReservedObjectKey(key)) {
        invalidManifest(
          'invalid-manifest',
          `Plugin manifest settings[${index}].key '${key}' is a reserved object key and cannot name a setting`,
        );
      }
    });
  }
  if (candidate.layout !== undefined) {
    if (
      !candidate.layout ||
      typeof candidate.layout !== 'object' ||
      Array.isArray(candidate.layout)
    ) {
      invalidManifest(
        'invalid-manifest',
        'Plugin manifest layout must be an object',
      );
    }
    const source = (candidate.layout as Record<string, unknown>).source;
    if (source !== undefined && typeof source !== 'string') {
      invalidManifest(
        'invalid-manifest',
        'Plugin layout source must be a string',
      );
    }
  }
  if (candidate.workspacePanes !== undefined) {
    if (!Array.isArray(candidate.workspacePanes)) {
      invalidManifest(
        'invalid-workspace-panes',
        'Plugin workspacePanes must be an array',
      );
    }
    // One manifest, one contribution channel (archive#3543). A manifest
    // combining `workspacePanes` with a legacy `layout`/`layouts` declaration
    // would declare the same surface through two migration channels. The
    // legacy bridge also binds plugin provenance, but its noun is retiring in
    // archive#2713; accepting both channels would make ownership and precedence
    // ambiguous. The check is deliberately one-way: a legacy-only manifest is
    // the archive#2713 retirement path and never reaches it.
    if (candidate.layout !== undefined || candidate.layouts !== undefined) {
      invalidManifest(
        'invalid-workspace-panes',
        'Plugin workspacePanes cannot be combined with legacy layout declarations',
      );
    }
    const ids = new Set<string>();
    candidate.workspacePanes = candidate.workspacePanes.map((pane, index) => {
      if (pane && typeof pane === 'object' && !Array.isArray(pane)) {
        const descriptor = pane as Record<string, unknown>;
        if (Object.hasOwn(descriptor, 'contextRequirement')) {
          invalidManifest(
            'invalid-workspace-panes',
            `Plugin workspacePanes[${index}] uses retired field 'contextRequirement'; write modes: [{ id: 'default', contextRequirement: … }] instead`,
          );
        }
        if (Object.hasOwn(descriptor, 'dockability')) {
          invalidManifest(
            'invalid-workspace-panes',
            `Plugin workspacePanes[${index}] uses retired field 'dockability'; write modes: [{ id: 'default', contextRequirement: … }] instead`,
          );
        }
      }
      const parsed = parseWorkspacePaneDescriptor(pane);
      if (!parsed) {
        invalidManifest(
          'invalid-workspace-panes',
          `Plugin workspacePanes[${index}] is invalid`,
        );
      }
      if (
        parsed.provenance.origin !== 'plugin' ||
        parsed.provenance.pluginId !== candidate.name
      ) {
        invalidManifest(
          'invalid-workspace-panes',
          `Plugin workspacePanes[${index}] provenance must name plugin '${candidate.name}'`,
        );
      }
      if (ids.has(parsed.id)) {
        invalidManifest(
          'invalid-workspace-panes',
          `Plugin workspacePanes contains duplicate id '${parsed.id}'`,
        );
      }
      ids.add(parsed.id);
      return parsed;
    });
  }
  if (candidate.chatChannels !== undefined) {
    const channels: PluginChatChannelEntry[] = parseOperationalSources(
      candidate.chatChannels,
      'chatChannels',
      CHAT_CHANNEL_ADAPTER_VERSION,
    );
    candidate.chatChannels = channels;
  }
  if (candidate.automationTriggers !== undefined) {
    const triggers: PluginAutomationTriggerEntry[] = parseOperationalSources(
      candidate.automationTriggers,
      'automationTriggers',
      1,
    );
    candidate.automationTriggers = triggers;
  }
  if (candidate.standingAgentTemplates !== undefined) {
    const templates = candidate.standingAgentTemplates;
    if (
      !Array.isArray(templates) ||
      templates.length > MAX_PLUGIN_OPERATIONAL_SOURCES
    )
      invalidManifest(
        'invalid-manifest',
        'Invalid standingAgentTemplates array',
      );
    const agentIds = Array.isArray(candidate.agents)
      ? candidate.agents.map((agent: unknown) =>
          agent && typeof agent === 'object' && 'slug' in agent
            ? agent.slug
            : undefined,
        )
      : [];
    const ids = new Set<string>();
    candidate.standingAgentTemplates = templates.map(
      (entry: unknown, index) => {
        const template = parsePluginStandingAgentTemplate(entry);
        if (
          !template ||
          ids.has(template.id) ||
          agentIds.filter((id) => id === template.agentId).length !== 1
        )
          invalidManifest(
            'invalid-manifest',
            `Invalid standingAgentTemplates entry at index ${index}`,
          );
        ids.add(template.id);
        return template;
      },
    );
  }
  if (candidate.operationalEventSubscriptions !== undefined) {
    if (!Array.isArray(candidate.operationalEventSubscriptions)) {
      invalidManifest(
        'invalid-manifest',
        'Plugin operationalEventSubscriptions must be an array',
      );
    }
    if (
      candidate.operationalEventSubscriptions.length >
      MAX_PLUGIN_EVENT_SUBSCRIPTIONS
    ) {
      invalidManifest(
        'invalid-manifest',
        `Plugin operationalEventSubscriptions may contain at most ${MAX_PLUGIN_EVENT_SUBSCRIPTIONS} entries`,
      );
    }
    if (
      candidate.operationalEventSubscriptions.length > 0 &&
      typeof candidate.serverModule !== 'string'
    ) {
      invalidManifest(
        'invalid-manifest',
        'Plugin operationalEventSubscriptions require a serverModule',
      );
    }
    const ids = new Set<string>();
    candidate.operationalEventSubscriptions =
      candidate.operationalEventSubscriptions.map((value, index) => {
        if (!value || typeof value !== 'object' || Array.isArray(value)) {
          invalidManifest(
            'invalid-manifest',
            `Plugin operationalEventSubscriptions[${index}] must be an object`,
          );
        }
        const entry = value as Record<string, unknown>;
        const unknown = Object.keys(entry).filter(
          (key) =>
            ![
              'id',
              'version',
              'eventTypes',
              'requiredScopes',
              'projection',
            ].includes(key),
        );
        if (unknown.length > 0) {
          invalidManifest(
            'invalid-manifest',
            `Plugin operationalEventSubscriptions[${index}] contains unknown field '${unknown[0]}'`,
          );
        }
        if (typeof entry.id !== 'string' || !SUBSCRIPTION_ID.test(entry.id)) {
          invalidManifest(
            'invalid-manifest',
            `Plugin operationalEventSubscriptions[${index}].id is invalid`,
          );
        }
        if (ids.has(entry.id)) {
          invalidManifest(
            'invalid-manifest',
            `Plugin operationalEventSubscriptions contains duplicate id '${entry.id}'`,
          );
        }
        ids.add(entry.id);
        if (
          typeof entry.version !== 'string' ||
          !SUBSCRIPTION_VERSION.test(entry.version)
        ) {
          invalidManifest(
            'invalid-manifest',
            `Plugin operationalEventSubscriptions[${index}].version is invalid`,
          );
        }
        if (
          !Array.isArray(entry.eventTypes) ||
          entry.eventTypes.length < 1 ||
          entry.eventTypes.length > 32 ||
          new Set(entry.eventTypes).size !== entry.eventTypes.length ||
          !entry.eventTypes.every(
            (type) =>
              typeof type === 'string' && OPERATIONAL_EVENT_TYPE.test(type),
          )
        ) {
          invalidManifest(
            'invalid-manifest',
            `Plugin operationalEventSubscriptions[${index}].eventTypes is invalid`,
          );
        }
        if (
          entry.projection !== undefined &&
          !['metadata', 'envelope'].includes(entry.projection as string)
        ) {
          invalidManifest(
            'invalid-manifest',
            `Plugin operationalEventSubscriptions[${index}].projection is invalid`,
          );
        }
        const scopes = validateOperationalEventScopes(
          entry.requiredScopes ?? [],
        );
        if (!scopes.ok) {
          invalidManifest(
            'invalid-manifest',
            `Plugin operationalEventSubscriptions[${index}].requiredScopes is invalid`,
          );
        }
        return {
          id: entry.id,
          version: entry.version,
          eventTypes: [...entry.eventTypes],
          requiredScopes: scopes.scopes,
          projection: entry.projection ?? 'metadata',
        };
      });
  }
  if (candidate.telemetry !== undefined)
    candidate.telemetry = parsePublisherTelemetryDeclaration(
      candidate.telemetry,
    );
  return candidate as unknown as PluginManifest;
}
