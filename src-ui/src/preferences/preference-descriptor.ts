import type { PortableSettingKey } from '@kontourai/station-contracts/account-preferences';
import type { AppConfig } from '@kontourai/station-contracts/config';
import type { DeviceSettings } from '@kontourai/station-contracts/device-settings';
import type { SettingsSectionId } from '../views/settings/settings-catalog-types';

export type PreferenceStorage =
  | { adapter: 'device'; key: keyof DeviceSettings; path?: readonly string[] }
  | { adapter: 'account'; key: PortableSettingKey; path?: readonly string[] }
  | { adapter: 'station-config'; key: keyof AppConfig }
  | {
      adapter: 'notification-preferences';
      field: 'agentNotifications' | 'quietHours';
    }
  | { adapter: 'none' };

type PreferenceControl =
  | { kind: 'switch' }
  | {
      kind: 'choice';
      look: 'segmented' | 'select';
      options: readonly { value: string; label: string; icon?: string }[];
    }
  | {
      kind: 'widget';
      widget: 'snooze-shortcuts' | 'notification-sounds' | 'push-this-device';
    }
  | { kind: 'link'; label: string };

export interface PreferenceDescriptor {
  id: string;
  label: string;
  help?: string;
  control: PreferenceControl;
  default?: unknown;
  scope: 'account' | 'device' | 'station' | 'project';
  storage: PreferenceStorage;
  section: SettingsSectionId;
  group?: string;
  searchWords?: readonly string[];
  availability?: {
    platform?: 'mobile' | 'desktop';
    operator?: true;
    developerTools?: true;
    previews?: readonly string[];
  };
  applies: 'now' | 'new-chats' | 'reload' | 'restart';
  reset?: 'row' | 'group' | 'none';
  movedTo?: { label: string; href: string; was: string };
  /** Catalog copy that predates the descriptor and remains part of the search index. */
  legacyCatalog?: {
    title?: string;
    keywords?: readonly string[];
    searchKeywords?: readonly string[];
  };
  /** The control lives on Appearance. Settings links keep their original URL shape. */
  destination?: 'appearance';
  appearance?: {
    radioName: string;
    placement?: 'body';
    fallbackToDefault?: true;
  };
}
