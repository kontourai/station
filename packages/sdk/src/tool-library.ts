import type {
  AgentSpec,
  AgentStationToolsDraft,
  AgentStationToolsView,
} from '@kontourai/station-contracts/agent';
import type {
  AgentStewardshipCommand,
  AgentStewardshipResult,
  ProjectAgentStewardship,
  ProjectAgentTeamsView,
} from '@kontourai/station-contracts/agent-stewardship';
import type {
  OwnAccessView,
  ToolAccessRequest,
  ToolLibraryView,
} from '@kontourai/station-contracts/tool-library';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { hasCapability } from './capability';
import {
  type ClientRequestOptions,
  getJson,
  mutateJson,
  readEnvelopeOrThrow,
} from './client/http';
import { readPublicStationCapabilities } from './client/publicStationCapabilities';

export interface ToolLibraryClient {
  apiBase: string;
  principalId?: string;
  options?: ClientRequestOptions;
}
export async function readToolLibrary<T>(
  client: ToolLibraryClient,
  path: string,
  signal?: AbortSignal,
): Promise<T> {
  const response = await getJson(`${client.apiBase}/api/tool-library${path}`, {
    ...client.options,
    signal,
    maxResponseBytes: 2 * 1024 * 1024,
  });
  if (client.principalId && response.ok) {
    const envelope: { principalId?: unknown } = await response.clone().json();
    if (envelope.principalId !== client.principalId)
      throw new Error('Your account changed. Reopen this view.');
  }
  const result = await readEnvelopeOrThrow<T>(response);
  if (result === undefined) throw new Error('Tool access is unavailable.');
  return result;
}
export async function changeToolLibrary<T>(
  client: ToolLibraryClient,
  path: string,
  body: unknown,
  method = 'POST',
): Promise<T | undefined> {
  return readEnvelopeOrThrow<T>(
    await mutateJson(
      `${client.apiBase}/api/tool-library${path}`,
      method,
      { ...client.options, maxResponseBytes: 2 * 1024 * 1024 },
      body,
    ),
  );
}
function key(client: ToolLibraryClient, path: string) {
  return [
    'tool-library',
    client.apiBase,
    client.options?.requestScope?.authorityKey ?? 'unbound',
    client.principalId ?? 'unbound',
    path,
  ] as const;
}
export function useLibraryQuery<T>(
  client: ToolLibraryClient,
  path: string,
  enabled = true,
) {
  return useQuery({
    queryKey: key(client, path),
    queryFn: ({ signal }) => readToolLibrary<T>(client, path, signal),
    placeholderData: undefined,
    enabled,
    gcTime: 0,
    staleTime: 0,
    retry: false,
    refetchOnWindowFocus: true,
    refetchInterval: 5000,
  });
}
export const useOwnToolAccess = (client: ToolLibraryClient, enabled = true) =>
  useLibraryQuery<OwnAccessView>(client, '/access', enabled);
export const useToolLibrary = (
  client: ToolLibraryClient,
  project?: string,
  enabled = true,
) =>
  useLibraryQuery<ToolLibraryView>(
    client,
    `/catalog${project ? `?project=${encodeURIComponent(project)}` : ''}`,
    enabled,
  );
export const useToolRequests = (
  client: ToolLibraryClient,
  project?: string,
  enabled = true,
) =>
  useLibraryQuery<ToolAccessRequest[]>(
    client,
    `/requests${project ? `?project=${encodeURIComponent(project)}` : ''}`,
    enabled,
  );
export const useProjectAuthoredAgents = (
  client: ToolLibraryClient,
  project: string,
  enabled = true,
) =>
  useLibraryQuery<Array<{ slug: string; projectId: string; spec: AgentSpec }>>(
    client,
    `/projects/${encodeURIComponent(project)}/agents`,
    enabled,
  );
