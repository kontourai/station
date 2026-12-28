import { isStationAgentIdentity } from '@kontourai/station-contracts/agent-identity';
import type { AppConfig } from '@kontourai/station-contracts/config';
import { engineDisplayLabel } from '@kontourai/station-contracts/engine-display';
import { Skeleton } from '../state';
import './CheckingAgent.css';

export const CHECKING_AGENT = 'Checking which Agent will start';

/** What a start box waits for before it can name its Agent. */
export function checkingAgentLabel(
  config:
    | Pick<AppConfig, 'newChatDefault' | 'builtinAgentEngineConnectionId'>
    | null
    | undefined,
): string {
  const agent = config?.newChatDefault?.agent;
  const engine =
    agent && !isStationAgentIdentity(agent)
      ? agent
      : config?.builtinAgentEngineConnectionId;
  const name = engine && engineDisplayLabel(engine);
  return name ? `Checking ${name}…` : CHECKING_AGENT;
}

/** Its place is empty at first; the words come only if it takes a while. */
export function CheckingAgent({
  label = CHECKING_AGENT,
  className = '',
}: {
  label?: string;
  className?: string;
}) {
  return (
    <span
      className={`checking-agent ${className}`}
      role="status"
      aria-label={label}
    >
      <Skeleton variant="line" width="9rem" />
      <span className="checking-agent__label" aria-hidden="true">
        {label}
      </span>
    </span>
  );
}
