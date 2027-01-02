/**
 * The personal scope's query domain — the caller's own Boards (#2062).
 *
 * A **Board** is a Layout owned by a principal rather than a project
 * (`docs/design/shell-ownership-and-boards.md`, decision D1). The hooks wrap
 * the canonical `client/personal-layouts.ts` fetchers rather than
 * reimplementing the requests, the same split `query-domains/board.ts` uses,
 * so a non-React consumer and the panel never define "what creating a Board
 * does" twice.
 *
 * ## The cache key has no owner segment, deliberately
 *
 * Every key here is `['me', 'layouts', …]`. There is no principal in it
 * because there is no principal in the URL: the server resolves the owner
 * from the request's own authentication, so within one authenticated client
 * `['me', 'layouts']` names exactly one list. Putting an owner in the key
 * would invite a caller to compose one, which is the thing the route family
 * was built to make impossible.
 *
 * ## Promote invalidates BOTH scopes
 *
 * `usePromotePersonalLayoutMutation` is the only mutation here whose effect
 * crosses a scope boundary: the record leaves the personal list and appears
 * in a project's. Invalidating only `['me','layouts']` would leave the
 * project's sidebar row showing a layout list that does not yet contain the
 * Layout the user just moved into it — a cache telling two different stories
 * about one record.
 */
import type {
  LayoutConfig,
  LayoutMetadata,
} from '@kontourai/station-contracts/layout';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { _getApiBase } from '../api';
import { hasCapability } from '../capability';
import type { ClientRequestOptions } from '../client/http';
import {
  addPluginLayoutApp,
  addPluginPaneApp,
  createPersonalLayout,
  deletePersonalLayout,
  getPersonalLayout,
  listPersonalLayouts,
  listPluginPaneAppBoards,
  type PersonalLayoutCreateInput,
  type PersonalLayoutUpdateInput,
  type PluginLayoutAppInput,
  type PluginPaneAppBoard,
  type PluginPaneAppBoards,
  type PluginPaneAppInput,
  type PluginPaneAppRemoval,
  promotePersonalLayout,
  removePluginPaneApps,
  reorderPersonalLayouts,
  updatePersonalLayout,
} from '../client/personal-layouts';
import { readPublicStationCapabilities } from '../client/publicStationCapabilities';
import {
  type MutationOptions,
  type QueryConfig,
  useApiQuery,
} from '../query-core';

/** `['me','layouts']` — the caller's own Board list. */
export function personalLayoutsKey(): string[] {
  return ['me', 'layouts'];
}

/** `['me','layouts',slug]` — one Board's full record. */
export function personalLayoutKey(layoutSlug: string): string[] {
  return ['me', 'layouts', layoutSlug];
}

export function usePersonalLayoutsQuery(
  config?: QueryConfig<LayoutMetadata[]>,
) {
  return useApiQuery(
    personalLayoutsKey(),
    async () => listPersonalLayouts(await _getApiBase()),
    { refetchOnMount: 'always', refetchInterval: 10000, ...config },
  );
}

export function usePersonalLayoutQuery(
  layoutSlug: string | undefined,
  config?: QueryConfig<LayoutConfig>,
) {
  return useApiQuery(
    personalLayoutKey(layoutSlug ?? ''),
    async () => getPersonalLayout(await _getApiBase(), layoutSlug as string),
    { ...config, enabled: !!layoutSlug && (config?.enabled ?? true) },
  );
}

export function useCreatePersonalLayoutMutation(
  options?: MutationOptions<LayoutConfig, PersonalLayoutCreateInput>,
) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (input: PersonalLayoutCreateInput) =>
      createPersonalLayout(await _getApiBase(), input),
    onSuccess: (data, variables) => {
      queryClient.invalidateQueries({ queryKey: personalLayoutsKey() });
      options?.onSuccess?.(data, variables);
    },
    onError: (error, variables) => {
      options?.onError?.(error as Error, variables);
    },
  });
}

/** Rejects when the host's handshake could not be read: that is not a "no". */
async function answeredHandshake() {
  const handshake = await readPublicStationCapabilities(await _getApiBase());
  if (!handshake) throw new Error("Station didn't say which apps it supports.");
  return handshake;
}

const askAgainAfterNoAnswer = (error: Error | null) =>
  error ? 5_000 : undefined;

/**
 * Whether the host can add a plugin pane as the caller's own app
 * (`pluginPaneApps`). An error means its handshake could not be read, and the
 * hook keeps asking. An older host answers the route 404.
 */
