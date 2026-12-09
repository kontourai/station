import {
  MODEL_PROVIDER_AMBIGUOUS_ACTION,
  MODEL_PROVIDER_AMBIGUOUS_OWNER_GUIDANCE,
} from '@kontourai/station-contracts/model-provider-ambiguous';
import type { CSSProperties } from 'react';
import { useNavigationOptional } from '../contexts/NavigationContext';
import { useProviderConfigurationAuthority } from '../hooks/useProviderConfigurationAuthority';

export function ProviderAmbiguityRecovery({
  environmentId,
  className,
  style,
}: {
  environmentId?: string | null;
  className?: string;
  style?: CSSProperties;
}) {
  const allowed = useProviderConfigurationAuthority(environmentId);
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
