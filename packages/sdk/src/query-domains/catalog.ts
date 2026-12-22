import type {
  InstallResult,
  RegistryItem,
} from '@kontourai/station-contracts/catalog';
import type { LayoutCatalogItem } from '@kontourai/station-contracts/distribution';
import type { LayoutComponentRef } from '@kontourai/station-contracts/layout';
import type {
  IntegrationTrustReviewDecision,
  ToolDef,
  ToolServerEventPollInput,
  ToolServerEventStreamFrame,
  ToolServerEventStreamInput,
} from '@kontourai/station-contracts/tool';
import type { MoveToolServerArgument } from '@kontourai/station-contracts/tool-server-arguments';
import type { ApiRequestScope } from '../client/http';
import {
  type MutationOptions,
  type QueryConfig,
  useApiMutation,
  useApiQuery,
} from '../query-core';
import {
  fetchIntegrationInventory,
  fetchKitLayout,
  fetchKitRegistry,
  fetchRegistryItems,
  fetchRegistrySkillContent,
  fetchRegistrySkillReview,
  fetchRegistrySources,
  type KitLayoutProjection,
  type KitRegistryEntry,
  type KitStandardView,
  type RegistrySourceAction,
  requestCatalog,
  requestIntegration,
  requestIntegrationAccount,
  requestRegistryCatalogAction,
  requestRegistryIntegrationAction,
  requestRegistryLayoutAction,
  requestRegistrySourceAction,
} from './catalogRequests';

interface IntegrationRegistryActionInput {
  id: string;
  action: 'install' | 'uninstall';
}