export function usePluginPaneAppsCapability(enabled = true) {
  return useApiQuery(
    ['me', 'layouts', 'plugin-pane-apps', 'capability'],
    async () => hasCapability(await answeredHandshake(), 'pluginPaneApps'),
    {
      staleTime: 5 * 60_000,
      retry: false,
      refetchIntervalForError: askAgainAfterNoAnswer,
      enabled,
    },
  );
}

/**
 * Whether the host can name and remove a removed plugin's apps
 * (`pluginPaneAppRemoval`, #6086). `null`: its handshake could not be read.
 */
export function usePluginPaneAppRemovalCapability(enabled = true) {
  return useApiQuery(
    ['me', 'layouts', 'plugin-pane-apps', 'removal-capability'],
    async () => {
      const handshake = await readPublicStationCapabilities(
        await _getApiBase(),
      );
      return handshake
        ? hasCapability(handshake, 'pluginPaneAppRemoval')
        : null;
    },
    { staleTime: 5 * 60_000, retry: false, enabled },
  );
}

/** The caller's apps made from `plugin`'s panes, for the remove question. */
export function usePluginPaneAppBoardsQuery(
  plugin: string,
  config?: QueryConfig<PluginPaneAppBoards>,
) {
  return useApiQuery(
    ['me', 'layouts', 'plugin-pane-apps', 'boards', plugin],
    async () => listPluginPaneAppBoards(await _getApiBase(), plugin),
    { refetchOnMount: 'always', retry: false, ...config },
  );
}

/** Remove a removed plugin's named, unchanged apps (#6086). */
export function useRemovePluginPaneAppsMutation(
  options?: MutationOptions<
    PluginPaneAppRemoval,
    { plugin: string; slugs: string[] }
  >,
) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (input: { plugin: string; slugs: string[] }) =>
      removePluginPaneApps(await _getApiBase(), input),
    onSuccess: (data, variables) => {
      queryClient.invalidateQueries({ queryKey: personalLayoutsKey() });
      options?.onSuccess?.(data, variables);
    },
    onError: (error, variables) => {
      options?.onError?.(error as Error, variables);
    },
  });
}

/** Add an installed plugin's pane as the caller's own app (#6000). */
export function useAddPluginPaneAppMutation(
  options?: MutationOptions<LayoutConfig, PluginPaneAppInput>,
) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (input: PluginPaneAppInput) =>
      addPluginPaneApp(await _getApiBase(), input),
    onSuccess: (data, variables) => {
      queryClient.invalidateQueries({ queryKey: personalLayoutsKey() });
      options?.onSuccess?.(data, variables);
    },
    onError: (error, variables) => {
      options?.onError?.(error as Error, variables);
    },
  });
}

/**
 * Whether the host can add a plugin layout as the caller's own app
 * (`pluginLayoutApps`). An error means its handshake could not be read, and
 * the hook keeps asking.
 */
export function usePluginLayoutAppsCapability(enabled = true) {
  return useApiQuery(
    ['me', 'layouts', 'plugin-layout-apps', 'capability'],
    async () => hasCapability(await answeredHandshake(), 'pluginLayoutApps'),
    {
      staleTime: 5 * 60_000,
      retry: false,
      refetchIntervalForError: askAgainAfterNoAnswer,
      enabled,
    },
  );
}

/** Add an installed plugin's layout as the caller's own app (#5462). */
export function useAddPluginLayoutAppMutation(
  options?: MutationOptions<LayoutConfig, PluginLayoutAppInput>,
) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (input: PluginLayoutAppInput) =>
      addPluginLayoutApp(await _getApiBase(), input),
    onSuccess: (data, variables) => {
      queryClient.invalidateQueries({ queryKey: personalLayoutsKey() });
      options?.onSuccess?.(data, variables);
    },
    onError: (error, variables) => {
      options?.onError?.(error as Error, variables);
    },
  });
}

/** Whether the host stores the order of a person's apps (#5463). */
export function usePersonalAppOrderCapability(enabled = true) {
  return useApiQuery(
    ['me', 'layouts', 'app-order', 'capability'],
    async () => {
      const handshake = await readPublicStationCapabilities(
        await _getApiBase(),
      );
      return handshake ? hasCapability(handshake, 'personalAppOrder') : null;
    },
    { staleTime: 5 * 60_000, retry: false, enabled },
  );
}

/**
 * Store the order of the caller's apps (#5463). The list shows the new order
 * at once and returns to the stored one if the host refuses it.
 */
