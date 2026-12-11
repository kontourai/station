import { SETTINGS_CATALOG, type SettingsCatalogId } from './settings-catalog';
import {
  SETTINGS_DEEP_LINK_PATH,
  settingsDeepLinkUrl,
} from './settings-deep-link';

const AREAS: readonly {
  setting: SettingsCatalogId;
  title: string;
  openPage?: true;
  group?: 'account' | 'device';
}[] = [
  { setting: 'account-status', title: 'Account' },
  { setting: 'theme', title: 'Theme' },
  { setting: 'push-notifications', title: 'Notifications', group: 'account' },
  {
    setting: 'keyboard-shortcuts',
    title: 'Keyboard shortcuts',
    group: 'account',
  },
  { setting: 'model-picker-preferences', title: 'Chat and voice' },
  {
    setting: 'show-estimated-costs',
    title: 'Show estimates',
    group: 'account',
  },
  { setting: 'chat-dock-position', title: 'Chat layout' },
  { setting: 'push-notifications', title: 'Sounds', openPage: true },
  { setting: 'speech-to-text', title: 'Voice input' },
  {
    setting: 'default-approval-mode',
    title: 'Permissions and safety',
    openPage: true,
  },
  { setting: 'default-workspace-isolation', title: 'Workspaces and terminals' },
  { setting: 'usage-telemetry', title: 'Privacy and data' },
  { setting: 'knowledge-conversation-history', title: 'Memory' },
  { setting: 'core-app-updates', title: 'Updates and backup' },
];

export const SETTINGS_OVERVIEW_AREAS = AREAS.map(
  ({ setting, title, openPage, group }) => {
    const entry = SETTINGS_CATALOG.find(({ id }) => id === setting);
    if (!entry) throw new Error(`Unknown Settings target: ${setting}`);
    return {
      title,
      scope: group ?? entry.scope,
      href: openPage
        ? `${SETTINGS_DEEP_LINK_PATH}?view=${entry.section}`
        : settingsDeepLinkUrl({ view: entry.section, highlight: setting }),
    };
  },
);
