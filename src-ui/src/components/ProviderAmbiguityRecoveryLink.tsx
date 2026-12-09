import { PAIRING_SCOPE_ORCHESTRATION_OPERATE } from '@kontourai/station-contracts/environment-security';
import {
  MODEL_PROVIDER_AMBIGUOUS_ACTION,
  MODEL_PROVIDER_AMBIGUOUS_OWNER_GUIDANCE,
} from '@kontourai/station-contracts/model-provider-ambiguous';
import type { CSSProperties } from 'react';
import { useAuthorityPersistence } from '../contexts/AuthorityPersistenceContext';
import { useNavigationOptional } from '../contexts/NavigationContext';

export default function ProviderAmbiguityRecoveryLink({
  environmentId,
  className,
  style,
}: {
  environmentId?: string | null;
  className?: string;
  style?: CSSProperties;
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
        if (
          !navigation ||
          event.metaKey ||
          event.ctrlKey ||
          event.shiftKey ||
          event.altKey
        )
          return;
        event.preventDefault();
        navigation.navigate(MODEL_PROVIDER_AMBIGUOUS_ACTION.href);
      }}
    >
      {MODEL_PROVIDER_AMBIGUOUS_ACTION.label}
    </a>
  );
}