interface RegistryActionInput {
  reviewedMarkdownDigest?: string;
  id: string;
  action: 'install' | 'uninstall';
  /**
   * Operator pre-install decision for a registry entry that resolves as a
   * PLUGIN (station#4288). A JSON-manifest registry serves its plugin catalog
   * through the agent face too, and the server refuses a code-contributing
   * plugin without a decision — so the Registry view previews the entry's
   * source and carries the answer here. Ignored for plain agent installs.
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
}

export interface LayoutRegistryActionInput {
  id: string;
  action: 'install' | 'remove' | 'enable' | 'disable';
}

/**
 * `icon` is inherited from `ToolDef`: a glyph or local raster-path input. UI
 * consumers receive the resolved same-origin `iconUrl` only when it is valid.
 */
export interface IntegrationViewModel extends ToolDef {
  /** Local installation identity. Absent from an older host's list. */
  instanceId?: string;
  executionReview?: string;
  origin?: import('@kontourai/station-contracts/tool').ToolOrigin;
  /** Names of configured secret env vars; values and backing refs never cross the API. */
  secretEnvKeys?: string[];
  hiddenArgumentIndexes?: number[];
  secureArgumentNames?: string[];
  /** Same-origin, output-only URL for Station-validated local raster art. */
  iconUrl?: string;
  source?: string;
  plugin?: string;
  /**
   * Server-derived: this tool server is registered by the Station runtime and
   * re-created on every start (audit CI-R7). Never inferred client-side from
   * `kind` — both built-ins persist as `kind: 'mcp'`.
   */
  builtin?: boolean;
  usedBy?: string[];
  connected?: boolean;
  tools?: Array<{ name: string; description?: string }>;
  /** Per-server MCP-UI render permission (S2). Default true; false when revoked. */
  renderAllowed?: boolean;
  /**
   * True when this tool server's `ToolDef.env` declares one or more entries
   * (never the values themselves — `GET /integrations` never sends raw
   * `env`). Consumers (e.g. the ACP MCP-passthrough tool-server picker,
   * docs/design/connections-onboarding.md §5) must treat this as
   * non-passthrough-eligible: secrets never cross the ACP trust boundary.
   */
  requiresEnvSecrets?: boolean;
  /**
   * #3483: legacy trust settings waiting for a person. Present only when the
   * host computed it; the integration is not loaded until a person decides.
   */
  trustReview?: import('@kontourai/station-contracts/tool').IntegrationTrustReview;
  /**
   * #3483: whether Station can apply the untrusted-content permission to each
   * external engine's calls to this server. Absent from older hosts.
   */
  engineCoverage?: import('@kontourai/station-contracts/tool').IntegrationEngineCoverage[];
}

export interface IntegrationLifecycleResult extends IntegrationViewModel {
  live?: boolean;
  restartRequired?: boolean;
  restartRequiredScope?: 'integration' | 'runtime';
  activationError?: string;
  reconciliationError?: string;
}

export type RegistryCatalogTab =
  | 'agents'
  | 'skills'
  | 'integrations'
  | 'plugins'
  | 'layouts'
  | 'kits';

export type {
  KitExperience,
  KitLayoutProjection,
  KitRegistryEntry,
  KitStandardView,
} from './catalogRequests';

/**
 * The host-owned details retained in a project layout. The data is a
 * read-only description of the selected Kit projection, never Kit content or
 * an executable action.
 */
export interface KitProjectLayoutConfig extends Record<string, unknown> {
  kit: {
    contributionRef: string;
    incarnation: number;
    lifecycle: KitRegistryEntry['lifecycle'];
    status: string;
    standardViews: Array<KitStandardView & { tabId: string }>;
  };
  tabs: Array<{
    id: string;
    label: string;
    description: string;
    component: LayoutComponentRef;
  }>;
}

export interface KitProjectLayoutInput {
  slug: string;
  name: string;
  description: string;
  type: 'kit-observability';
  config: KitProjectLayoutConfig;
}

function kitSlugSegment(contributionRef: string): string {
  const normalized = contributionRef
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return normalized.slice(0, 48) || 'contribution';
}

export function canMaterializeKitProjectLayout(
  entry: KitRegistryEntry,
  projection: KitLayoutProjection,
): boolean {
  return (
    entry.lifecycle === 'installed' &&
    entry.experience.status === 'enabled' &&
    Boolean(projection.component || projection.standardViews.length > 0)
  );
}

/**
 * Turns the host-negotiated projection into a normal project LayoutDefinition
 * input. MCP references pass through without rewriting so LayoutRenderer uses
 * its existing hardened MCP frame. Standard views use Station's deliberately
 * inert, read-only builtin renderer.
 */
export function materializeKitProjectLayout(
  entry: KitRegistryEntry,
  projection: KitLayoutProjection,
): KitProjectLayoutInput {
  if (!canMaterializeKitProjectLayout(entry, projection)) {
    throw new Error(
      'This Kit can’t be added to a Project layout until Station enables its read-only view.',
    );
  }

  const standardViews = projection.standardViews.map((view, index) => ({
    ...view,
    tabId: `kit-standard-${index + 1}`,
  }));
  const tabs: KitProjectLayoutConfig['tabs'] = [
    ...(projection.component
      ? [
          {
            id: 'kit-mcp-app',
            label: 'App view',
            description: 'Read-only Kit MCP app view.',
            component: projection.component,
          },
        ]
      : []),
    ...standardViews.map((view) => ({
      id: view.tabId,
      label: view.projection,
      description: `Read-only standard view (${view.schemaRef}).`,
      component: {
        kind: 'builtin-component' as const,
        name: 'kit-standard-view',
      },
    })),
  ];

  return {
    slug: `kit-${kitSlugSegment(entry.contributionRef)}-${entry.incarnation}`,
    name: `Kit: ${entry.contributionRef}`,
    description: 'A read-only Kit view, hosted by Station.',
    type: 'kit-observability',
    config: {
      kit: {
        contributionRef: entry.contributionRef,
        incarnation: entry.incarnation,
        lifecycle: entry.lifecycle,
        status: entry.experience.status,
        standardViews,
      },
      tabs,
    },
  };
}

// The skills domain owns the one authored-asset CRUD/import surface.

export function useRegistryItemsQuery<T = any>(
  tab: RegistryCatalogTab,
  config?: QueryConfig<T[]>,
) {
  return useApiQuery(
    ['registry', tab],
    () => fetchRegistryItems<T>(tab, false),
    {
      ...config,
    },
  );
}

export function useInstalledRegistryItemsQuery<T = any>(
  tab: RegistryCatalogTab,
  config?: QueryConfig<T[]>,
) {
  return useApiQuery(
    ['registry', tab, 'installed'],
    () => fetchRegistryItems<T>(tab, true),
    { ...config },
  );
}

export function useKitRegistryQuery(config?: QueryConfig<KitRegistryEntry[]>) {
  return useApiQuery(['registry', 'kits'], () => fetchKitRegistry(), config);
}

export function useKitLayoutQuery(
  contributionRef: string | undefined,
  config?: QueryConfig<KitLayoutProjection>,
) {
  return useApiQuery(
    ['registry', 'kits', contributionRef ?? '', 'layout'],
    () => fetchKitLayout(contributionRef!),
    {
      ...config,
      enabled: !!contributionRef && (config?.enabled ?? true),
    },
  );
}

export function useIntegrationsQuery(
  config?: QueryConfig<IntegrationViewModel[]>,
) {
  return useApiQuery(
    ['integrations'],
    () => requestIntegration<IntegrationViewModel[]>(''),
    config,
  );
}

/** Every tool server, and what the Station could not read while listing them. */
export interface IntegrationInventory {
  servers: IntegrationViewModel[];
  /**
   * Absent from a Station that does not report it: a server missing from
   * `servers` is then not known to be gone.
   */
  gaps?: { unreadable: string[]; complete: boolean };
}

/**
 * The tool servers with the listing's own gaps. A server changed elsewhere
 * (another device, the CLI, a failed check) reaches no open page by itself,
 * so a caller that stays open passes `refetchInterval`.
 */
export function useIntegrationInventoryQuery(
  config?: QueryConfig<IntegrationInventory>,
) {
  return useApiQuery(
    // Under `integrations`, so every change to one refreshes this too. The
    // null keeps it apart from a server whose id is the word itself.
    ['integrations', null, 'inventory'],
    fetchIntegrationInventory,
    config,
  );
}

export function useIntegrationQuery(
  id: string | undefined,
  config?: QueryConfig<IntegrationViewModel>,
) {
  return useApiQuery(
    ['integrations', id ?? null],
    () =>
      requestIntegration<IntegrationViewModel>(`/${encodeURIComponent(id!)}`),
    { ...config, enabled: !!id && (config?.enabled ?? true) },
  );
}

type ToolServerLaunch = Pick<
  ToolDef,
  'transport' | 'command' | 'args' | 'endpoint'
>;

export function useAddReviewedToolServerMutation() {
  return useApiMutation(
    (
      draft: ToolServerLaunch & {
        id: string;
        displayName: string;
        secureArgumentNames?: string[];
      },
    ) =>
      requestIntegration<IntegrationViewModel>('/reviewed', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(draft),
      }),
    { invalidateKeys: [['integrations']] },
  );
}

