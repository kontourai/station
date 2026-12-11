import type { PreferenceDescriptor } from '../preference-descriptor';

function appearance<const Id extends string>(
  id: Id,
  preference: Omit<PreferenceDescriptor, 'id' | 'section' | 'applies'>,
) {
  return { ...preference, id, section: 'appearance', applies: 'now' } as const;
}

export const appearanceDescriptors = {
  theme: appearance('theme', {
    label: 'Theme',
    help: 'Switch light and dark here. System mode and color themes are on the Appearance page.',
    scope: 'account',
    storage: { adapter: 'account', key: 'theme' },
    control: {
      kind: 'choice',
      look: 'segmented',
      options: [
        { value: 'light', label: 'Light' },
        { value: 'dark', label: 'Dark' },
        { value: 'system', label: 'System' },
      ],
    },
    searchWords: ['color theme', 'flavor', 'palette', 'appearance'],
    legacyCatalog: {
      keywords: ['mode', 'dark', 'light', 'system', 'catppuccin'],
    },
  }),
  'haptic-feedback': appearance('haptic-feedback', {
    label: 'Haptic feedback',
    help: 'Vibrate while replies stream and when you copy, pair, or confirm a destructive action.',
    scope: 'device',
    storage: { adapter: 'device', key: 'hapticsEnabled' },
    control: { kind: 'switch' },
    availability: { platform: 'mobile' },
    reset: 'none',
    legacyCatalog: {},
  }),
  'terminal-screen-reader': appearance('terminal-screen-reader', {
    label: 'Terminal screen reader mode',
    help: 'Keep a text copy of each terminal for screen readers and announce new output.',
    scope: 'device',
    storage: { adapter: 'device', key: 'terminalScreenReader' },
    control: { kind: 'switch' },
    reset: 'none',
    legacyCatalog: {
      keywords: ['accessibility', 'a11y', 'voiceover', 'nvda', 'announce'],
    },
  }),
  'accent-color': appearance('accent-color', {
    label: 'Accent color',
    help: 'Choose an accent on the Appearance page.',
    scope: 'account',
    storage: { adapter: 'account', key: 'accentColor' },
    control: { kind: 'link', label: 'Open Appearance' },
    searchWords: ['named accent', 'theme accent', 'appearance'],
    legacyCatalog: {},
  }),
  density: appearance('density', {
    label: 'Density',
    help: 'Comfortable reads at 13px. Compact reads at 12.5px and tightens spacing to fit more.',
    scope: 'account',
    storage: { adapter: 'account', key: 'density' },
    control: {
      kind: 'choice',
      look: 'segmented',
      options: [
        { value: 'comfortable', label: 'Comfortable' },
        { value: 'compact', label: 'Compact' },
      ],
    },
    appearance: { radioName: 'appearance-density', fallbackToDefault: true },
    destination: 'appearance',
  }),
  motion: appearance('motion', {
    label: 'Motion',
    help: 'System follows this device. Reduced keeps animation to a minimum.',
    scope: 'account',
    storage: { adapter: 'account', key: 'motion' },
    control: {
      kind: 'choice',
      look: 'segmented',
      options: [
        { value: 'system', label: 'System' },
        { value: 'reduce', label: 'Reduced' },
      ],
    },
    appearance: { radioName: 'appearance-motion', fallbackToDefault: true },
    destination: 'appearance',
  }),
  'chat-answer-width': appearance('chat-answer-width', {
    label: 'Answer width',
    help: 'Space available to assistant answers.',
    scope: 'account',
    storage: { adapter: 'account', key: 'chatAnswerWidth' },
    control: {
      kind: 'choice',
      look: 'segmented',
      options: [
        { value: 'comfortable', label: 'Comfortable' },
        { value: 'wide', label: 'Wide' },
        { value: 'full', label: 'Full width' },
      ],
    },
    appearance: { radioName: 'appearance-answer-width', placement: 'body' },
    destination: 'appearance',
  }),
} as const;
