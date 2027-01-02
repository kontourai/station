import type { SettingsSectionId } from './settings-catalog';

/** Topics organize navigation; each row keeps its own persistence authority. */
export const SETTINGS_PAGES = [
  {
    id: 'general',
    title: 'General',
    sections: ['account-preferences', 'agent-runs'],
  },
  {
    id: 'permissions',
    title: 'Permissions and safety',
    sections: ['permissions'],
  },
  { id: 'appearance', title: 'Appearance', sections: ['appearance'] },
  { id: 'chat', title: 'Chat', sections: ['chat'] },
  { id: 'voice', title: 'Voice', sections: ['voice'] },
  {
    id: 'alerts',
    title: 'Notifications',
    sections: ['notifications'],
  },
  {
    id: 'keyboard-shortcuts',
    title: 'Keyboard shortcuts',
    sections: ['keyboard-shortcuts'],
  },
  {
    id: 'devices',
    title: 'Devices',
    sections: ['pairing', 'station-routes'],
  },
  {
    id: 'privacy',
    title: 'Privacy & sharing',
    sections: ['telemetry', 'plugin-visibility'],
    behind: ['usage-numbers', 'answer-shares', 'own-monitoring'],
  },
  { id: 'knowledge', title: 'Your knowledge', sections: ['knowledge'] },
  {
    id: 'advanced',
    title: 'Advanced',
    sections: [
      'system',
      'feature-previews',
      'github-automations',
      'browser-devices',
      'computer-access',
      'device-hosts',
      'host-runtime',
      'sources',
      'diagnostics',
      'developer-tools',
    ],
  },
  { id: 'about', title: 'About', sections: ['about'] },
] as const satisfies readonly {
  id: string;
  title: string;
  sections: readonly SettingsSectionId[];
  /** One click further: reached from a row of this page, not shown on it. */
  behind?: readonly SettingsSectionId[];
}[];

export function settingsPageForSection(section: string) {
  return SETTINGS_PAGES.find((page) =>
    [...page.sections, ...('behind' in page ? page.behind : [])].some(
      (id) => id === section,
    ),
  );
}

/** The page a section is one click behind, for its way back. */
export function settingsPageBehind(section: string) {
  return SETTINGS_PAGES.find(
    (page) => 'behind' in page && page.behind.some((id) => id === section),
  );
}

export function settingsSectionsForView(view: string): readonly string[] {
  return SETTINGS_PAGES.find((page) => page.id === view)?.sections ?? [view];
}
