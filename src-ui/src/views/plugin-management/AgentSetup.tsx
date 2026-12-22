import { useAgentsQuery } from '@kontourai/station-sdk';
import { agentFixRoute } from '../../components/AgentReadinessCell';
import { Button } from '../../components/Button';
import { ErrorState, SkeletonBlock } from '../../components/state';
import { useNavigation } from '../../contexts/NavigationContext';
import './AgentSetup.css';

export function AgentSetup({ plugin }: { plugin: string }) {
  const agents = useAgentsQuery();
  const { navigate } = useNavigation();
  if (agents.isError)
    return (
      <ErrorState
        variant="compact"
        title="Couldn’t check agents"
        action={<Button onClick={() => void agents.refetch()}>Retry</Button>}
      />
    );
  if (agents.catalogState === 'reconciling')
    return <SkeletonBlock count={1} label="Checking agents" />;
  return agents.data
    ?.filter((agent) => agent.plugin === plugin && agent.available === false)
    .map((agent) => {
      const fix = agentFixRoute(agent);
      const models = fix === 'models';
      return (
        <div className="app-agent-setup" key={agent.slug}>
          <span>
            <strong>{agent.name || agent.slug}</strong> ·{' '}
            {models
              ? 'This agent needs a model.'
              : agent.unavailableReason || 'Unavailable'}
          </span>
          <Button
            onClick={() =>
              navigate(
                models
                  ? '/connections/models'
                  : `/agents/${encodeURIComponent(agent.slug)}`,
              )
            }
          >
            {models ? 'Connect a model' : 'View agent'}
          </Button>
        </div>
      );
    });
}
