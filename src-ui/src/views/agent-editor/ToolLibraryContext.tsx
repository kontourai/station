import type { ToolLibrarySource } from '@kontourai/station-contracts/tool-library';
import type { IntegrationViewModel } from '@kontourai/station-sdk';
import type { ToolLibraryClient } from '@kontourai/station-sdk/tool-library';
import { createContext, type ReactNode, useContext } from 'react';
import { getPathForView } from '../../app-shell/routing';
import {
  useApiBase,
  useHostRequestAuthorityScope,
} from '../../contexts/ApiBaseContext';
export const ToolLibraryClientContext = createContext<
  ToolLibraryClient | undefined
>(undefined);
export function useToolLibraryClient(): ToolLibraryClient {
  const client = useContext(ToolLibraryClientContext);
  if (!client) throw new Error('Tool library requires a Station connection.');
  return client;
}
export function StationToolLibraryProvider({
  children,
}: {
  children: ReactNode;
}) {
  const { apiBase } = useApiBase();
  const scope = useHostRequestAuthorityScope();
  return (
    <ToolLibraryClientContext.Provider
      value={{ apiBase, options: scope ? { requestScope: scope } : undefined }}
    >
      {children}
    </ToolLibraryClientContext.Provider>
  );
}

// The integration list names servers. Only the project catalogue confirms
// access and which installation currently owns that name.
export function agentToolPath(
  server: IntegrationViewModel | undefined,
  source: ToolLibrarySource | undefined,
  bound: string | undefined,
) {
  if (
    server?.kind !== 'mcp' ||
    server.builtin ||
    server.id === 'new' ||
    source?.kind !== 'integration' ||
    source.id !== server.id ||
    !source.installed ||
    !source.permitted ||
    !source.instanceId ||
    (bound !== undefined && bound !== source.instanceId)
  )
    return undefined;
  return getPathForView({
    type: 'connections-tool-edit',
    id: encodeURIComponent(server.id),
  });
}
