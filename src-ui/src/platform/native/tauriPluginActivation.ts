import type { PluginActivationContext } from '@kontourai/station-sdk';
import { createActivityPorts } from './audioActivity';
import type { ActivatablePlugin, NativeCapabilityStatus } from './types';

/**
 * Activate a locally installed desktop bundle with the device ports this host
 * reports. Lives in the desktop adapter's chunk so web startup never loads it.
 */
export function activateDesktopPlugin(
  plugin: ActivatablePlugin,
  apiBase: string,
  signal: AbortSignal,
  capability: NativeCapabilityStatus,
) {
  if (!plugin.activate) return;
  const lifetime = new AbortController();
  const context: PluginActivationContext = {
    apiBase,
    ...(capability.reportVerified !== false &&
    capability.state === 'permission-required'
      ? createActivityPorts(AbortSignal.any([signal, lifetime.signal]))
      : {}),
  };
  try {
    const dispose = plugin.activate(context);
    return () => {
      lifetime.abort();
      dispose?.();
    };
  } catch (error) {
    lifetime.abort();
    throw error;
  }
}