export function useSaveToolServerEnvironmentMutation() {
  return useApiMutation(
    ({
      id,
      executionReview,
      launch,
      values,
      removeKeys,
      moveArguments,
    }: {
      id: string;
      executionReview: string;
      launch?: { command: string; args: string[] };
      values?: Record<string, string>;
      removeKeys?: string[];
      moveArguments?: MoveToolServerArgument[];
    }) =>
      requestIntegration<IntegrationViewModel>(
        `/${encodeURIComponent(id)}/environment`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            executionReview,
            launch,
            values,
            removeKeys,
            moveArguments,
          }),
        },
      ),
    { invalidateKeys: [['integrations']], evictSettledVariables: true },
  );
}

export function useReviewedRegistryToolServerQuery(
  id?: string,
  source?: string,
) {
  return useApiQuery(
    ['registry', 'integrations', 'review', id ?? '', source ?? ''],
    () =>
      requestCatalog<{ execution: ToolServerLaunch; revision: string }>(
        `/api/registry/integrations/review?${new URLSearchParams({ id: id ?? '', source: source ?? '' })}`,
      ),
    { enabled: Boolean(id && source), staleTime: 0 },
  );
}

export function useAddReviewedRegistryToolServerMutation() {
  return useApiMutation(
    (selection: {
      id: string;
      source: string;
      revision: string;
      clientId?: string;
      issuer?: string;
    }) =>
      requestCatalog<IntegrationViewModel>(
        '/api/registry/integrations/install-reviewed',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(selection),
        },
      ),
    { invalidateKeys: [['integrations'], ['registry', 'integrations']] },
  );
}

