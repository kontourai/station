import {
  ENGINE_INSTALL_FAILURE_KINDS,
  ENGINE_INSTALL_TOOLS,
  type EngineInstallTerminalSetup,
  type EngineStationToolsSetup,
  type GitInstallPlan,
  type GitReadiness,
  type InstallationView,
} from '@kontourai/station-contracts/acp';
import type { GitHubToolView } from '@kontourai/station-contracts/github-tool';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect } from 'react';
import { z } from 'zod';
import {
  type ApiRequestScope,
  getJson,
  mutateJson,
  readEnvelopeOrThrow,
} from './client/http';

export type { GitInstallPlan, InstallationView };

const terminalSchema = z.object({
  projectSlug: z.string(),
  projectId: z.string(),
  bindingKey: z.string(),
  terminalId: z.string(),
  operationId: z.string().optional(),
  status: z.enum(['starting', 'running', 'exited', 'failed']),
  exitCode: z.number().nullable(),
});
const failureSchema = z.object({
  // A kind this client does not know (a newer host) reads as the fallback, so
  // the whole read does not fail and the person still sees "the installer
  // stopped" with its exit code and the output.
  kind: z.enum(ENGINE_INSTALL_FAILURE_KINDS).catch('stopped'),
  // A name outside the closed list is dropped, not shown and not an error: a
  // newer host may list more programs than this client knows.
  tool: z.enum(ENGINE_INSTALL_TOOLS).optional().catch(undefined),
  exitCode: z.number().nullable(),
});
const installSchema: z.ZodType<EngineInstallTerminalSetup> = z.object({
  name: z.string(),
  command: z.string(),
  docsUrl: z.string().optional(),
  allowed: z.boolean(),
  canStop: z.boolean(),
  terminal: terminalSchema.nullable(),
  failure: failureSchema.optional(),
  installed: z.boolean().optional(),
  output: z
    .enum(['complete', 'truncated', 'unavailable'])
    .optional()
    .catch(undefined),
});
const toolsSchema: z.ZodType<EngineStationToolsSetup> = z.object({
  agentSlug: z.string().nullable(),
  supported: z.boolean(),
  selected: z.boolean(),
  recommended: z
    .object({
      id: z.string(),
      name: z.string(),
      command: z.string(),
      args: z.array(z.string()),
    })
    .optional(),
});
async function body<T>(response: Response, schema: z.ZodType<T>): Promise<T> {
  return schema.parse(await readEnvelopeOrThrow(response));
}
/**
 * The refusal code a host gives anyone but the Station operator. It is not a
 * failure to load: the setup belongs to the operator, so a viewer who is not
 * one sees nothing here (the install hint on the page says where to install).
 */
const OPERATOR_ONLY = 'operator_only';

async function read<T>(
  url: string,
  scope: ApiRequestScope,
  schema: z.ZodType<T>,
): Promise<T | null> {
  try {
    return await body(await getJson(url, { requestScope: scope }), schema);
  } catch (error) {
    if (error instanceof Error && 'status' in error && error.status === 404)
      return null;
    if (
      error instanceof Error &&
      'code' in error &&
      error.code === OPERATOR_ONLY
    )
      return null;
    throw error;
  }
}
const key = (scope: ApiRequestScope, id: string, kind: string) => [
  'engine-setup',
  scope.apiBase,
  scope.authorityKey,
  id,
  kind,
];
const base = (scope: ApiRequestScope, id: string) =>
  `${scope.apiBase}/acp/registry/${encodeURIComponent(id)}/install-terminal`;

const failureKinds = `failureKinds=${ENGINE_INSTALL_FAILURE_KINDS.join(',')}`;

/**
 * An engine's installer: its command, and what its last run printed. Whether
 * one runs is the installation's record (`useInstallation`). With `record` this
 * is read again while that is about this engine, and once more when it is over.
 */
export function useEngineInstallTerminal(
  id: string,
  scope: ApiRequestScope,
  record?: InstallationView | null,
) {
  const ours = record?.tool?.id === id;
  const query = useQuery({
    queryKey: key(scope, id, 'installer'),
    queryFn: () =>
      read(`${base(scope, id)}?${failureKinds}`, scope, installSchema),
    retry: false,
    gcTime: 0,
    // What a view remembers of an installer is old when it opens.
    refetchOnMount: 'always',
    refetchInterval: ours && isInstalling(record) ? 1000 : false,
  });
  const { refetch } = query;
  const over = ours && record.state === 'ended' ? record.number : undefined;
  useEffect(() => {
    if (over) void refetch();
  }, [over, refetch]);
  return query;
}

const resultSchema = z.object({
  exitCode: z.number().nullable(),
  failure: failureSchema.optional(),
  installed: z.literal(true).optional(),
  stopped: z.literal(true).optional(),
  cleared: z.literal(true).optional(),
  reason: z.string().optional(),
});
const installationSchema: z.ZodType<InstallationView> = z.object({
  state: z.enum(['none', 'preparing', 'running', 'ending', 'ended']),
  number: z.string(),
  tool: z.object({ id: z.string(), name: z.string() }).optional(),
  terminalId: z.string().optional(),
  unclear: z.literal(true).optional(),
  cannotStop: z.literal(true).optional(),
  startedElsewhere: z.literal(true).optional(),
  result: resultSchema.optional(),
});

/** Whether something is being installed. */
export const isInstalling = (record: InstallationView | null | undefined) =>
  record != null && record.state !== 'none' && record.state !== 'ended';

/**
 * The one installation of a Station, as the host says. Every change carries the
 * number that was read. Whatever comes of it, an answer or none, the record is
 * read again: nothing here is ever sent a second time by itself.
 */
