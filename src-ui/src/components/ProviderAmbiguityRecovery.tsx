import { PAIRING_SCOPE_ORCHESTRATION_OPERATE } from '@kontourai/station-contracts/environment-security';
import {
  MODEL_PROVIDER_AMBIGUOUS_ACTION,
  MODEL_PROVIDER_AMBIGUOUS_OWNER_GUIDANCE,
} from '@kontourai/station-contracts/model-provider-ambiguous';
import { useAuthorityPersistence } from '../contexts/AuthorityPersistenceContext';
import { useNavigationOptional } from '../contexts/NavigationContext';
import { isPlainLeftClick } from '../utils/attentionOpen';

import './ProviderAmbiguityRecovery.css';

export type ProviderRecoveryTarget =
  | 'active-station'
  | { environmentId?: string | null };

export interface ProviderAmbiguityRecoveryProps {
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
