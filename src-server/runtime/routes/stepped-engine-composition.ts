/**
 * #5869: the one stepped-engine check production composes, shared by the
 * automation runtime (when a run starts), the rule routes (when a rule is
 * written) and the proposal routes (when an agent proposes one and when a
 * person confirms it), so all three give the same answer.
 */
import { runAsStationServer } from '../../security/station-server-scope.js';
import {
  createSteppedEngineCheck,
  type SteppedEngineCheck,
} from '../../services/automation/stepped-engine.js';
import { AgentCatalogRefreshingError } from '../../services/execution-target/execution-target-resolver.js';
import type { OrchestrationService } from '../../services/orchestration/orchestration-service.js';
import { resolveTaskDispatchAgentStart } from '../../tools/station-control-delegation.js';

export function composeSteppedEngineCheck(
  orchestrationService: OrchestrationService,
  projects: {
    listProjects(): ReadonlyArray<{
      readonly id: string;
      readonly slug: string;
    }>;
  },
): SteppedEngineCheck {
  return createSteppedEngineCheck({
    // The dispatch's own start resolution, in this Station's Environment:
    // the engine judged is the one a run would start on, and never one
    // chosen later or elsewhere.
    resolveEngine: (input) =>
      runAsStationServer(() =>
        resolveTaskDispatchAgentStart(input, orchestrationService),
      ),
    refreshing: (error) => error instanceof AgentCatalogRefreshingError,
    projectSlug: (projectId) => {
      try {
        return projects
          .listProjects()
          .find(({ id, slug }) => id === projectId || slug === projectId)?.slug;
      } catch {
        return undefined;
      }
    },
    engines: () => orchestrationService.steppedAutomationEngines(),
    engineName: (provider) => orchestrationService.engineDisplayName(provider),
  });
}
