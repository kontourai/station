import { SETTINGS_CATALOG, type SettingsCatalogId } from './settings-catalog';
import { settingsDeepLinkUrl } from './settings-deep-link';

const AREAS = [
  { setting: 'personal-all-engines-approval', title: 'Account' },
  { setting: 'theme', title: 'Appearance' },
  { setting: 'model-picker-preferences', title: 'Chat preferences' },
  { setting: 'chat-auto-float-browser', title: 'Chat layout' },
  { setting: 'push-notifications', title: 'Notifications' },
  { setting: 'speech-to-text', title: 'Voice' },
  { setting: 'keyboard-shortcuts', title: 'Keyboard shortcuts' },
  { setting: 'default-approval-mode', title: 'Permissions and safety' },
  { setting: 'default-workspace-isolation', title: 'Workspaces' },
  { setting: 'usage-telemetry', title: 'Privacy and data' },
  { setting: 'knowledge-conversation-history', title: 'Memory' },
  { setting: 'core-app-updates', title: 'Updates' },
] as const satisfies readonly { setting: SettingsCatalogId; title: string }[];

export const SETTINGS_OVERVIEW_AREAS = AREAS.map(({ setting, title }) => {
  const entry = SETTINGS_CATALOG.find(({ id }) => id === setting);
  if (!entry) throw new Error(`Unknown Settings target: ${setting}`);
  return {
    title,
    scope: entry.scope,
    href: settingsDeepLinkUrl({ view: entry.section, highlight: setting }),
  };
});
