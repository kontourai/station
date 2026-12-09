import { PAIRING_SCOPE_ORCHESTRATION_OPERATE } from '@kontourai/station-contracts/environment-security';
import {
  MODEL_PROVIDER_AMBIGUOUS_ACTION,
  MODEL_PROVIDER_AMBIGUOUS_OWNER_GUIDANCE,
} from '@kontourai/station-contracts/model-provider-ambiguous';
import type { CSSProperties } from 'react';
import { useAuthorityPersistence } from '../contexts/AuthorityPersistenceContext';
import { useNavigationOptional } from '../contexts/NavigationContext';
import { isPlainLeftClick } from '../utils/attentionOpen';

export function ProviderAmbiguityRecovery({
  environmentId,
  className,
  style,
  onOpen,
}: {
  environmentId?: string | null;
  className?: string;
  style?: CSSProperties;
  onOpen?: (href: string) => void;
}) {
  const { namespace, observation } = useAuthorityPersistence();
  const allowed =
    namespace &&
    observation &&
    (environmentId === undefined ||
      environmentId === observation.environmentId) &&
    (observation.grant.kind === 'operator' ||
      observation.grant.grantedScopes.includes(
        PAIRING_SCOPE_ORCHESTRATION_OPERATE,
      ));
  const navigation = useNavigationOptional();
  if (!allowed) return <span>{MODEL_PROVIDER_AMBIGUOUS_OWNER_GUIDANCE}</span>;
  return (
    <a
      href={MODEL_PROVIDER_AMBIGUOUS_ACTION.href}
      className={className}
      style={style}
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