export function useReorderPersonalLayoutsMutation(
  options?: MutationOptions<string[], readonly string[]>,
) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (slugs: readonly string[]) =>
      reorderPersonalLayouts(await _getApiBase(), slugs),
    onMutate: async (slugs: readonly string[]) => {
      await queryClient.cancelQueries({ queryKey: personalLayoutsKey() });
      const previous = queryClient.getQueryData(personalLayoutsKey());
      queryClient.setQueryData(personalLayoutsKey(), (current: unknown) => {
        if (!Array.isArray(current)) return current;
        const rank = new Map(slugs.map((slug, index) => [slug, index]));
        return [...current].sort(
          (a: { slug: string }, b: { slug: string }) =>
            (rank.get(a.slug) ?? slugs.length) -
            (rank.get(b.slug) ?? slugs.length),
        );
      });
      return { previous };
    },
    onSuccess: (data, variables) => {
      options?.onSuccess?.(data, variables);
    },
    onError: (error, variables, context) => {
      if (context)
        queryClient.setQueryData(personalLayoutsKey(), context.previous);
      options?.onError?.(error as Error, variables);
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: personalLayoutsKey() });
    },
  });
}

export function useUpdatePersonalLayoutMutation(
  options?: MutationOptions<
    LayoutConfig,
    { layoutSlug: string; update: PersonalLayoutUpdateInput }
  >,
) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({
      layoutSlug,
      update,
    }: {
      layoutSlug: string;
      update: PersonalLayoutUpdateInput;
    }) => updatePersonalLayout(await _getApiBase(), layoutSlug, update),
    onSuccess: (data, variables) => {
      queryClient.invalidateQueries({ queryKey: personalLayoutsKey() });
      queryClient.invalidateQueries({
        queryKey: personalLayoutKey(variables.layoutSlug),
      });
      options?.onSuccess?.(data, variables);
    },
    onError: (error, variables) => {
      options?.onError?.(error as Error, variables);
    },
  });
}

/**
 * One Board, and how its write is sent: to the Station it was decided on, and
 * `keepalive` when the page is closing.
 */
export type PersonalLayoutWrite = { layoutSlug: string } & Pick<
  ClientRequestOptions,
  'requestScope' | 'keepalive'
>;

/** Takes a Board's slug, or a `PersonalLayoutWrite` to say how it is sent. */
export function useDeletePersonalLayoutMutation(
  options?: MutationOptions<void, string | PersonalLayoutWrite>,
) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (board: string | PersonalLayoutWrite) => {
      const { layoutSlug, ...request }: PersonalLayoutWrite =
        typeof board === 'string' ? { layoutSlug: board } : board;
      await deletePersonalLayout(
        request.requestScope?.apiBase ?? (await _getApiBase()),
        layoutSlug,
        request,
      );
    },
    onSuccess: (_data, variables) => {
      const layoutSlug =
        typeof variables === 'string' ? variables : variables.layoutSlug;
      queryClient.invalidateQueries({ queryKey: personalLayoutsKey() });
      // The singular entry is REMOVED rather than invalidated: refetching the
      // record of a Board that no longer exists would answer 404 and park an
      // error in the cache for a key nothing should read again.
      queryClient.removeQueries({ queryKey: personalLayoutKey(layoutSlug) });
      options?.onSuccess?.(undefined, variables);
    },
    onError: (error, variables) => {
      options?.onError?.(error as Error, variables);
    },
  });
}

export function usePromotePersonalLayoutMutation(
  options?: MutationOptions<
    LayoutConfig,
    PersonalLayoutWrite & { projectSlug: string }
  >,
) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({
      layoutSlug,
      projectSlug,
      ...request
    }: PersonalLayoutWrite & { projectSlug: string }) =>
      promotePersonalLayout(
        request.requestScope?.apiBase ?? (await _getApiBase()),
        layoutSlug,
        projectSlug,
        request,
      ),
    onSuccess: (data, variables) => {
      queryClient.invalidateQueries({ queryKey: personalLayoutsKey() });
      queryClient.removeQueries({
        queryKey: personalLayoutKey(variables.layoutSlug),
      });
      // The other half of the move. `['projects', slug, 'layouts']` is
      // `useProjectLayoutsQuery`'s key (`query-domains/workspaceProjects.ts`);
      // the promoted record is in that list now.
      queryClient.invalidateQueries({
        queryKey: ['projects', variables.projectSlug, 'layouts'],
      });
      options?.onSuccess?.(data, variables);
    },
    onError: (error, variables) => {
      options?.onError?.(error as Error, variables);
    },
  });
}

export type {
  PersonalLayoutCreateInput,
  PersonalLayoutUpdateInput,
  PluginLayoutAppInput,
  PluginPaneAppBoard,
  PluginPaneAppBoards,
  PluginPaneAppInput,
  PluginPaneAppRemoval,
};
