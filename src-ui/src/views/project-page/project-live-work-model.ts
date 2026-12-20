import type { OrchestrationSessionSummary } from '@kontourai/station-sdk';
import type { AgentSummary } from '../../types';
import {
  matchesProjectFilter,
  partitionSessionLanes,
  type SessionLane,
  type SessionLaneId,
} from '../sessions/sessions-lane-model';

// Apply the Sessions list's live lanes to a single project.
const PROJECT_LIVE_LANE_IDS: readonly SessionLaneId[] = [
  'needsYou',
  'running',
  'idle',
];

interface ProjectLiveWorkInputs {
  sessions: readonly OrchestrationSessionSummary[];
  agents: AgentSummary[];
  now: number;
}

/**
 * The live lanes for one project, in the Sessions list's own reading order
 * (Needs you, Running, then Idle), each already sorted newest-first and each
 * omitted when empty.
 *
 * Scoped with `matchesProjectFilter`, the Sessions list's project predicate,
 * so an ambiguously-attributed session appears under EVERY candidate project
 * rather than being filed under an arbitrary winner — the same rule the
 * Sessions project filter applies, deliberately reused rather than restated.
 */
export function projectLiveLanes({
  sessions,
  agents,
  projectSlug,
  now,
}: ProjectLiveWorkInputs & { projectSlug: string }): SessionLane[] {
  const scoped = sessions.filter((session) =>
    matchesProjectFilter(session, projectSlug),
  );
  return partitionSessionLanes({ sessions: scoped, agents, now }).filter(
    (lane) => PROJECT_LIVE_LANE_IDS.includes(lane.id),
  );
}
