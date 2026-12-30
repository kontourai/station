import { PAIRING_SCOPE_ORCHESTRATION_OPERATE } from '@kontourai/station-contracts/environment-security';
import {
  AMBIGUOUS_AGENT_MODEL_CONNECTION_MESSAGE,
  AMBIGUOUS_DEFAULT_MODEL_CONNECTION_MESSAGE,
} from '@kontourai/station-contracts/managed-model-binding';
import {
  MODEL_PROVIDER_AMBIGUOUS_ACTION,
  MODEL_PROVIDER_AMBIGUOUS_CODE,
  MODEL_PROVIDER_AMBIGUOUS_OWNER_GUIDANCE,
  MODEL_PROVIDER_AMBIGUOUS_SUMMARY,
} from '@kontourai/station-contracts/model-provider-ambiguous';
import { useAuthorityPersistence } from '../contexts/AuthorityPersistenceContext';
import {
  isPlainLeftClick,
  useNavigationOptional,
} from '../contexts/NavigationContext';

import '../components/ProviderAmbiguityRecovery.css';

const refusal = {
  body: MODEL_PROVIDER_AMBIGUOUS_SUMMARY,
  recovery: 'providers',
} as const;

export function describeProviderDefaultFailure(text: string, code?: string) {
  if (code === MODEL_PROVIDER_AMBIGUOUS_CODE) return refusal;
  // Both producers used this generic relay code or no code before 4.16.
  // This history-only match never supplies delivery evidence.
  if (code !== undefined && code !== 'station_agent_turn_unavailable')
    return null;
  return text.includes(AMBIGUOUS_DEFAULT_MODEL_CONNECTION_MESSAGE) ||
    text.includes(AMBIGUOUS_AGENT_MODEL_CONNECTION_MESSAGE)
    ? refusal
    : null;
}

export type ProviderRecoveryTarget =
  | 'active-station'
  | { environmentId?: string | null };

interface ProviderAmbiguityRecoveryProps {
  target: ProviderRecoveryTarget;
  className?: string;
  onOpen?: (href: string) => void;
}

export function useCanManageProviders(target: ProviderRecoveryTarget): boolean {
  const { namespace, observation } = useAuthorityPersistence();
  return Boolean(
    namespace &&
      observation &&
      (target === 'active-station' ||
        target.environmentId === observation.environmentId) &&
      (observation.grant.kind === 'operator' ||
        observation.grant.grantedScopes.includes(
          PAIRING_SCOPE_ORCHESTRATION_OPERATE,
        )),
  );
}

export function ProviderAmbiguityRecovery({
  target,
  className,
  onOpen,
}: ProviderAmbiguityRecoveryProps) {
  const allowed = useCanManageProviders(target);
  const navigation = useNavigationOptional();
  if (!allowed)
    return (
      <span className="provider-ambiguity-guidance">
        {MODEL_PROVIDER_AMBIGUOUS_OWNER_GUIDANCE}
      </span>
    );
  return (
    <a
      href={MODEL_PROVIDER_AMBIGUOUS_ACTION.href}
      className={
        className
          ? `provider-ambiguity-link ${className}`
          : 'provider-ambiguity-link'
      }
      onClick={(event) => {
        event.stopPropagation();
        if ((!onOpen && !navigation) || !isPlainLeftClick(event)) return;
        event.preventDefault();
        if (onOpen) onOpen(MODEL_PROVIDER_AMBIGUOUS_ACTION.href);
        else navigation?.navigate(MODEL_PROVIDER_AMBIGUOUS_ACTION.href);
      }}
    >
      {MODEL_PROVIDER_AMBIGUOUS_ACTION.label}
    </a>
  );
}
