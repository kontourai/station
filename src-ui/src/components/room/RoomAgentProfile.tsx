import { Button } from '../Button';
import { LazyBoundary } from '../LazyBoundary';
import type { Profile } from './RoomAgentProfileDetails';
import { RoomAvatar } from './RoomAvatar';
import './RoomAgentProfile.css';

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
      unavailable={(retry) => (
        <Button
          variant="ghost"
          className="room-agent-profile-trigger"
          aria-label={`Retry loading profile for ${props.name}`}
          title="Retry loading agent profile"
          onClick={retry}
        >
          {avatar}
        </Button>
      )}
      shareAcrossMounts
    />
  );
}
