import { join } from 'node:path';
import {
  CHAT_CHANNEL_ADAPTER_VERSION,
  parseChatAppId,
} from '@kontourai/station-contracts/chat-app';
import {
  isCanonicalPluginId,
  type PluginOperationalContributionCatalog,
} from '@kontourai/station-contracts/plugin';
import { ChatAppCore } from '../chat-apps/chat-app-core.js';
import {
  ChatChannelAdapterRegistry,
  type HostConfiguredChatChannelAdapter,
} from '../chat-apps/chat-channel-adapter-registry.js';
import type { FeaturePreviewSelector } from '../feature-previews/feature-preview-registry.js';
import type { PackageMcpAdmissionJournal } from './package-mcp-admission.js';
import type { PluginBrowserRecovery } from './plugin-browser-recovery.js';
import {
  readPluginGrantRecord,
  readPluginGrantRecords,
} from './plugin-permissions.js';
import {
  capturePluginRuntimeArtifact,
  capturePluginRuntimeArtifactAsync,
  type PluginRuntimeArtifact,
} from './plugin-runtime-artifact.js';

const channelPermission = 'chat.channels.register';
const triggerPermission = 'automations.triggers.register';
const templatePermission = 'standing-agents.templates.register';

interface PluginOperationalContributionOptions {
  homeDir: string;
  journal: PackageMcpAdmissionJournal;
  recovery: PluginBrowserRecovery;
  preview: FeaturePreviewSelector;
}

export class PluginOperationalContributions {
  private readonly pluginsDir: string;

  constructor(private readonly options: PluginOperationalContributionOptions) {
    this.pluginsDir = join(options.homeDir, 'plugins');
  }

  previewEnabled(): boolean {
    return this.options.preview.select({
      enabled: () => true,
      disabled: () => false,
    });
  }

  private enabled(pluginId: string): boolean {
    return (
      !this.options.recovery.isBootRequested() &&
      !this.options.recovery.isDisabled(pluginId)
    );
  }

  createChatAppCore(
    adapters: readonly HostConfiguredChatChannelAdapter[] = [],
  ): ChatAppCore {
    const packages = new Map(
      adapters.map(({ id, contentDigest }) => {
        if (
          !parseChatAppId(id) ||
          !id.includes(':') ||
          !/^sha256:[0-9a-f]{64}$/.test(contentDigest)
        )
          throw new Error('Invalid host-configured chat channel adapter');
        return [id, contentDigest];
      }),
    );
    const registry = new ChatChannelAdapterRegistry(adapters, (id) => {
      const [pluginId, localId] = id.split(':', 2);
      const digest = packages.get(id);
      if (!this.previewEnabled() || !this.enabled(pluginId)) return false;
      try {
        const artifact = capturePluginRuntimeArtifact(
          this.pluginsDir,
          pluginId,
          this.options.journal,
        );
        if (
          !artifact ||
          artifact.digest !== digest ||
          !artifact.manifest.chatChannels?.some(
            (entry) =>
              entry.id === localId &&
              entry.version === CHAT_CHANNEL_ADAPTER_VERSION,
          )
        )
          return false;
        const grant = readPluginGrantRecord(this.options.homeDir, pluginId);
        return (
          grant.contentDigest === artifact.digest &&
          grant.permissions.includes(channelPermission) &&
          artifact.isSelected()
        );
      } catch {
        return false;
      }
    });
    return new ChatAppCore(this.options.homeDir, registry);
  }

  async list(): Promise<PluginOperationalContributionCatalog> {
    const catalog: PluginOperationalContributionCatalog = {
      automationTriggers: [],
      standingAgentTemplates: [],
    };
    if (!this.previewEnabled() || this.options.recovery.isBootRequested())
      return catalog;
    const initial = readPluginGrantRecords(this.options.homeDir);
    const observed: PluginRuntimeArtifact[] = [];
    for (const pluginId of [...initial.keys()].sort()) {
      const grant = initial.get(pluginId);
      if (
        !isCanonicalPluginId(pluginId) ||
        !this.enabled(pluginId) ||
        !grant?.contentDigest ||
        (!grant.permissions.includes(triggerPermission) &&
          !grant.permissions.includes(templatePermission))
      )
        continue;
      try {
        const artifact = await capturePluginRuntimeArtifactAsync(
          this.pluginsDir,
          pluginId,
          this.options.journal,
        );
        if (artifact) observed.push(artifact);
      } catch {
        // Unreadable, invalid, and retiring installations have no catalog entry.
      }
    }
    if (!this.previewEnabled()) return catalog;
    const current = readPluginGrantRecords(this.options.homeDir);
    for (const artifact of observed) {
      const { pluginId, manifest, digest } = artifact;
      const grant = current.get(pluginId);
      if (
        !this.enabled(pluginId) ||
        grant?.contentDigest !== digest ||
        !artifact.isSelected()
      )
        continue;
      if (grant.permissions.includes(triggerPermission)) {
        for (const entry of manifest.automationTriggers ?? [])
          catalog.automationTriggers.push({ pluginId, ...entry });
      }
      if (grant.permissions.includes(templatePermission)) {
        for (const entry of manifest.standingAgentTemplates ?? [])
          catalog.standingAgentTemplates.push({ pluginId, ...entry });
      }
    }
    return catalog;
  }
}
