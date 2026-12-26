import { ModelNameContext } from '../contexts/ModelNameContext';
import { useCatalogModelLabel } from '../hooks/useCatalogModelLabel';
import { AgentsWorkspacePane } from './AgentsWorkspacePane';

/** The Agents pane on its own, outside a chat: names from the loaded lists. */
export function AgentsPaneWithModelNames() {
  const { resolveModelLabel } = useCatalogModelLabel();
  return (
    <ModelNameContext.Provider value={resolveModelLabel}>
      <AgentsWorkspacePane />
    </ModelNameContext.Provider>
  );
}
