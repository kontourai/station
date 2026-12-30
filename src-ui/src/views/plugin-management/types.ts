import type {
  PermissionTier,
  PluginInstallAttribution,
  PluginInstallationReadiness,
  PluginInstallationRevision,
  PluginPreview,
  PluginUpdateRecord,
  RejectedInstalledPluginRecord,
} from '@kontourai/station-contracts/plugin';
import type { PluginRegistryTrust } from '@kontourai/station-contracts/registry-trust';
import type { PluginFilesPutAside } from '@kontourai/station-sdk/client';

export interface ReadyPlugin {
  installationReadiness?: PluginInstallationReadiness;
  /** The server is still activating this plugin; see `InstalledPluginRecord`. */
  activationInFlight?: true;
  /** Station ended while changing this plugin; see `InstalledPluginRecord`. */
  changeInterrupted?: true;
  /** The same, when only a person can say that no other Station is involved. */
  changeUnconfirmed?: string;
  /** The installation this row shows; a removal is bound to it. */
  removalRevision?: string;
  /** Station's data folder, shown with the question about another Station. */
  dataFolder?: string;
  /** An older version Station kept, for a person to decide about. */
  filesPutAside?: PluginFilesPutAside;
  /** Server-persisted registry verification; absent from an older server. */
  registryTrust?: PluginRegistryTrust;
  /** Who installed it, and its scope; absent from an older server. */
  installAttribution?: PluginInstallAttribution;
  retainedOnRemoval?: boolean;
  name: string;
  displayName: string;
  version: string;
  description?: string;
  hasBundle: boolean;
  hasSettings?: boolean;
  /**
   * `name` is optional because `GET /api/plugins` sends `manifest.layout`,
   * which carries only the slug and source — the layout's own display name
   * lives in its layout.json. A server that later fills it in reaches the
   * detail page with no client change (#1536 review M4).
   */
  layout?: {
    slug: string;
    name?: string;
    displayName?: string;
    title?: string;
  };
  /**
   * Panes the manifest declares. `GET /api/plugins` has always sent these;
   * the client dropped them, so an installed plugin's detail page could not
   * say what it had added (#1536 G2).
   */
  workspacePanes?: Array<{
    id: string;
    name: string;
    [field: string]: unknown;
  }>;
  agents?: Array<{ slug: string }>;
  providers?: Array<{ type: string }>;
  /**
   * #5462: what the installed app is, as the server derived it from the
   * manifest and layouts. Untrusted until `parseRegistryAppFacts` reads it;
   * absent from an older server.
   */
  app?: unknown;
  /** Manifest `capabilities`: what the app says it uses from Station. */
  capabilities?: string[];
  providerDetails?: Array<{
    type: string;
    module: string;
    layout: string | null;
    enabled: boolean;
  }>;
  git?: { hash: string; branch: string; remote?: string };
  permissions?: {
    declared: string[];
    granted: string[];
    missing: Array<{
      permission: string;
      tier: PermissionTier;
    }>;
    /**
     * How the recorded grant relates to the code that is installed now
     * (archive#4288). Server-derived — the UI never computes it — and
     * optional only because an older server does not send it.
     */
    contentBinding?: 'none' | 'bound' | 'unverified' | 'changed';
    /** Permissions the binding is withholding, by name. */
    withheld?: string[];
  };
}

/** The two facts Station sends beside the list; see `InstalledPluginRecord`. */
type RejectedPlugin = RejectedInstalledPluginRecord &
  Pick<
    ReadyPlugin,
    'changeUnconfirmed' | 'removalRevision' | 'dataFolder' | 'filesPutAside'
  > & {
    installBlocked?: true;
  };
export type Plugin = ReadyPlugin | RejectedPlugin;

export function isRejectedPlugin(plugin: Plugin): plugin is RejectedPlugin {
  return 'status' in plugin && plugin.status === 'rejected';
}

export interface GitInfo {
  hash: string;
  branch: string;
  remote?: string;
}

export interface PreviewData extends PluginPreview {
  grantRevision?: string;
  registryTrustRevision?: string;
  /** The verified claim and pin this preview bound; absent from an older server. */
  registryTrust?: PluginRegistryTrust;
  installationRevision?: PluginInstallationRevision | null;
  existingDataScope?: boolean;
  /**
   * SHA-256 of the staged source the preview inspected (archive#4288).
   * Carried back into `POST /install` so the server can refuse — before it
   * writes anything — an install whose bytes are not the bytes that were
   * reviewed. Optional only because an older server does not send it; without
   * it the client cannot install, which is the fail-closed direction.
   */
  contentDigest?: string;
  /**
   * `excluded`: the server staged this source without its git metadata (an
   * open install proposal names it, #2719). Sent back with the approval so
   * the install stages the same bytes.
   */
  gitMetadata?: 'excluded';
  /**
   * What installing this source would require, DERIVED by the server from the
   * staged manifest. The UI never computes it; it renders it and sends the
   * answer back.
   */
  permissions?: {
    required: string[];
    autoGranted: string[];
    pendingConsent: Array<{ permission: string; tier: PermissionTier }>;
  };
  dependencies?: Array<{
    id: string;
    source?: string;
    status: string;
    components?: Array<{ type: string; id: string }>;
    git?: GitInfo;
    registryTrust?: PluginRegistryTrust;
    consent?: {
      grantRevision?: string;
      registryTrustRevision?: string;
      contentDigest: string;
      permissions: string[];
      dependencies: string[];
      pendingConsent: Array<{ permission: string; tier: PermissionTier }>;
    };
  }>;
  git?: GitInfo;
}

export type PluginUpdateSummary = PluginUpdateRecord;

export interface PluginMessage {
  type: 'success' | 'warning' | 'error';
  text: string;
  action?: {
    label: string;
    invoke(): void;
  };
}

/** Installed permission truth, never inferred from a pre-install preview. */
export function installedDependencyPermissions(result: unknown):
  | Array<{
      id: string;
      pendingConsent: Array<{ permission: string; tier: PermissionTier }>;
    }>
  | undefined {
  const rows = (result as { permissions?: { dependencies?: unknown } } | null)
    ?.permissions?.dependencies;
  if (!Array.isArray(rows)) return undefined;
  if (
    rows.some(
      (row) =>
        !row ||
        typeof row.id !== 'string' ||
        !Array.isArray(row.pendingConsent) ||
        row.pendingConsent.some(
          (entry: { permission?: unknown; tier?: unknown }) =>
            !entry ||
            typeof entry.permission !== 'string' ||
            !['passive', 'active', 'trusted'].includes(entry.tier as string),
        ),
    )
  )
    return undefined;
  return rows;
}

/**
 * #2323 S4: the installed plugin a "Reinstall from source" preview is
 * compared against. Captured when the person starts the reinstall, from what
 * the server reported about the installation: its version, its current
 * grants and the source digest it recorded at consent.
 */
export interface ReinstallFromSource {
  pluginName: string;
  projectName: string;
  installedVersion: string;
  grantedPermissions: string[];
  /**
   * Current grants of each INSTALLED plugin, by id, so a dependency's
   * requested permissions can be compared with what it holds now. A
   * dependency absent here is not installed: everything it requests is new.
   */
  installedGrants: Record<string, string[]>;
  installedSourceDigest?: string;
}
