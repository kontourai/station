import { createHash, randomBytes } from 'node:crypto';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
} from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { agentId } from '@kontourai/station-contracts/agent-identity';
import {
  type DistributionItemPolicy,
  type DistributionLifecycleOverride,
  type DistributionLifecycleOverrides,
  type DistributionProfile,
  type DistributionProfileSelection,
  type DistributionRegistrySource,
  LAYOUT_CATALOG_ITEM_ID_PATTERN,
  type LayoutCatalogItem,
  MINIMAL_DISTRIBUTION_PROFILE,
  type ResolvedCatalogLayout,
  STANDARD_DISTRIBUTION_PROFILE,
} from '@kontourai/station-contracts/distribution';
import {
  type AvailableProjectLayout,
  assertNoRetiredLayoutKeys,
  BUILTIN_PROJECT_LAYOUTS,
  builtinLayoutPresentationDeclaration,
  type LayoutCatalogContribution,
  parseLayoutWorkspaceBinding,
} from '@kontourai/station-contracts/layout';
import {
  isCanonicalPluginId,
  type PluginInstallationReadiness,
  type PluginManifest,
} from '@kontourai/station-contracts/plugin';
import {
  assertRequiredSlotDefaultMutable,
  parseRequiredSlotAssignments,
} from '@kontourai/station-contracts/required-slots';
import type { WorkspacePaneDescriptor } from '@kontourai/station-contracts/workspace-pane';
import { writeJsonDurably } from '@kontourai/station-shared/durable-json-file';
import { createLogger } from '../../utils/logger.js';
import { parsePluginLayoutDeclaration } from '../layouts/layout-presentation-declaration.js';
import type { PackageMcpAdmissionJournal } from './package-mcp-admission.js';
import {
  listPluginCatalogIdentities,
  readPluginCatalogInstallation,
  readPluginCatalogInstallationAsync,
} from './plugin-catalog-installation.js';

const logger = createLogger({ name: 'distribution-profile-service' });

const SAFE_ID = /^[a-z0-9][a-z0-9-]{0,62}$/;
const LIFECYCLE_FILE = ['config', 'distribution-lifecycle.json'] as const;
/**
 * How many times each catalog item's lifecycle override changed, kept in the
 * override document itself as a top-level `revisions` member — `{ epoch,
 * items }` — so one atomic write carries an override and its revision. An
 * older server's parser checks only `version` and `items` and ignores it; an
 * older server's write drops it, and the next change then starts a new epoch.
 */
type LifecycleRevisions =
  | {
      readonly state: 'ok';
      readonly epoch: string;
      readonly items: Record<string, number>;
    }
  | { readonly state: 'absent' }
  | { readonly state: 'invalid' };
const BUILTIN_LAYOUT_CONTRIBUTION_VERSION = '1.0.0';

interface PluginLayoutEntry {
  item: LayoutCatalogItem;
  definition: ResolvedCatalogLayout['definition'];
  pluginName: string;
}

interface ParsedPluginLayout {
  installationReady?: boolean;
  installationReadiness?: PluginInstallationReadiness;
  /** The installation identity (`installationIdentity`). */
  installation: string;
  manifest: PluginManifest;
  definition: ResolvedCatalogLayout['definition'];
}

/**
 * Which installation of a plugin this is: the admission journal's
 * incarnation, which every install — a reinstall of the same version
 * included — mints anew; without a journal, the package's content digest.
 */
function installationIdentity(catalog: {
  artifact: { generation?: string; digest: string };
}): string {
  return catalog.artifact.generation ?? `digest:${catalog.artifact.digest}`;
}

export interface InstalledPluginWorkspacePaneContribution {
  id: string;
  pluginName: string;
  enabled: boolean;
  installationReadiness?: PluginInstallationReadiness;
  descriptor: WorkspacePaneDescriptor;
  /**
   * Exact catalog contribution snapshot for occurrence issuance. The renderer
   * check treats this on-disk installation record and the descriptor claim as
   * a consistency check, failing closed if they diverge through tampering,
   * manual relocation, or a corrupted inventory. The supported installer
   * derives both names from `manifest.name`, so this is not independently
   * controlled identity or an execution-trust boundary; installed bundles are
   * already trusted code. An installer-assigned identity is a separate design
   * decision if attribution needs stronger provenance.
   */
  contribution: LayoutCatalogContribution;
}

