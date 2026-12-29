import { Button } from '../Button';
import { LazyBoundary } from '../LazyBoundary';
import type { Profile } from './RoomAgentProfileDetails';
import { RoomAvatar } from './RoomAvatar';

const loadAgentProfile = () =>
  import('./AgentProfileTrigger').then(({ AgentProfileTrigger }) => ({
    default: AgentProfileTrigger,
  }));

export function RoomAgentProfile(props: Profile & { name: string }) {
  const avatar = <RoomAvatar name={props.name} agent />;
  return (
    <LazyBoundary
      load={loadAgentProfile}
      componentProps={{ ...props, children: avatar }}
      pending={avatar}
      unavailable={(action) => (
        <Button
          variant="ghost"
          className="room-avatar-retry"
          aria-label={`${action.label} to load the profile of ${props.name}`}
          title={`${action.label} to load the agent profile`}
          onClick={action.onClick}
        >
          {avatar}
        </Button>
      )}
      shareAcrossMounts
    />
  );
}