/** #6397: the Project Agents this caller may see, with who maintains each. */
export const useProjectAgentStewardship = (
  client: ToolLibraryClient,
  project: string,
  enabled = true,
) =>
  useLibraryQuery<ProjectAgentStewardship[]>(
    client,
    `/projects/${encodeURIComponent(project)}/stewardship`,
    enabled,
  );
export const useProjectAgentTeams = (
  client: ToolLibraryClient,
  project: string,
  enabled = true,
) =>
  useLibraryQuery<ProjectAgentTeamsView>(
    client,
    `/projects/${encodeURIComponent(project)}/teams`,
    enabled,
  );
/** The Station checks the caller, the revision and the person named again. */
export function changeAgentStewardship(
  client: ToolLibraryClient,
  project: string,
  agent: string,
  command: AgentStewardshipCommand,
) {
  return changeToolLibrary<AgentStewardshipResult>(
    client,
    `/projects/${encodeURIComponent(project)}/agents/${encodeURIComponent(agent)}/stewardship`,
    command,
  );
}
/**
 * #6397: whether this Station serves maintainers and saved teams. An older
 * one answers those paths 404, the same as a missing Project.
 */
export function useAgentStewardshipSupport(
  client: ToolLibraryClient,
  enabled = true,
) {
  const scope = client.options?.requestScope;
  return useQuery({
    queryKey: [
      'agent-stewardship-support',
      client.apiBase,
      scope?.authorityKey ?? 'unbound',
    ] as const,
    queryFn: async () => {
      const handshake = await readPublicStationCapabilities(client.apiBase);
      // Unread is not "unsupported": the caller can retry it.
      if (!handshake) throw new Error('Couldn’t reach this Station.');
      return hasCapability(handshake, 'agentStewardship');
    },
    enabled,
    staleTime: 60_000,
    retry: false,
  });
}
/**
 * #6067: what a new chat on an Agent gets from its Station tools server, as
 * the Station decides it. `draft` carries the editor's unsaved choices.
 * `null` means this Station cannot answer: it predates the read, or has no
 * such Agent.
 */
export async function readAgentStationTools(
  client: ToolLibraryClient,
  slug: string,
  draft?: AgentStationToolsDraft,
  signal?: AbortSignal,
): Promise<AgentStationToolsView | null> {
  const query = draft
    ? `?draft=${encodeURIComponent(JSON.stringify(draft))}`
    : '';
  const response = await getJson(
    `${client.apiBase}/agents/${encodeURIComponent(slug)}/station-tools${query}`,
    { ...client.options, signal },
  );
  if (response.status === 404) return null;
  return (await readEnvelopeOrThrow<AgentStationToolsView>(response)) ?? null;
}
export function useAgentStationTools(
  client: ToolLibraryClient,
  slug: string,
  draft?: AgentStationToolsDraft,
  enabled = true,
) {
  const draftKey = draft ? JSON.stringify(draft) : '';
  return useQuery({
    queryKey: [
      ...key(client, `/agents/${slug}/station-tools`),
      draftKey,
    ] as const,
    queryFn: ({ signal }) => readAgentStationTools(client, slug, draft, signal),
    placeholderData: undefined,
    enabled: enabled && slug.length > 0,
    gcTime: 0,
    staleTime: 0,
    retry: false,
    refetchOnWindowFocus: true,
  });
}
export function useToolLibraryChange(client: ToolLibraryClient) {
  const queryClient = useQueryClient();
  return useMutation({
    gcTime: 0,
    mutationFn: ({
      path,
      body,
      method,
    }: {
      path: string;
      body: unknown;
      method?: string;
    }) => changeToolLibrary(client, path, body, method),
    onSuccess: async () => {
      await queryClient.invalidateQueries({
        queryKey: ['tool-library', client.apiBase],
      });
      await queryClient.invalidateQueries({ queryKey: ['integrations'] });
      await queryClient.invalidateQueries({ queryKey: ['attention'] });
    },
  });
}
