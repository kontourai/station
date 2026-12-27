import {
  ENGINE_INSTALL_FAILURE_KINDS,
  ENGINE_INSTALL_TOOLS,
  type EngineInstallTerminalSetup,
  type EngineStationToolsSetup,
  type GitInstallPlan,
  type GitReadiness,
} from '@kontourai/station-contracts/acp';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback } from 'react';
import { z } from 'zod';
import {
  type ApiRequestScope,
  getJson,
  mutateJson,
  readEnvelopeOrThrow,
} from './client/http';

export type { GitInstallPlan };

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
  preparing: z.string().nullable().optional(),
  operation: z.string().optional(),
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

/**
 * How long a start may take to answer. On Windows Station first asks the
 * system for its own programs, and a cold PowerShell needs most of a minute.
 */
const START_TIMEOUT_MS = 4 * 60_000;

/**
 * An installer and what became of it, as the host says. Its view hands out the
 * number (`operation`) for the next start; a host too old to do so gets one
 * from the caller. `follow` keeps asking, also when nothing runs yet.
 */
export function useEngineInstallTerminal(
  id: string,
  scope: ApiRequestScope,
  { follow = false }: { follow?: boolean } = {},
) {
  const queryClient = useQueryClient();
  const queryKey = key(scope, id, 'installer');
  const query = useQuery({
    queryKey,
    queryFn: () =>
      read(
        `${base(scope, id)}?failureKinds=${ENGINE_INSTALL_FAILURE_KINDS.join(',')}`,
        scope,
        installSchema,
      ),
    retry: false,
    gcTime: 0,
    // What a view remembers of an installer is old when it opens.
    refetchOnMount: 'always',
    // One failed read is no news about the installer: it is asked again.
    refetchInterval: ({ state: { data, status } }) => {
      const active =
        Boolean(data?.preparing) ||
        ['running', 'starting'].includes(data?.terminal?.status ?? '');
      if (!active && !follow) return false;
      return active && status !== 'error' ? 1000 : 3000;
    },
  });
  const start = useMutation({
    mutationFn: ({
      command,
      operationId,
    }: {
      command: string;
      operationId: string;
    }) =>
      mutateJson(
        base(scope, id),
        'POST',
        { requestScope: scope, timeoutMs: START_TIMEOUT_MS },
        { command, operationId },
      ).then((value) =>
        body(value, z.object({ terminal: terminalSchema.nullable() })),
      ),
    onSettled: () => queryClient.invalidateQueries({ queryKey }),
    retry: false,
  });
  const stop = useMutation({
    // Without a terminal: what this person started, before Station answered.
    mutationFn: (target: { terminalId?: string; operationId: string }) =>
      mutateJson(
        base(scope, id),
        'DELETE',
        { requestScope: scope },
        target,
      ).then(readEnvelopeOrThrow),
    onSettled: () => queryClient.invalidateQueries({ queryKey }),
    retry: false,
  });
  return { query, start, stop };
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

/** The queries that ask about a Project's folder or its repository. */
const FOLDER_READS = [
  'projects',
  'coding-repos',
  'git-status',
  'git-branches',
  'git-log',
  'coding-diff',
  'coding-changes',
];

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
    arrived: useCallback(() => {
      for (const read of FOLDER_READS)
        void client.invalidateQueries({ queryKey: [read] });
    }, [client]),
  };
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
