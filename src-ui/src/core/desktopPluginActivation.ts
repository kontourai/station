import type { PluginActivationContext } from '@kontourai/station-sdk';
import { createActivityPorts } from '../platform/native/audioActivity';
import { desktopPluginBundleUrl } from '../platform/native/pluginBundleUrl';
import type { NativePlatformAdapter } from '../platform/native/types';
import type { PluginBundleExports } from './PluginRegistry';

/** Loaded only for trusted, locally installed desktop bundles. */
export function desktopPlugin(
  apiBase: string,
  name: string,
  signal: AbortSignal,
  platform: Partial<Pick<NativePlatformAdapter, 'capability'>>,
) {
  return {
    async assetUrl(asset: 'bundle.js' | 'bundle.css') {
      const url = await desktopPluginBundleUrl(apiBase, name, asset);
      if (!url)
        throw new Error(
          'This desktop app cannot load plugins from that address.',
        );
      return url;
    },
    activate(plugin: PluginBundleExports) {
      if (!plugin.activate) return;
      const lifetime = new AbortController();
      const capability = platform.capability?.('audio-input-activity');
      const context: PluginActivationContext = {
        apiBase,
        ...(capability &&
        capability.reportVerified !== false &&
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
    },
  };
}
