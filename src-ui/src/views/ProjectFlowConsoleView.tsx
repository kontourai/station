import { FlowRunConsole } from '../components/flow/FlowRunConsole';
import './page-layout.css';

export interface ProjectFlowConsoleViewProps {
  projectSlug: string;
  /** `?run=` deep-link target — gate items in the attention inbox preselect a run. */
  runId?: string;
}

/**
 * Deterministic route for the Flow run console
 * (`/projects/:slug/flow-console` — mirrors the `project-session-board`
 * routing precedent). The attention inbox's gate items (archive#612)
 * deep-link here with `?run=` so a route-back, blocked, or
 * exception-pending decision lands directly on its run, instead of
 * whichever run happens to sort first.
 */
export function ProjectFlowConsoleView({
  projectSlug,
  runId,
}: ProjectFlowConsoleViewProps) {
  return (
    <div className="pane-host">
      <FlowRunConsole projectSlug={projectSlug} initialRunId={runId} />
    </div>
  );
}
