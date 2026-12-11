import { DEFAULT_NOTIFICATION_SOUND_PREFERENCES } from '@kontourai/station-contracts/device-settings';
import {
  BLOCKING_INTERRUPTION_KINDS,
  INTERRUPTION_DEFAULTS,
  INTERRUPTION_KINDS,
  type InterruptionKind,
} from '@kontourai/station-contracts/interruptions';
import { defaultNotificationPreferences } from '@kontourai/station-contracts/notification-preferences';
import type { PreferenceDescriptor } from '../preference-descriptor';

export const pushNotifications = {
  id: 'push-notifications',
  label: 'Push to this device',
  help: 'Pop-ups also arrive when Station isn’t open.',
  scope: 'device',
  storage: {
    adapter: 'device',
    key: 'featureSettings',
    path: ['pushNotificationsEnabled'],
  },
  control: { kind: 'widget', widget: 'push-this-device' },
  default: false,
  section: 'notifications',
  group: 'This device',
  searchWords: ['push', 'web push', 'lock screen', 'phone alerts'],
  legacyCatalog: {
    title: 'Push notifications',
    keywords: ['inbox alerts'],
    searchKeywords: [],
  },
  applies: 'now',
  reset: 'none',
} as const satisfies PreferenceDescriptor;

const interruptionLabels: Record<InterruptionKind, string> = {
  approval: 'Needs your approval',
  'access-request': 'Access request',
  mention: 'Someone mentions you',
  'agent-message': 'Agent messages',
  'chat-finished': 'Chat finished',
  'chat-failed': 'Chat didn’t finish',
  'automation-failed': 'Automation didn’t work',
  'monitor-result': 'Monitor finished',
  'pull-request': 'Pull request feedback',
  'app-update': 'App updates',
  other: 'Everything else',
};
const popup = { value: 'popup', label: 'Pop up', icon: 'panel-top' };
const bell = { value: 'bell', label: 'Bell only', icon: 'bell' };
const off = { value: 'off', label: 'Off', icon: 'bell-off' };
const preview = { previews: ['interruptions-and-search'] };

export const notificationDescriptors: readonly PreferenceDescriptor[] = [
  pushNotifications,
  {
    id: 'notification-sounds',
    label: 'Notification sounds',
    control: { kind: 'widget', widget: 'notification-sounds' },
    scope: 'device',
    storage: {
      adapter: 'device',
      key: 'featureSettings',
      path: ['notificationSounds'],
    },
    default: DEFAULT_NOTIFICATION_SOUND_PREFERENCES,
    section: 'notifications',
    group: 'This device',
    applies: 'now',
    reset: 'none',
  },
  {
    id: 'notification-delivery',
    label: 'What can interrupt you',
    help: 'Agent messages that may reach push and your other devices. Everything stays in the Inbox.',
    control: {
      kind: 'choice',
      look: 'select',
      options: [
        { value: 'all', label: 'All' },
        { value: 'attention-only', label: 'Only requests and failures' },
        { value: 'off', label: 'Off' },
      ],
    },
    default: defaultNotificationPreferences().agentNotifications,
    scope: 'station',
    storage: {
      adapter: 'notification-preferences',
      field: 'agentNotifications',
    },
    section: 'notifications',
    searchWords: [
      'agent notifications',
      'push level',
      'mute agents',
      'quiet hours',
    ],
    applies: 'now',
  },
  ...INTERRUPTION_KINDS.map(
    (kind): PreferenceDescriptor => ({
      id: `interruption-${kind}`,
      label: interruptionLabels[kind],
      control: {
        kind: 'choice',
        look: 'segmented',
        options: BLOCKING_INTERRUPTION_KINDS.some(
          (blocking) => blocking === kind,
        )
          ? [popup, bell]
          : [popup, bell, off],
      },
      default: INTERRUPTION_DEFAULTS[kind],
      scope: 'account',
      storage: { adapter: 'account', key: 'interruptions', path: [kind] },
      section: 'notifications',
      group: 'When something happens',
      searchWords: [
        'popup',
        'bell',
        ...(kind === 'chat-finished' ? ['reply', 'done', 'turn ended'] : []),
      ],
      availability: preview,
      applies: 'now',
      reset: 'group',
    }),
  ),
  {
    id: 'snooze-shortcuts',
    label: 'Snooze shortcuts',
    control: { kind: 'widget', widget: 'snooze-shortcuts' },
    scope: 'account',
    storage: { adapter: 'account', key: 'snoozeShortcuts' },
    section: 'notifications',
    availability: preview,
    applies: 'now',
  },
];