function pluginPaneContributionId(
  pluginName: string,
  descriptorId: string,
): string {
  const suffix = createHash('sha256')
    .update(descriptorId)
    .digest('hex')
    .slice(0, 12);
  return `plugin:${pluginName}:pane-${suffix}`;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function isContainedPath(root: string, candidate: string): boolean {
  const rel = relative(root, candidate);
  return (
    rel === '' ||
    (!isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${sep}`))
  );
}

function isSafeRelativeFilePath(value: string): boolean {
  return (
    !isAbsolute(value) &&
    !value.split(/[\\/]+/).some((segment) => segment === '' || segment === '..')
  );
}

function readContainedRegularFile(pluginDir: string, source: string): string {
  if (!isSafeRelativeFilePath(source)) {
    throw new Error('Plugin file source must be a safe relative path');
  }
  const candidate = resolve(pluginDir, source);
  const status = lstatSync(candidate);
  if (!status.isFile()) {
    throw new Error('Plugin file must be a regular file');
  }
  const realCandidate = realpathSync(candidate);
  if (!isContainedPath(pluginDir, realCandidate)) {
    throw new Error('Plugin file escapes the plugin directory');
  }
  return readFileSync(realCandidate, 'utf-8');
}

function readContainedRegularJson(pluginDir: string, source: string): unknown {
  return JSON.parse(readContainedRegularFile(pluginDir, source)) as unknown;
}

function parseLayoutDefinition(
  value: unknown,
  manifest: PluginManifest,
  pluginName: string,
): ResolvedCatalogLayout['definition'] {
  if (!isPlainObject(value)) {
    throw new Error('Plugin layout must be an object');
  }
  const manifestSlug = manifest.layout?.slug;
  const slug =
    typeof value.slug === 'string'
      ? value.slug
      : typeof manifestSlug === 'string'
        ? manifestSlug
        : '';
  if (!SAFE_ID.test(slug)) throw new Error('Plugin layout slug is invalid');
  // Before reading anything: a layout still on a retired key must fail by
  // name. Reading `globalSkills` off a layout that declares `globalPrompts`
  // yields `undefined`, and the profile then resolves cleanly with every
  // global action gone (review M1).
  assertNoRetiredLayoutKeys(value, `Plugin '${pluginName}' layout`);
  // The layout contract fields (#2995), refused by name when unknown or when
  // a drill-in is not one of this layout's own panes. A refusal leaves the
  // plugin's layout out of the catalog, as any other invalid definition is.
  const declaration = parsePluginLayoutDeclaration(value, pluginName, slug);
  return {
    ...declaration,
    name:
      typeof value.name === 'string'
        ? value.name
        : typeof manifest.displayName === 'string'
          ? manifest.displayName
          : pluginName,
    slug,
    icon: typeof value.icon === 'string' ? value.icon : undefined,
    description:
      typeof value.description === 'string'
        ? value.description
        : typeof manifest.description === 'string'
          ? manifest.description
          : undefined,
    // A layout that declares no `type` is a custom composition of its own
    // tabs, the same default the manual create route applies
    // (`routes/projects/projects.ts`). It is not 'chat': that word is the key
    // of the full-viewport Chat placement, and the app suspends its ambient
    // regions for a layout that renders it (#1446).
    type: typeof value.type === 'string' ? value.type : 'custom',
    workspaceBinding: parseLayoutWorkspaceBinding(value.workspaceBinding),
    tabs: Array.isArray(value.tabs) ? (value.tabs as any[]) : [],
    globalSkills: Array.isArray(value.globalSkills)
      ? (value.globalSkills as any[])
      : undefined,
    defaultAgent:
      typeof value.defaultAgent === 'string'
        ? agentId(value.defaultAgent)
        : undefined,
    availableAgents: Array.isArray(value.availableAgents)
      ? (value.availableAgents as string[]).map(agentId)
      : undefined,
    requiredProviders: Array.isArray(value.requiredProviders)
      ? (value.requiredProviders as string[])
      : undefined,
  };
}

function readPluginManifestFile(
  projectHomeDir: string,
  pluginName: string,
  journal?: PackageMcpAdmissionJournal,
): {
  manifest: PluginManifest;
  pluginDir: string;
  installation: string;
  installationReady: boolean;
  installationReadiness: PluginInstallationReadiness;
} {
  const catalog = readPluginCatalogInstallation(
    join(projectHomeDir, 'plugins'),
    pluginName,
    journal,
  );
  if (!catalog) throw new Error('Plugin installation is unavailable');
  return {
    manifest: catalog.manifest,
    pluginDir: catalog.packageRoot,
    installation: installationIdentity(catalog),
    installationReady: catalog.readiness.state === 'ready',
    installationReadiness: catalog.readiness,
  };
}

function readPluginLayoutFiles(
  observed: ReturnType<typeof readPluginManifestFile>,
  pluginName: string,
): ParsedPluginLayout {
  const {
    manifest,
    pluginDir,
    installation,
    installationReady,
    installationReadiness,
  } = observed;
  const layoutSource = manifest.layout?.source || 'layout.json';
  const layout = readContainedRegularJson(pluginDir, layoutSource);
  return {
    manifest,
    installation,
    installationReady,
    installationReadiness,
    definition: parseLayoutDefinition(layout, manifest, pluginName),
  };
}

function logInvalidPlugin(pluginName: string, error: unknown): void {
  logger.debug('Failed to read installed plugin layout', {
    plugin: pluginName,
    error,
  });
}

function cloneProfile(profile: DistributionProfile): DistributionProfile {
  return {
    ...profile,
    ...(profile.review && { review: { ...profile.review } }),
    registrySources: profile.registrySources.map((source) => ({ ...source })),
    itemPolicies: Object.fromEntries(
      Object.entries(profile.itemPolicies ?? {}).map(([id, policy]) => [
        id,
        { ...policy },
      ]),
    ),
  };
}

function assertSafeId(value: string, label: string): void {
  if (!SAFE_ID.test(value)) {
    throw new Error(`${label} must be a lowercase, path-safe identifier`);
  }
}

function assertPluginName(value: string): void {
  if (!isCanonicalPluginId(value)) {
    throw new Error('Plugin name must satisfy Agent Plugins identity rules');
  }
}

function assertSafeCatalogId(value: string): void {
  if (!LAYOUT_CATALOG_ITEM_ID_PATTERN.test(value)) {
    throw new Error(`Invalid layout catalog item id: ${value || '(empty)'}`);
  }
}

function assertSource(source: DistributionRegistrySource): void {
  assertSafeId(source.id, 'Registry source id');
  if (source.kind === 'builtin') {
    if (source.source)
      throw new Error('Built-in registry sources cannot set source');
    return;
  }
  if (!source.source) {
    throw new Error(`Registry source '${source.id}' requires source`);
  }
  if (source.kind === 'local') {
    if (
      isAbsolute(source.source) ||
      source.source
        .split(/[\\/]+/)
        .some((segment) => segment === '..' || !segment)
    ) {
      throw new Error(
        `Local registry source '${source.id}' must be a safe relative path`,
      );
    }
    return;
  }
  let url: URL;
  try {
    url = new URL(source.source);
  } catch {
    throw new Error(
      `Remote registry source '${source.id}' must be a valid URL`,
    );
  }
  if (
    !['https:', 'http:'].includes(url.protocol) ||
    url.username ||
    url.password
  ) {
    throw new Error(
      `Remote registry source '${source.id}' must use http(s) without credentials`,
    );
  }
}

/** Resolve and validate a profile without causing network or plugin side effects. */
export function resolveDistributionProfile(
  selection: DistributionProfileSelection | undefined,
): DistributionProfile {
  const profile = cloneProfile(
    selection === undefined || selection === 'standard'
      ? STANDARD_DISTRIBUTION_PROFILE
      : selection === 'minimal'
        ? MINIMAL_DISTRIBUTION_PROFILE
        : selection,
  );
  if (Object.hasOwn(profile, 'requiredSlots')) {
    profile.requiredSlots = parseRequiredSlotAssignments(profile.requiredSlots);
  }
  assertSafeId(profile.id, 'Distribution profile id');
  const sourceIds = new Set<string>();
  for (const source of profile.registrySources) {
    assertSource(source);
    if (sourceIds.has(source.id)) {
      throw new Error(`Duplicate registry source id: ${source.id}`);
    }
    sourceIds.add(source.id);
  }
  for (const [itemId, policy] of Object.entries(profile.itemPolicies ?? {})) {
    assertSafeCatalogId(itemId);
    if (policy?.enabled === false)
      assertRequiredSlotDefaultMutable(itemId, 'disable');
    if (policy?.preinstalled === false)
      assertRequiredSlotDefaultMutable(itemId, 'uninstall');
    if (!policy || typeof policy !== 'object') {
      throw new Error(`Layout policy '${itemId}' must be an object`);
    }
    for (const value of Object.values(policy)) {
      if (value !== undefined && typeof value !== 'boolean') {
        throw new Error(`Layout policy '${itemId}' values must be boolean`);
      }
    }
  }
  return profile;
}

/**
 * Owns the distribution policy projection and only explicit user lifecycle
 * overrides. It deliberately does not fetch a remote registry or execute a
 * plugin while listing catalog entries.
 */
export class DistributionProfileService {
  readonly profile: DistributionProfile;
  private catalogManifests?: Map<
    string,
    ReturnType<typeof readPluginManifestFile> | Error
  >;
  /** A snapshot's one read of the lifecycle revisions. */
  private catalogRevisions?: LifecycleRevisions;

  /** Inert request snapshot. Each package is observed once, with no cross-request cache. */
  async captureCatalog(): Promise<DistributionCatalogReadView> {
    const snapshot = new DistributionProfileService(
      this.projectHomeDir,
      this.profile,
      this.journal,
    );
    const manifests = new Map<
      string,
      ReturnType<typeof readPluginManifestFile> | Error
    >();
    const pluginsDir = join(this.projectHomeDir, 'plugins');
    for (const name of listPluginCatalogIdentities(pluginsDir, this.journal)) {
      if (!isCanonicalPluginId(name) || !this.pluginIsAllowed(name)) continue;
      try {
        const catalog = await readPluginCatalogInstallationAsync(
          pluginsDir,
          name,
          this.journal,
        );
        if (!catalog) throw new Error('Plugin installation is unavailable');
        manifests.set(name, {
          manifest: catalog.manifest,
          pluginDir: catalog.packageRoot,
          installation: installationIdentity(catalog),
          installationReady: catalog.readiness.state === 'ready',
          installationReadiness: catalog.readiness,
        });
      } catch (error) {
        manifests.set(
          name,
          error instanceof Error
            ? error
            : new Error('Plugin installation is unavailable'),
        );
      }
    }
    snapshot.catalogManifests = manifests;
    snapshot.catalogRevisions = this.readRevisions();
    // Expose only inert readers. Applying layouts or authorizing execution must
    // use the live service and its fresh installation observation.
    return {
      listLayouts: () => snapshot.listLayouts(),
      listPluginWorkspacePaneContributions: () =>
        snapshot.listPluginWorkspacePaneContributions(),
      resolveForCatalog: (id) => snapshot.resolveForCatalog(id),
    };
  }

  private readManifest(
    pluginName: string,
  ): ReturnType<typeof readPluginManifestFile> {
    if (!this.catalogManifests)
      return readPluginManifestFile(
        this.projectHomeDir,
        pluginName,
        this.journal,
      );
    const observed = this.catalogManifests.get(pluginName);
    if (!observed || observed instanceof Error)
      throw observed ?? new Error('Plugin installation is unavailable');
    return observed;
  }

  constructor(
    private readonly projectHomeDir: string,
    selection?: DistributionProfileSelection,
    private readonly journal?: PackageMcpAdmissionJournal,
  ) {
    this.profile = resolveDistributionProfile(selection);
  }

  listLayouts(): LayoutCatalogItem[] {
    const builtins = this.hasBuiltinSource()
      ? BUILTIN_PROJECT_LAYOUTS.map((layout) => this.toBuiltinItem(layout))
      : [];
    const plugins = this.listInstalledPluginLayouts();
    return [...builtins, ...plugins]
      .filter((item) => item.visible)
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  listInstalledLayouts(): LayoutCatalogItem[] {
    return this.listLayouts().filter(
      (item) => item.lifecycle.state === 'installed',
    );
  }

  /** Reads inert direct Pane declarations from installed local plugins. */
  listPluginWorkspacePaneContributions(): InstalledPluginWorkspacePaneContribution[] {
    if (
      !this.profile.registrySources.some((source) => source.kind === 'local')
    ) {
      return [];
    }
    const pluginsDir = join(this.projectHomeDir, 'plugins');
    if (!existsSync(pluginsDir)) return [];
    try {
      if (!lstatSync(pluginsDir).isDirectory()) return [];
    } catch {
      return [];
    }
    const result: InstalledPluginWorkspacePaneContribution[] = [];
    for (const name of listPluginCatalogIdentities(pluginsDir, this.journal)) {
      const entry = { name };
      if (!isCanonicalPluginId(name) || !this.pluginIsAllowed(name)) continue;
      try {
        const {
          manifest,
          installation,
          installationReady,
          installationReadiness,
        } = this.readManifest(entry.name);
        for (const descriptor of manifest.workspacePanes ?? []) {
          const id = pluginPaneContributionId(entry.name, descriptor.id);
          const policy = this.policyFor(id);
          const override = this.readOverrides().items[id] ?? {};
          result.push({
            id,
            installationReadiness,
            pluginName: entry.name,
            enabled:
              installationReady && (override.enabled ?? policy.enabled ?? true),
            descriptor,
            contribution: {
              id,
              version: manifest.version,
              lifecycleGeneration: this.lifecycleGeneration(id, installation),
              sourceIdentity: {
                id: entry.name,
                kind: 'local',
                source: `plugins/${entry.name}`,
              },
              provenance: { origin: 'plugin', pluginId: entry.name },
            },
          });
        }
      } catch (error) {
        logInvalidPlugin(entry.name, error);
      }
    }
    return result.sort((a, b) => a.id.localeCompare(b.id));
  }

  getLayout(id: string): LayoutCatalogItem | undefined {
    assertSafeCatalogId(id);
    if (id.startsWith('builtin:')) {
      if (!this.hasBuiltinSource()) return undefined;
      const layout = BUILTIN_PROJECT_LAYOUTS.find(
        (entry) => `builtin:${entry.slug}` === id,
      );
      const item = layout ? this.toBuiltinItem(layout) : undefined;
      return item?.visible ? item : undefined;
    }
    return this.pluginLayoutForId(id)?.item;
  }

  resolveForApply(id: string): ResolvedCatalogLayout {
    const resolved = this.resolveForCatalog(id);
    if (
      resolved.item.lifecycle.state !== 'installed' ||
      !resolved.item.enabled
    ) {
      throw new Error('Layout is not installed and enabled');
    }
    return resolved;
  }

  /**
   * Reads a known installed or disabled layout descriptor without authorizing
   * application, renderer loading, or plugin execution. Callers that mutate a
   * project must use `resolveForApply` instead.
   */
  resolveForCatalog(id: string): ResolvedCatalogLayout {
    assertSafeCatalogId(id);
    const plugin = this.pluginLayoutForId(id);
    const item = id.startsWith('plugin:') ? plugin?.item : this.getLayout(id);
    if (
      !item ||
      (item.lifecycle.state !== 'installed' &&
        item.lifecycle.state !== 'disabled')
    ) {
      throw new Error('Layout is not a known installed contribution');
    }
    if (item.source === 'builtin') {
      const builtin = BUILTIN_PROJECT_LAYOUTS.find(
        (layout) => layout.slug === item.slug,
      );
      return {
        item,
        definition: {
          name: item.name,
          slug: item.slug,
          icon: item.icon,
          description: item.description,
          type: item.type,
          workspaceBinding: builtin?.workspaceBinding,
          ...(builtin ? builtinLayoutPresentationDeclaration(builtin) : {}),
          tabs: [],
        },
      };
    }
    if (!plugin)
      throw new Error('Known plugin layout descriptor is unavailable');
    return {
      item,
      definition: plugin.definition,
      pluginName: plugin.pluginName,
    };
  }

  getPluginManifest(pluginName: string): PluginManifest | undefined {
    assertPluginName(pluginName);
    if (!this.pluginIsAllowed(pluginName)) return undefined;
    try {
      return this.readManifest(pluginName).manifest;
    } catch (error) {
      logInvalidPlugin(pluginName, error);
      return undefined;
    }
  }

  setEnabled(id: string, enabled: boolean): LayoutCatalogItem {
    if (!enabled) assertRequiredSlotDefaultMutable(id, 'disable');
    const item = this.getLayout(id);
    if (!item) throw new Error('Layout not found');
    this.writeOverride(id, { enabled });
    return this.getLayout(id)!;
  }

  /** Installing a built-in records an explicit user choice; no code executes. */
  installBuiltin(id: string): LayoutCatalogItem {
    const item = this.getLayout(id);
    if (item?.source !== 'builtin')
      throw new Error('Built-in layout not found');
    this.writeOverride(id, { installed: true, enabled: true });
    return this.getLayout(id)!;
  }

  /** Built-ins are removed from catalog use through an override, never deleted. */
  removeBuiltin(id: string): LayoutCatalogItem {
    assertRequiredSlotDefaultMutable(id, 'uninstall');
    const item = this.getLayout(id);
    if (item?.source !== 'builtin')
      throw new Error('Built-in layout not found');
    this.writeOverride(id, { installed: false, enabled: false });
    return this.getLayout(id)!;
  }

  private hasBuiltinSource(): boolean {
    return this.profile.registrySources.some(
      (source) => source.kind === 'builtin',
    );
  }

  private policyFor(id: string): DistributionItemPolicy {
    return this.profile.itemPolicies?.[id] ?? {};
  }

  private toBuiltinItem(layout: AvailableProjectLayout): LayoutCatalogItem {
    const id = `builtin:${layout.slug}`;
    const policy = this.policyFor(id);
    const override = this.readOverrides().items[id] ?? {};
    const installed = override.installed ?? policy.preinstalled ?? false;
    const enabled = installed && (override.enabled ?? policy.enabled ?? false);
    const state = !installed
      ? 'installable'
      : enabled
        ? 'installed'
        : 'disabled';
    return {
      ...layout,
      id,
      sourceIdentity: { id: 'builtin', kind: 'builtin' },
      contribution: {
        id,
        version: BUILTIN_LAYOUT_CONTRIBUTION_VERSION,
        sourceIdentity: { id: 'builtin', kind: 'builtin' },
        provenance: { origin: 'builtin' },
      },
      lifecycle: { itemId: id, state, source: 'builtin' },
      visible: policy.visible ?? true,
      installable: !installed,
      enabled,
      policy,
    };
  }

  private listInstalledPluginLayouts(): LayoutCatalogItem[] {
    if (
      !this.profile.registrySources.some((source) => source.kind === 'local')
    ) {
      return [];
    }
    const pluginsDir = join(this.projectHomeDir, 'plugins');
    if (!existsSync(pluginsDir)) return [];
    try {
      if (!lstatSync(pluginsDir).isDirectory()) return [];
    } catch {
      return [];
    }
    const result: LayoutCatalogItem[] = [];
    for (const name of listPluginCatalogIdentities(pluginsDir, this.journal)) {
      const entry = { name };
      if (!isCanonicalPluginId(name) || !this.pluginIsAllowed(name)) continue;
      const plugin = this.readPluginLayout(entry.name);
      if (plugin) result.push(plugin.item);
    }
    return result;
  }

  /** Source policy only. Inclusion never grants permission to load a plugin. */
  pluginIsAllowed(pluginName: string): boolean {
    return this.profile.registrySources.some(
      (source) =>
        source.kind === 'local' &&
        (source.source === 'plugins' ||
          source.source === `plugins/${pluginName}`),
    );
  }

  private readPluginLayout(pluginName: string): PluginLayoutEntry | null {
    assertPluginName(pluginName);
    let parsed: ParsedPluginLayout;
    try {
      parsed = readPluginLayoutFiles(this.readManifest(pluginName), pluginName);
    } catch (error) {
      logInvalidPlugin(pluginName, error);
      return null;
    }
    return this.projectPluginLayout(pluginName, parsed);
  }

  /** Resolve one identity without scanning unrelated installed package bytes. */
  private pluginLayoutForId(id: string): PluginLayoutEntry | null {
    const match = /^plugin:([^:]+):/.exec(id);
    const name = match?.[1];
    if (!name || !isCanonicalPluginId(name) || !this.pluginIsAllowed(name))
      return null;
    const plugin = this.readPluginLayout(name);
    return plugin?.item.visible && plugin.item.id === id ? plugin : null;
  }

  private projectPluginLayout(
    pluginName: string,
    parsed: ParsedPluginLayout,
  ): PluginLayoutEntry {
    const { definition } = parsed;
    const id = `plugin:${pluginName}:${definition.slug}`;
    const policy = this.policyFor(id);
    const override = this.readOverrides().items[id] ?? {};
    const enabled =
      parsed.installationReady !== false &&
      (override.enabled ?? policy.enabled ?? true);
    const visible = policy.visible ?? true;
    const item: LayoutCatalogItem = {
      installationReadiness: parsed.installationReadiness,
      source: 'plugin',
      plugin: pluginName,
      name: definition.name,
      slug: definition.slug,
      icon: definition.icon,
      description: definition.description,
      type: definition.type,
      ...(definition.workspaceBinding === undefined
        ? {}
        : { workspaceBinding: definition.workspaceBinding }),
      ...(definition.primary === undefined
        ? {}
        : { primary: definition.primary }),
      ...(definition.presentation === undefined
        ? {}
        : { presentation: definition.presentation }),
      ...(definition.drillIns === undefined
        ? {}
        : { drillIns: [...definition.drillIns] }),
      id,
      sourceIdentity: {
        id: pluginName,
        kind: 'local',
        source: `plugins/${pluginName}`,
      },
      contribution: {
        id,
        version: parsed.manifest.version,
        lifecycleGeneration: this.lifecycleGeneration(id, parsed.installation),
        sourceIdentity: {
          id: pluginName,
          kind: 'local',
          source: `plugins/${pluginName}`,
        },
        provenance: { origin: 'plugin', pluginId: pluginName },
      },
      lifecycle: {
        itemId: id,
        state: enabled ? 'installed' : 'disabled',
        source: pluginName,
      },
      visible,
      installable: false,
      enabled,
      policy,
      tabCount: definition.tabs.length,
    };
    return { item, definition, pluginName };
  }

  private lifecyclePath(): string {
    return join(this.projectHomeDir, ...LIFECYCLE_FILE);
  }

  /**
   * A plugin contribution's `lifecycleGeneration`: its installation, the
   * epoch the lifecycle history was sealed under, and the item's revision
   * within it. Generations never repeat: an epoch is random, minted once when
   * history is sealed or first changed, and every change counts within it.
   * Where the history cannot be vouched for — no sealed epoch (the document
   * or its revisions were lost, or an older server rewrote it) or revisions
   * that cannot be read — the generation is `null`, which no host admits, and
   * it stays `null` until a new epoch is sealed.
   */
  private lifecycleGeneration(id: string, installation: string): string | null {
    const revisions = this.catalogRevisions ?? this.readRevisions();
    if (revisions.state !== 'ok') return null;
    return `${installation}:${revisions.epoch}.r${revisions.items[id] ?? 0}`.slice(
      0,
      256,
    );
  }

  /**
   * Seal the lifecycle history once, at Station start: an absent `revisions`
   * member gets a new random epoch, so every plugin item reads a generation
   * no earlier history issued. Never during a read, and never over revisions
   * that cannot be read: those stay unsealed (and every plugin generation
   * `null`) until they are repaired. Returns what it found.
   */
  sealLifecycleHistory(): 'sealed' | 'already-sealed' | 'invalid' {
    const revisions = this.readRevisions();
    if (revisions.state === 'ok') return 'already-sealed';
    if (revisions.state === 'invalid') return 'invalid';
    let items: DistributionLifecycleOverrides['items'];
    try {
      items = this.readOverrides().items;
    } catch {
      return 'invalid';
    }
    mkdirSync(join(this.projectHomeDir, 'config'), { recursive: true });
    writeJsonDurably(
      this.lifecyclePath(),
      {
        version: 1,
        items,
        revisions: { epoch: randomBytes(16).toString('hex'), items: {} },
      },
      { trailingNewline: false },
    );
    return 'sealed';
  }

  private readRevisions(): LifecycleRevisions {
    const path = this.lifecyclePath();
    if (!existsSync(path)) return { state: 'absent' };
    let data: unknown;
    try {
      data = JSON.parse(readFileSync(path, 'utf-8'));
    } catch {
      // The document itself is unreadable: `readOverrides` refuses it.
      return { state: 'invalid' };
    }
    if (!isPlainObject(data) || data.revisions === undefined)
      return { state: 'absent' };
    const revisions = data.revisions;
    if (
      !isPlainObject(revisions) ||
      typeof revisions.epoch !== 'string' ||
      !/^[a-f0-9]{32}$/.test(revisions.epoch) ||
      !isPlainObject(revisions.items)
    )
      return { state: 'invalid' };
    const items: Record<string, number> = {};
    for (const [id, value] of Object.entries(revisions.items)) {
      try {
        assertSafeCatalogId(id);
      } catch {
        return { state: 'invalid' };
      }
      if (!Number.isSafeInteger(value) || (value as number) < 1)
        return { state: 'invalid' };
      items[id] = value as number;
    }
    return { state: 'ok', epoch: revisions.epoch, items };
  }

  private readOverrides(): DistributionLifecycleOverrides {
    const path = this.lifecyclePath();
    if (!existsSync(path)) return { version: 1, items: {} };
    try {
      const data = JSON.parse(readFileSync(path, 'utf-8')) as unknown;
      if (
        !isPlainObject(data) ||
        data.version !== 1 ||
        !isPlainObject(data.items)
      ) {
        throw new Error('invalid');
      }
      for (const [id, value] of Object.entries(data.items)) {
        assertSafeCatalogId(id);
        if (!isPlainObject(value)) throw new Error('invalid');
        for (const [key, field] of Object.entries(value)) {
          if (
            (key !== 'installed' && key !== 'enabled') ||
            typeof field !== 'boolean'
          ) {
            throw new Error('invalid');
          }
        }
      }
      return data as unknown as DistributionLifecycleOverrides;
    } catch {
      throw new Error('Distribution lifecycle state is invalid');
    }
  }

  private writeOverride(
    id: string,
    patch: DistributionLifecycleOverride,
  ): void {
    assertSafeCatalogId(id);
    const state = this.readOverrides();
    const before = state.items[id] ?? {};
    // Writing the same value again is no change of lifecycle: nothing to
    // write, and no new generation.
    const changed = (Object.keys(patch) as (keyof typeof patch)[]).some(
      (key) => before[key] !== patch[key],
    );
    if (!changed) return;
    const next = {
      version: 1 as const,
      items: { ...state.items, [id]: { ...before, ...patch } },
      ...this.revisionsAfterChange(id),
    };
    const path = this.lifecyclePath();
    mkdirSync(join(this.projectHomeDir, 'config'), { recursive: true });
    // Same two-space document; the shared durable writer adds the exclusive
    // temporary, the data fsync and the directory fsync.
    writeJsonDurably(path, next, { trailingNewline: false });
  }

  /**
   * The `revisions` member to write with a change to `id`. A plugin item's
   * change is a new generation, written in the same document as the
   * override, so a failed write changes neither and a retry is a change
   * again; history is never reset, and unreadable revisions refuse the
   * change. Other items carry no lifecycle generation: the member is kept
   * exactly as it is stored, or left absent.
   */
  private revisionsAfterChange(id: string): { revisions?: unknown } {
    const revisions = this.readRevisions();
    if (!id.startsWith('plugin:')) {
      if (revisions.state === 'absent') return {};
      const stored = JSON.parse(readFileSync(this.lifecyclePath(), 'utf-8'));
      return { revisions: stored.revisions };
    }
    if (revisions.state === 'invalid')
      throw new Error('Distribution lifecycle revisions are invalid');
    const current = revisions.state === 'ok' ? revisions : null;
    const revision = (current?.items[id] ?? 0) + 1;
    if (!Number.isSafeInteger(revision))
      throw new Error('Distribution lifecycle revision is exhausted');
    return {
      revisions: {
        epoch: current?.epoch ?? randomBytes(16).toString('hex'),
        items: { ...(current?.items ?? {}), [id]: revision },
      },
    };
  }
}

/** Catalog declarations carry no execution or mutation authority. */
export type DistributionCatalogReadView = Pick<
  DistributionProfileService,
  'listLayouts' | 'listPluginWorkspacePaneContributions' | 'resolveForCatalog'
>;
