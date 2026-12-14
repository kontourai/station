import type { ComponentProps } from 'react';
import type { AgentData } from '../../contexts/AgentsContext';
import { useDevicePresentation } from '../../hooks/useDevicePresentation';
import { ChatSetupHelper } from '../chat-start/ChatSetupHelper';

// Load the device projection and setup actions only for a blocked Agent.
export default function HomeChatSetupHelper({
  agent,
  onConnect,
  onRepair,
  ...props
}: Pick<
  ComponentProps<typeof ChatSetupHelper>,
  'connections' | 'busy' | 'onRepair' | 'onCheck'
> & {
  agent: AgentData;
  onConnect: () => void;
}) {
  const devicePresentation = useDevicePresentation();
  return (
    <ChatSetupHelper
      {...props}
      agents={[agent]}
      devicePresentation={devicePresentation}
      onRepair={onRepair}
      onSetup={(target) => (target ? onRepair(target, 'engines') : onConnect())}
      onModels={() => onRepair(agent, 'models')}
    />
  );
}
