import type { AgentConnectionView } from '@kontourai/station-contracts/tool';
import { StationUiError } from './StationUiError';

/** Whole-connection saves carry configured names while the host keeps the values. */
export function engineSettingsForSave(
  config: AgentConnectionView['config'],
): AgentConnectionView['config'] {
  if (Object.hasOwn(config, 'env')) {
    throw new StationUiError(
      'Update this Station to edit an engine with saved environment values.',
    );
  }
  const publicKeys = Object.keys(config).filter(
    (key) => key !== 'env' && key !== 'args',
  );
  return Object.fromEntries(publicKeys.map((key) => [key, config[key]]));
}
