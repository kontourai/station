import type { EngineId } from '@kontourai/station-contracts/agent-identity';
import { BrandIcon } from '../icons/BrandIcon';

export function ConnectionIcon({
  icon,
  name,
  id,
  engineId,
  size = 24,
}: {
  icon?: string;
  name?: string;
  id?: string;
  /** The engine whose bundled mark to draw in place of initials. */
  engineId?: EngineId | undefined;
  size?: number;
}) {
  return (
    <BrandIcon
      name={name ?? id ?? 'Engine'}
      id={id}
      {...(engineId ? { engineId } : {})}
      icon={icon}
      size={size}
    />
  );
}