export function useSaveIntegrationMutation(
  options?: MutationOptions<void, IntegrationViewModel & { isNew: boolean }>,
) {
  return useApiMutation(
    async (input: IntegrationViewModel & { isNew: boolean }) => {
      // The ordinary integrations projection may carry server-only metadata.
      // In particular, a prior response shape exposed this field, but only
      // the dedicated access:manage projection may author/read it.
      const {
        id,
        isNew,
        secretEnvBindingIds: _secretEnvBindingIds,
        ...data
      } = input as IntegrationViewModel & {
        isNew: boolean;
        secretEnvBindingIds?: unknown;
      };
      return requestIntegration<{ enabled: boolean } | undefined>(
        isNew ? '' : `/${encodeURIComponent(id)}`,
        {
          method: isNew ? 'POST' : 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(isNew ? { id, ...data } : data),
        },
      );
    },
    {
      invalidateKeys: [['integrations']],
      // This mutation's variables carry write-only secretEnv material.
      evictSettledVariables: true,
      onSuccess: (_result, variables) =>
        options?.onSuccess?.(undefined, variables),
      onError: options?.onError,
    },
  );
}

export function useDeleteIntegrationMutation(
  options?: MutationOptions<void, string>,
) {
  return useApiMutation(
    async (id: string) => {
      await requestIntegration<void>(`/${encodeURIComponent(id)}`, {
        method: 'DELETE',
      });
    },
    {
      invalidateKeys: [['integrations']],
      onSuccess: options?.onSuccess,
      onError: options?.onError,
    },
  );
}

export function useReconnectIntegrationMutation(
  options?: MutationOptions<
    IntegrationViewModel,
    string | { id: string; executionReview: string }
  >,
) {
  return useApiMutation(
    async (input: string | { id: string; executionReview: string }) => {
      const id = typeof input === 'string' ? input : input.id;
      return requestIntegration<IntegrationViewModel>(
        `/${encodeURIComponent(id)}/reconnect`,
        {
          method: 'POST',
          ...(typeof input !== 'string' && {
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ executionReview: input.executionReview }),
          }),
        },
      );
    },
    {
      invalidateKeys: [['integrations']],
      onSuccess: options?.onSuccess,
      onError: options?.onError,
    },
  );
}

export function useIntegrationAccountQuery(
  id: string,
  projectSlug?: string,
  requestScope?: ApiRequestScope,
) {
  return useApiQuery<
    import('@kontourai/station-contracts/tool').ToolAccountStatus
  >(
    [
      'integration-account',
      id,
      projectSlug ?? null,
      requestScope?.apiBase ?? null,
      requestScope?.authorityKey ?? null,
    ],
    () =>
      requestIntegrationAccount(
        `/${encodeURIComponent(id)}/account${projectSlug ? `?projectSlug=${encodeURIComponent(projectSlug)}` : ''}`,
        requestScope,
      ),
    { cancelWhenInactive: true, staleTime: 0, refetchOnMount: 'always' },
  );
}

// Home uses the catalog. Load the MCP event client only for event requests.
export function useDiscoverIntegrationEventsMutation() {
  return useApiMutation(
    async ({
      id,
      requestScope,
    }: {
      id: string;
      requestScope: ApiRequestScope;
    }) => {
      const { discoverIntegrationEvents } = await import(
        '../client/integrations'
      );
      return discoverIntegrationEvents(id, requestScope);
    },
  );
}

export function usePollIntegrationEventsMutation() {
  return useApiMutation(
    async ({
      id,
      input,
      requestScope,
    }: {
      id: string;
      input: ToolServerEventPollInput;
      requestScope: ApiRequestScope;
    }) => {
      const { pollIntegrationEvents } = await import('../client/integrations');
      return pollIntegrationEvents(id, input, requestScope);
    },
  );
}

