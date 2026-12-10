import { SETTINGS_CATALOG, type SettingsCatalogId } from './settings-catalog';
import {
  SETTINGS_DEEP_LINK_PATH,
  settingsDeepLinkUrl,
} from './settings-deep-link';

const AREAS: readonly {
  setting: SettingsCatalogId;
  title: string;
  openPage?: true;
}[] = [
  { setting: 'personal-all-engines-approval', title: 'Account' },
  { setting: 'theme', title: 'Appearance' },
  { setting: 'model-picker-preferences', title: 'Chat preferences' },
  { setting: 'chat-auto-float-browser', title: 'Chat layout' },
  { setting: 'show-estimated-costs', title: 'Estimated costs' },
  { setting: 'push-notifications', title: 'Notifications' },
  { setting: 'push-notifications', title: 'Sounds', openPage: true },
  { setting: 'speech-to-text', title: 'Voice' },
  { setting: 'keyboard-shortcuts', title: 'Keyboard shortcuts' },
  {
    setting: 'default-approval-mode',
    title: 'Permissions and safety',
    openPage: true,
  },
  { setting: 'default-workspace-isolation', title: 'Workspaces' },
  { setting: 'usage-telemetry', title: 'Privacy and data' },
  { setting: 'knowledge-conversation-history', title: 'Memory' },
  { setting: 'core-app-updates', title: 'Updates' },
];

export const SETTINGS_OVERVIEW_AREAS = AREAS.map(
  ({ setting, title, openPage }) => {
    const entry = SETTINGS_CATALOG.find(({ id }) => id === setting);
    if (!entry) throw new Error(`Unknown Settings target: ${setting}`);
    return {
      title,
      scope: entry.scope,
      href: openPage
        ? `${SETTINGS_DEEP_LINK_PATH}?view=${entry.section}`
        : settingsDeepLinkUrl({ view: entry.section, highlight: setting }),
    };
  },
);
