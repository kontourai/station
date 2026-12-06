import { engineId as toEngineId } from '@kontourai/station-contracts/agent-identity';
import { useMemo } from 'react';
import { useCustomizeDetailHeader } from '../../views/CustomizeSectionFrame';
import { CustomizeDetailTitle } from '../../views/customize/CustomizeDetailTitle';
import { BrandIcon } from '../icons/BrandIcon';

/**
 * Names an Add engine step in the Customize frame's header: the engine's mark
 * and name as the one title, and the step's sentence under it. The step itself
 * draws no title or card. A custom engine has no name or mark yet, so it is
 * titled "Custom engine".
 */
export function EngineStepHeader({
  engine,
  subtitle,
}: {
  engine?: {
    id: string;
    name: string;
    engineId?: ReturnType<typeof toEngineId>;
    icon?: string;
  };
  subtitle?: string;
}) {
  const id = engine?.id;
  const name = engine?.name;
  const engineId = engine?.engineId;
  const icon = engine?.icon;
  const detail = useMemo(
    () => ({
      title:
        id && name ? (
          <CustomizeDetailTitle
            icon={
              <BrandIcon
                name={name}
                id={id}
                {...(engineId ? { engineId } : {})}
                {...(icon ? { icon } : {})}
                size={24}
              />
            }
            name={name}
          />
        ) : (
          'Custom engine'
        ),
      subtitle,
    }),
    [id, name, engineId, icon, subtitle],
  );
  useCustomizeDetailHeader(detail);
  return null;
}