export function useStreamIntegrationEventsMutation() {
  return useApiMutation(
    async ({
      id,
      input,
      requestScope,
      signal,
      receive,
    }: {
      id: string;
      input: ToolServerEventStreamInput;
      requestScope: ApiRequestScope;
      signal: AbortSignal;
      receive: (frame: ToolServerEventStreamFrame) => void;
    }) => {
      const { streamIntegrationEvents } = await import(
        '../client/integrations'
      );
      signal.throwIfAborted();
      return streamIntegrationEvents(id, input, requestScope, signal, receive);
    },
  );
}

export function useStartIntegrationOAuthMutation() {
  return useApiMutation(
    ({
      id,
      projectSlug,
      requestScope,
      scopes,
    }: IntegrationAccountInput & {
      /** The person's scopes for this sign-in; omitted uses the default. */
      scopes?: string[];
    }) =>
      requestIntegrationAccount<{ authorizationUrl: string }>(
        `/${encodeURIComponent(id)}/oauth/authorize`,
        requestScope,
        'POST',
        { mode: 'remote', projectSlug, ...(scopes ? { scopes } : {}) },
      ),
    { invalidateKeys: [['integration-account'], ['integrations']] },
  );
}

/** Disconnects only the authenticated caller's selected integration account. */
export function useDisconnectIntegrationAccountMutation() {
  return useApiMutation(
    ({ id, projectSlug, requestScope }: IntegrationAccountInput) =>
      requestIntegrationAccount<
        import('@kontourai/station-contracts/tool').ToolAccountStatus
      >(
        `/${encodeURIComponent(id)}/account${projectSlug ? `?projectSlug=${encodeURIComponent(projectSlug)}` : ''}`,
        requestScope,
        'DELETE',
      ),
    { invalidateKeys: [['integration-account'], ['integrations']] },
  );
}

export function useFinishIntegrationOAuthMutation() {
  return useApiMutation(
    ({
      id,
      callbackUrl,
      projectSlug,
      requestScope,
    }: {
      id: string;
      callbackUrl: string;
      projectSlug?: string;
      requestScope?: ApiRequestScope;
    }) =>
      requestIntegrationAccount(
        `/${encodeURIComponent(id)}/oauth/callback`,
        requestScope,
        'POST',
        { callbackUrl, projectSlug },
      ),
    {
      invalidateKeys: [['integration-account'], ['integrations']],
      evictSettledVariables: true,
    },
  );
}

interface IntegrationAccountInput {
  id: string;
  projectSlug?: string;
  requestScope?: ApiRequestScope;
}

export function useSetIntegrationEnabledMutation(
  options?: MutationOptions<
    IntegrationLifecycleResult,
    { id: string; enabled: boolean; executionReview?: string }
  >,
) {
  return useApiMutation(
    async ({ id, enabled, executionReview }) =>
      requestIntegration<IntegrationLifecycleResult>(
        `/${encodeURIComponent(id)}/enabled`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ enabled, executionReview }),
        },
      ),
    {
      invalidateKeys: [['integrations']],
      onSuccess: options?.onSuccess,
      onError: options?.onError,
    },
  );
}

/**
 * #3483: keep or reset an integration's legacy trust settings. Offered only
 * for an integration whose `trustReview` this host returned.
 */
export function useDecideIntegrationTrustReviewMutation(
  options?: MutationOptions<
    void,
    { id: string; decision: IntegrationTrustReviewDecision }
  >,
) {
  return useApiMutation(
    async ({ id, decision }) =>
      requestIntegration<void>(`/${encodeURIComponent(id)}/trust-review`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ decision }),
      }),
    {
      invalidateKeys: [['integrations']],
      onSuccess: options?.onSuccess,
      onError: options?.onError,
    },
  );
}

