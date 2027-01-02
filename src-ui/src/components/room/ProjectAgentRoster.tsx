import { agentHoldMessage } from '@kontourai/station-contracts/agent-stewardship';
import type { ApiRequestScope } from '@kontourai/station-sdk';
import { useSurfaceVisibilityFlags } from '../../hooks/useSurfaceVisibilityFlags';
import { Button } from '../Button';
import { PageSection } from '../PageSection';
import { StatusChip } from '../StatusChip';
import { Empty, ErrorState, SkeletonBlock } from '../state';
import { RoomAgentProfile } from './RoomAgentProfile';
import { useAgentStewardship } from './useAgentStewardship';
import './RoomAgentProfile.css';

/**
 * The Project's own Agents, who maintains each, and any that need an answer.
 * Hidden while there is nothing to say. With the preview off it still shows an
 * Agent someone already maintains or suspended, so a hold can be lifted.
 */
export default function ProjectAgentRoster({
  scope,
  projectSlug,
  requested = false,
}: {
  scope: ApiRequestScope;
  projectSlug: string;
  /** The person asked to see it, so an empty answer is shown too. */
  requested?: boolean;
}) {
  const preview = useSurfaceVisibilityFlags().has('task-collaboration');
  const enabled = preview || requested;
  const { supported, unread, pending, query, refresh } = useAgentStewardship(
    scope,
    projectSlug,
  );
  const failed = unread || query.isError;
  const rows = query.data?.filter(
    ({ stewardship }) => enabled || stewardship.revision > 0,
  );
  if (requested && supported === false)
    return <p role="status">Update this Station to see its Project agents.</p>;
  if (requested && pending)
    return <SkeletonBlock label="Loading Project agents" />;
  if (requested && !failed && !rows?.length)
    return (
      <Empty
        variant="compact"
        label="There are no visible agents in this Project."
      />
    );
  if (supported === false || (failed ? !enabled : !rows?.length)) return null;
  return (
    <PageSection title="Project agents">
      {failed ? (
        <ErrorState
          variant="compact"
          title="Couldn't load Project agents"
          action={<Button onClick={() => void refresh()}>Retry</Button>}
        />
      ) : (
        <ul className="project-agent-roster">
          {rows?.map(({ name, stewardship }) => (
            <li key={stewardship.agentId}>
              <RoomAgentProfile
                name={name}
                scope={scope}
                projectSlug={projectSlug}
                agentId={stewardship.agentId}
              />
              <span>
                <strong>{name}</strong>
                <span>
                  {stewardship.maintainer && !stewardship.maintainerLeftAt
                    ? `Maintained by ${stewardship.maintainer.display}`
                    : 'No maintainer'}
                </span>
              </span>
              {stewardship.may.includes('accept') ? (
                <StatusChip tone="caution">Needs your answer</StatusChip>
              ) : agentHoldMessage(stewardship) ? (
                <StatusChip tone="caution">
                  {stewardship.maintainerLeftAt
                    ? 'Needs a maintainer'
                    : 'Suspended'}
                </StatusChip>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </PageSection>
  );
}
