import type {
  InstallResult,
  RegistrySource,
} from '@kontourai/station-contracts/catalog';
import type { LayoutCatalogItem } from '@kontourai/station-contracts/distribution';
import type { LayoutComponentRef } from '@kontourai/station-contracts/layout';
import {
  type PluginInstallResult,
  readPluginLifecycleResponse,
} from '@kontourai/station-contracts/plugin';
import { _getApiBase } from '../api';
import { unlessDeadline } from '../client/request-deadline';
import type {
  IntegrationInventory,
  IntegrationViewModel,
  RegistryCatalogTab,
} from './catalog';

type CatalogResponse<T> = {
  success: boolean;
  data?: T;
  error?: string;
  message?: string;
};

/**
 * The portable Kit endpoint is intentionally projection-only. These are
 * Station's client-side transport types, rather than imports of a server
 * service, so the SDK remains usable by any Station client.
 */
export interface KitStandardView {
  id: string;
  kind: 'standard-view';
  projection: string;
  schemaRef: string;
  readOnly: true;
}

export interface KitExperience {
  status: string;
  diagnostics: Array<{ code: string; message: string }>;
  standardViews: KitStandardView[];
  mcpComponent?: Extract<LayoutComponentRef, { kind: 'mcp-tool-ui' }>;
  provenance?: Record<string, unknown>;
}

export interface KitRegistryEntry {
  contributionRef: string;
  lifecycle: 'installed' | 'disabled' | 'uninstalled';
  incarnation: number;
  experience: KitExperience;
}

export interface KitLayoutProjection {
  component?: Extract<LayoutComponentRef, { kind: 'mcp-tool-ui' }>;
  standardViews: KitStandardView[];
}

async function fetchCatalogResponse<T>(
  path: string,
  init?: RequestInit,
): Promise<CatalogResponse<T>> {
  const apiBase = await _getApiBase();
  const response = await authenticatedFetch(`${apiBase}${path}`, init);
  return (await response.json()) as CatalogResponse<T>;
}

export async function requestCatalog<T>(
  path: string,
  init?: RequestInit,
  fallbackError?: string,
): Promise<T> {
  const result = await fetchCatalogResponse<T>(path, init);
  if (!result.success) {
    throw new Error(
      apiErrorMessage(result, fallbackError ?? 'The catalog request failed.'),
    );
  }
  return result.data as T;
}

export async function fetchRegistryItems<T>(
  tab: RegistryCatalogTab,
  installed: boolean,
): Promise<T[]> {
  const suffix = installed ? '/installed' : '';
  const result = await fetchCatalogResponse<T[]>(
    `/api/registry/${tab}${suffix}`,
  );
  if (!result.success) {
    throw new Error(
      apiErrorMessage(result, `Failed to fetch ${tab} registry items`),
    );
  }
  return (result.data || []) as T[];
}

/** Lists host-discovered Kit contributions without executing or installing one. */
export async function fetchKitRegistry(): Promise<KitRegistryEntry[]> {
  return requestCatalog<KitRegistryEntry[]>(
    '/api/registry/kits',
    undefined,
    'Failed to fetch Kit registry items',
  );
}

/** Resolves the read-only layout projection for an already discovered Kit. */
export async function fetchKitLayout(
  contributionRef: string,
): Promise<KitLayoutProjection> {
  return requestCatalog<KitLayoutProjection>(
    `/api/registry/kits/${encodeURIComponent(contributionRef)}/layout`,
    undefined,
    'Could not load this Kit’s layout view',
  );
}

/**
 * The Integrations view's reads and writes. A refusal throws the SDK's
 * `StationHttpError` (via `readEnvelopeOrThrow`, #2708) with the observed
 * status, the envelope `code` and its validation `details`, so the view shows
 * the server's reason instead of "Validation failed" or a schema key.
 */
export async function requestIntegration<T>(
  path: string,
  init?: RequestInit,
): Promise<T> {
  const apiBase = await _getApiBase();
  const response = await authenticatedFetch(
    `${apiBase}/integrations${path}`,
    init,
  );
  return (await readEnvelopeOrThrow<T>(response)) as T;
}

export async function fetchIntegrationInventory(): Promise<IntegrationInventory> {
  const apiBase = await _getApiBase();
  const response = await authenticatedFetch(`${apiBase}/integrations`);
  const copy = response.clone();
  const servers = (await readEnvelopeOrThrow<IntegrationViewModel[]>(
    response,
  )) as IntegrationViewModel[];
  const envelope = (await copy.json().catch(unlessDeadline(() => null))) as {
    inventory?: unknown;
  } | null;
  const gaps = envelope?.inventory as
    | { unreadable?: unknown; complete?: unknown }
    | undefined;
  return {
    servers,
    ...(Array.isArray(gaps?.unreadable) && typeof gaps.complete === 'boolean'
      ? {
          gaps: {
            unreadable: gaps.unreadable.filter(
              (id): id is string => typeof id === 'string',
            ),
            complete: gaps.complete,
          },
        }
      : {}),
  };
}

export async function requestRegistryIntegrationAction({
  id,
  action,
}: {
  id: string;
  action: 'install' | 'uninstall';
}): Promise<InstallResult> {
  return requestRegistryCatalogAction('integrations', { id, action });
}

export async function requestRegistryCatalogAction<
  T extends RegistryCatalogTab,