export function useInstallation(scope: ApiRequestScope) {
  const client = useQueryClient();
  const queryKey = ['installation', scope.apiBase, scope.authorityKey];
  const url = `${scope.apiBase}/acp/installation`;
  const query = useQuery({
    queryKey,
    queryFn: () => read(url, scope, installationSchema.nullable()),
    retry: false,
    gcTime: 0,
    refetchOnMount: 'always',
    // One failed read is no news, so it is asked again.
    refetchInterval: ({ state: { data, status } }) =>
      status === 'error' ? 3000 : isInstalling(data) ? 1000 : false,
  });
  const change = useMutation({
    mutationFn: ({
      method = 'POST',
      path = '',
      ...send
    }: {
      method?: 'POST' | 'DELETE';
      path?: '' | '/check' | '/clear';
      number: string;
      id?: string;
      command?: string;
    }) =>
      mutateJson(`${url}${path}`, method, { requestScope: scope }, send).then(
        (response) => body(response, installationSchema),
      ),
    retry: false,
    onSuccess: (record) => client.setQueryData(queryKey, record),
    onError: () => {
      // The command may be another one by now.
      void client.invalidateQueries({
        queryKey: ['engine-setup', scope.apiBase, scope.authorityKey],
      });
      return client.invalidateQueries({ queryKey });
    },
  });
  return { query, change };
}
const readGit = async (scope: ApiRequestScope, search = '') =>
  readEnvelopeOrThrow<GitReadiness>(
    await getJson(`${scope.apiBase}/api/coding/git/ready${search}`, {
      requestScope: scope,
    }),
  );

/** Whether Git has arrived on the computer Station runs on; opens nothing. */
export async function readGitReady(scope: ApiRequestScope): Promise<boolean> {
  return (await readGit(scope))?.ready === true;
}

/** Whether Git works on the computer Station runs on, and how to get it. */
export function useGitReadiness(scope: ApiRequestScope) {
  const client = useQueryClient();
  const query = useQuery({
    queryKey: key(scope, 'git', 'ready'),
    queryFn: async () => (await readGit(scope, '?install')) ?? null,
    retry: false,
    gcTime: 0,
    refetchOnMount: 'always',
  });
  return {
    query,
    /** Git is there now: every read of a folder has another answer. */
    arrived: useCallback(
      // Loaded when it is needed: a page that asks for Git shows no folder.
      () =>
        void import('./query-domains/folderReads').then(
          (reads) => reads.refreshAllFolderReads(client),
          () => client.invalidateQueries(),
        ),
      [client],
    ),
  };
}

const gitHubToolSchema: z.ZodType<GitHubToolView> = z.object({
  found: z.enum(['person', 'station']).optional(),
  version: z.string(),
  bytes: z.number().optional(),
  number: z.string(),
  received: z.number().optional(),
  ending: z.literal(true).optional(),
  other: z.string().optional(),
  // A reason this client doesn't know is still a failure.
  failure: z
    .enum(['unreachable', 'not-as-published', 'not-saved'])
    .optional()
    .catch('not-saved'),
});

/**
 * GitHub's own tool on the computer Station runs on. A change carries the
 * number that was read and is never sent a second time by itself; after a
 * refusal or a lost answer the view is read again before the error is shown.
 * Null for anyone but the Station operator, and on an older host.
 */
export function useGitHubTool(scope: ApiRequestScope) {
  const client = useQueryClient();
  const queryKey = ['github-tool', scope.apiBase, scope.authorityKey];
  const url = `${scope.apiBase}/api/github-tool`;
  const query = useQuery({
    queryKey,
    queryFn: () => read(url, scope, gitHubToolSchema),
    retry: false,
    gcTime: 0,
    refetchOnMount: 'always',
    refetchInterval: ({ state: { data, status } }) =>
      data?.received !== undefined
        ? 1000
        : data?.other || status === 'error'
          ? 3000
          : false,
  });
  const change = useMutation({
    mutationFn: ({
      method,
      number,
    }: {
      method: 'POST' | 'DELETE';
      number: string;
    }) =>
      mutateJson(url, method, { requestScope: scope }, { number }).then(
        (response) => body(response, gitHubToolSchema),
      ),
    retry: false,
    onSuccess: (view) => client.setQueryData(queryKey, view),
    onError: () => client.invalidateQueries({ queryKey }),
  });
  return { query, change };
}

export function useEngineStationTools(id: string, scope: ApiRequestScope) {
  const client = useQueryClient();
  const queryKey = key(scope, id, 'station-tools');
  const url = `${scope.apiBase}/acp/connections/${encodeURIComponent(id)}/station-tools`;
  const query = useQuery({
    queryKey,
    queryFn: () => read(url, scope, toolsSchema),
    retry: false,
    gcTime: 0,
  });
  const enable = useMutation({
    mutationFn: () =>
      mutateJson(url, 'POST', { requestScope: scope }, {}).then(
        readEnvelopeOrThrow,
      ),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: ['agents'] });
    },
    onSettled: () => {
      void client.invalidateQueries({ queryKey });
    },
    retry: false,
  });
  const repair = useMutation({
    mutationFn: (launch: NonNullable<EngineStationToolsSetup['recommended']>) =>
      mutateJson(
        `${scope.apiBase}/acp/connections/${encodeURIComponent(id)}/recommended-setup`,
        'POST',
        { requestScope: scope },
        { id: launch.id, command: launch.command, args: launch.args },
      ).then(readEnvelopeOrThrow),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: ['acp-connections'] });
      void client.invalidateQueries({ queryKey: ['engine-connections'] });
    },
    onSettled: () => {
      void client.invalidateQueries({ queryKey });
    },
    retry: false,
  });
  return { query, enable, repair };
}