export function useApplyIntegrationToolsMutation(
  options?: MutationOptions<
    IntegrationLifecycleResult,
    { id: string; disabledTools: string[] }
  >,
) {
  return useApiMutation(
    async ({ id, disabledTools }) =>
      requestIntegration<IntegrationLifecycleResult>(
        `/${encodeURIComponent(id)}/tools/apply`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ disabledTools }),
        },
      ),
    {
      invalidateKeys: [['integrations']],
      onSuccess: options?.onSuccess,
      onError: options?.onError,
    },
  );
}

/**
 * Set a server's MCP-UI render permission (S2). `allowRender: false` revokes
 * rendering of that server's UI in layouts; `true` re-allows (the default).
 */
export function useSetIntegrationRenderPermissionMutation(
  options?: MutationOptions<void, { serverId: string; allowRender: boolean }>,
) {
  return useApiMutation(
    async ({
      serverId,
      allowRender,
    }: {
      serverId: string;
      allowRender: boolean;
    }) => {
      await requestIntegration<void>(
        `/${encodeURIComponent(serverId)}/ui/permissions`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ allowRender }),
        },
      );
    },
    {
      invalidateKeys: [['integrations']],
      onSuccess: options?.onSuccess,
      onError: options?.onError,
    },
  );
}

export function useRegistryIntegrationsQuery(
  config?: QueryConfig<RegistryItem[]>,
) {
  return useRegistryItemsQuery<RegistryItem>('integrations', config);
}

export function useRegistryIntegrationActionMutation(
  options?: MutationOptions<InstallResult, IntegrationRegistryActionInput>,
) {
  return useApiMutation(
    (input: IntegrationRegistryActionInput) =>
      requestRegistryIntegrationAction(input),
    {
      invalidateKeys: [
        ['registry', 'integrations'],
        ['registry', 'integrations', 'installed'],
        ['integrations'],
      ],
      onSuccess: options?.onSuccess,
      onError: options?.onError,
    },
  );
}

export function useRegistryAgentActionMutation(
  options?: MutationOptions<InstallResult, RegistryActionInput>,
) {
  return useApiMutation(
    (input: RegistryActionInput) =>
      requestRegistryCatalogAction('agents', input),
    {
      invalidateKeys: [
        ['registry', 'agents'],
        ['registry', 'agents', 'installed'],
        ['agents'],
      ],
      onSuccess: options?.onSuccess,
      onError: options?.onError,
    },
  );
}

export function useRegistrySkillActionMutation(
  options?: MutationOptions<InstallResult, RegistryActionInput>,
) {
  return useApiMutation(
    (input: RegistryActionInput) =>
      requestRegistryCatalogAction('skills', input),
    {
      invalidateKeys: [
        ['registry', 'skills'],
        ['registry', 'skills', 'installed'],
        ['skills'],
      ],
      onSuccess: options?.onSuccess,
      onError: options?.onError,
    },
  );
}

/** Runs a layout lifecycle action and refreshes every catalog projection. */
export function useRegistryLayoutActionMutation(
  options?: MutationOptions<LayoutCatalogItem, LayoutRegistryActionInput>,
) {
  return useApiMutation(
    (input: LayoutRegistryActionInput) => requestRegistryLayoutAction(input),
    {
      invalidateKeys: [
        ['registry', 'layouts'],
        ['registry', 'layouts', 'installed'],
        ['projects', 'layouts', 'available'],
      ],
      onSuccess: options?.onSuccess,
      onError: options?.onError,
    },
  );
}

export function useRegistrySourcesQuery() {
  return useApiQuery(['registry', 'sources'], fetchRegistrySources);
}

export function useRegistrySourceActionMutation() {
  return useApiMutation(requestRegistrySourceAction, {
    invalidateKeys: [['registry']],
  });
}

export function useRegistrySkillContentQuery(id: string | undefined) {
  return useApiQuery(
    ['registry', 'skills', id ?? '', 'content'],
    () => fetchRegistrySkillContent(id!),
    { enabled: !!id },
  );
}

export type { RegistrySourceAction };

export function useRegistrySkillReviewQuery(id: string | undefined) {
  return useApiQuery(
    ['registry', 'skills', id ?? '', 'review'],
    () => fetchRegistrySkillReview(id!),
    { enabled: !!id },
  );
}