>(
  tab: T,
  {
    id,
    action,
    consent,
    skip,
    reviewedMarkdownDigest,
  }: {
    id: string;
    action: 'install' | 'uninstall';
    /**
     * Operator pre-install decision for an entry that resolves as a plugin
     * (station#4288); the server ignores it for plain agent installs and
     * refuses a code-contributing plugin without it.
     */
    consent?: {
      grantRevision?: string;
      registryTrustRevision?: string;
      permissions: string[];
      contentDigest: string;
      dependencies: string[];
      dependencyApprovals?: Array<{
        id: string;
        grantRevision?: string;
        registryTrustRevision?: string;
        permissions: string[];
        contentDigest: string;
        dependencies: string[];
      }>;
    };
    /** Preview conflict components to skip, as `type:id` keys. */
    skip?: string[];
    reviewedMarkdownDigest?: string;
  },
): Promise<T extends 'plugins' ? PluginInstallResult : InstallResult> {
  const apiBase = await _getApiBase();
  const response =
    action === 'install'
      ? await authenticatedFetch(`${apiBase}/api/registry/${tab}/install`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            id,
            ...(consent ? { consent } : {}),
            ...(skip ? { skip } : {}),
            ...(reviewedMarkdownDigest ? { reviewedMarkdownDigest } : {}),
          }),
        })
      : await authenticatedFetch(
          `${apiBase}/api/registry/${tab}/${encodeURIComponent(id)}`,
          { method: 'DELETE' },
        );
  const result = (await response.json()) as InstallResult & {
    error?: string;
    message?: string;
  };
  // A plugin install's or uninstall's designed saved `202` is accepted, as
  // in `requestPluginRegistryInstallAction`.
  const accepted =
    tab === 'plugins'
      ? readPluginLifecycleResponse(response.status, result).state !== 'refused'
      : result.success;
  if (!accepted) {
    throw new Error(
      apiErrorMessage(result, result.message || `${action} failed`),
    );
  }
  return result as T extends 'plugins' ? PluginInstallResult : InstallResult;
}

export async function requestRegistryLayoutAction({
  id,
  action,
}: {
  id: string;
  action: 'install' | 'remove' | 'enable' | 'disable';
}): Promise<LayoutCatalogItem> {
  const encodedId = encodeURIComponent(id);
  const path =
    action === 'remove'
      ? `/api/registry/layouts/${encodedId}`
      : `/api/registry/layouts/${encodedId}/${action}`;
  return requestCatalog<LayoutCatalogItem>(
    path,
    action === 'remove' ? { method: 'DELETE' } : { method: 'POST' },
    `Layout ${action} failed`,
  );
}

import { apiErrorMessage } from '../api-core';
import {
  type ApiRequestScope,
  authenticatedFetch,
  getJson,
  mutateJson,
  readEnvelopeOrThrow,
} from '../client/http';

export async function requestIntegrationAccount<T>(
  path: string,
  scope: ApiRequestScope | undefined,
  method = 'GET',
  body?: Record<string, unknown>,
): Promise<T> {
  if (!scope)
    return requestIntegration(path, {
      method,
      ...(body
        ? {
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
          }
        : {}),
    });
  const url = `${scope.apiBase}/integrations${path}`;
  const response =
    method === 'GET'
      ? await getJson(url, { requestScope: scope })
      : await mutateJson(url, method, { requestScope: scope }, body);
  return (await readEnvelopeOrThrow<T>(response)) as T;
}

export interface RegistrySourceAction {
  action: 'add' | 'enable' | 'disable' | 'remove' | 'refresh';
  id?: string;
  /**
   * A source to add: a location and, for a repository, an optional ref. The
   * server detects what it provides from its content.
   */
  source?: {
    location: string;
    ref?: string;
    /** A label; the server derives one from the location when absent. */
    displayName?: string;
    /**
     * @deprecated Ignored: the kinds come from the source's content. Still
     * accepted, and used only to read a local path that does not exist yet.
     */
    adapter?: 'manifest' | 'directory' | 'github';
  };
}

export function fetchRegistrySources(): Promise<RegistrySource[]> {
  return requestCatalog('/api/registry/sources');
}

export function requestRegistrySourceAction(
  input: RegistrySourceAction,
): Promise<RegistrySource | undefined> {
  const path =
    input.action === 'add'
      ? '/api/registry/sources'
      : `/api/registry/sources/${encodeURIComponent(input.id ?? '')}${input.action === 'refresh' ? '/refresh' : ''}`;
  return requestCatalog(path, {
    method:
      input.action === 'remove'
        ? 'DELETE'
        : input.action === 'enable' || input.action === 'disable'
          ? 'PATCH'
          : 'POST',
    headers: { 'Content-Type': 'application/json' },
    body:
      input.action === 'add'
        ? JSON.stringify(input.source)
        : input.action === 'enable' || input.action === 'disable'
          ? JSON.stringify({ enabled: input.action === 'enable' })
          : undefined,
  });
}

export function fetchRegistrySkillContent(id: string): Promise<string> {
  return requestCatalog(
    `/api/registry/skills/${encodeURIComponent(id)}/content`,
  );
}

export function fetchRegistrySkillReview(
  id: string,
): Promise<{ markdown: string; digest: string }> {
  return requestCatalog(
    `/api/registry/skills/${encodeURIComponent(id)}/content?review=1`,
  );
}
