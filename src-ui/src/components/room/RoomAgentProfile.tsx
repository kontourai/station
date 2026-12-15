import { AgentProfileTrigger } from './AgentProfileTrigger';
import type { Profile } from './RoomAgentProfileDetails';
import { RoomAvatar } from './RoomAvatar';

export function RoomAgentProfile(props: Profile & { name: string }) {
  return (
    <AgentProfileTrigger {...props}>
      <RoomAvatar name={props.name} agent />
    </AgentProfileTrigger>
  );
}
