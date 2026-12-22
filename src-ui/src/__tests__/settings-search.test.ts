import { DEVICE_SETTINGS_REGISTRY } from '@kontourai/station-contracts/device-settings';
import { APP_SETTINGS_REGISTRY } from '@kontourai/station-contracts/settings-registry';
import { describe, expect, test } from 'vitest';
import { buildSettingsCommands } from '../components/command-palette-settings';
import { rankCommands } from '../components/command-palette-utils';
import es from '../i18n/catalog.es';
import { pseudoLocalize } from '../i18n/pseudo';
import {
  matchingSettingsRows,
  SETTINGS_CATALOG,
  settingsPaletteCommands,
} from '../views/settings/settings-catalog';

const SETTINGS_REGISTRY_BY_KEY = new Map(
  [...APP_SETTINGS_REGISTRY, ...DEVICE_SETTINGS_REGISTRY].map((entry) => [
    String(entry.key),
    entry,
  ]),
);

describe('settings catalog search', () => {
  test('empty and unknown queries match nothing', () => {
    expect(matchingSettingsRows('')).toEqual([]);
    expect(matchingSettingsRows('zzz-not-a-real-term')).toEqual([]);
  });

  test('titles, descriptions, and raw config keys find their catalog row', () => {
    expect(
      matchingSettingsRows('Default region').map(({ id }) => id),
    ).toContain('default-region');
    expect(matchingSettingsRows('terminalShell').map(({ id }) => id)).toContain(
      'terminal-shell',
    );
    expect(matchingSettingsRows('obsidian').map(({ id }) => id)).toContain(
      'personal-knowledge-store',
    );
    expect(matchingSettingsRows('trustedConsentOrigin')).toEqual([]);
    expect(
      matchingSettingsRows('trustedConsentOrigin', {
        experimentalStationRoutesEnabled: true,
        chatWorkspaceEnabled: true,
      }).map(({ id, scope }) => ({ id, scope })),
    ).toEqual([{ id: 'station-routes', scope: 'station' }]);
  });

  test.each([
    'username and password',
    'social login',
    'passkey',
    'OIDC',
    'Project sharing',
  ])('%s finds the Station sign-in controls', (term) => {
    expect(matchingSettingsRows(term).map(({ id }) => id)).toContain(
      'local-accounts',
    );
  });

  test('every catalog title finds its own exact row', () => {
    for (const entry of SETTINGS_CATALOG) {
      // Explicitly admit every conditional row for this search contract.
      expect(
        matchingSettingsRows(entry.title, {
          isOperator: true,
          developerToolsEnabled: true,
          experimentalTrustEnabled: true,
          experimentalStationRoutesEnabled: true,
          chatWorkspaceEnabled: true,
          projectSharingSettingEnabled: true,
        }).map(({ id }) => id),
        entry.id,
      ).toContain(entry.id);
    }
  });

  // `help` is the consequence sentence the registry row renders beside its
  // control, so it is the wording somebody types when they remember what a
  // setting DOES and not what it is called. "quieter" occurs in exactly one
  // help string (`logLevel`) and, as the first assertion proves, nowhere in
  // any title, keyword, config key, registry label or registry description —
  // so a match on it can only have come from the help text. Without that
  // first assertion the case would pass on any corpus that happened to
  // contain the word for some other reason.
  const HELP_ONLY_TERM = 'quieter';

  test('help text is searchable, and the term proving it is help-only', () => {
    const nonHelpCorpus = SETTINGS_CATALOG.flatMap((entry) => [
      entry.id,
      entry.title,
      entry.section,
      ...(entry.keywords ?? []),
      ...(entry.searchKeywords ?? []),
      ...(entry.configKeys ?? []).flatMap((key) => {
        const definition = SETTINGS_REGISTRY_BY_KEY.get(key);
        return definition
          ? [key, definition.label, definition.description]
          : [key];
      }),
    ])
      .join(' ')
      .toLowerCase();
    expect(nonHelpCorpus).not.toContain(HELP_ONLY_TERM);

    expect(
      SETTINGS_REGISTRY_BY_KEY.get('logLevel')?.help.toLowerCase(),
    ).toContain(HELP_ONLY_TERM);
    expect(
      matchingSettingsRows(HELP_ONLY_TERM, { isOperator: true }).map(
        ({ id }) => id,
      ),
    ).toEqual(['log-level']);
  });

  test('the palette answers the same help-only query the search does', () => {
    const command = settingsPaletteCommands({
      isMobile: false,
      isDesktop: false,
    }).find((entry) => entry.id === 'settings:log-level');
    expect(
      command?.keywords.join(' ').toLowerCase().includes(HELP_ONLY_TERM),
    ).toBe(true);
  });

  test('projects stable settings commands from the catalog without DOM text', () => {
    const desktop = settingsPaletteCommands({
      isMobile: false,
      isDesktop: false,
    });
    expect(
      desktop.find(({ id }) => id === 'settings:experimental-language'),
    ).toMatchObject({
      view: 'appearance',
      highlight: 'experimental-language',
    });
    expect(matchingSettingsRows('العربية').map(({ id }) => id)).toContain(
      'experimental-language',
    );
    const hiddenIds = [
      'experimental-account',
      'experimental-flow',
      'experimental-readiness',
      'experimental-trust',
      'experimental-station-routes',
      'experimental-station-updates',
      'experimental-sheet-gestures',
      'experimental-inbox-row-actions',
      'experimental-linked-pull-requests',
      'surface-trust',
      'station-routes',
      'chat-return-behavior',
      'reply-signature',
      // Rendered only while the Project sharing setting preview is on.
      'project-sharing',
      // Hidden for the first release: shown only with Developer tools on.
      'device-setup',
      'device-hosts',
      'device-helper-url',
      // Operator-only: offered once the palette has proof of the operator.
      'computer-access',
    ];
    for (const id of hiddenIds) {
      expect(desktop.map((command) => command.id)).not.toContain(
        `settings:${id}`,
      );
      expect(matchingSettingsRows(id).map((entry) => entry.id)).not.toContain(
        id,
      );
    }
    expect(desktop).toHaveLength(SETTINGS_CATALOG.length - hiddenIds.length);
    expect(matchingSettingsRows('Return in chat')).toEqual([]);
    expect(
      matchingSettingsRows('Return in chat', {
        chatWorkspaceEnabled: true,
      }).map(({ id }) => id),
    ).toEqual(['chat-return-behavior']);
    expect(
      matchingSettingsRows('Reply signature', {
        chatWorkspaceEnabled: true,
      }).map(({ id }) => id),
    ).toEqual(['reply-signature']);
    expect(
      matchingSettingsRows('Project sharing with local accounts', {
        projectSharingSettingEnabled: true,
      }).map(({ id }) => id),
    ).toEqual(['project-sharing']);
    expect(
      settingsPaletteCommands({
        isMobile: false,
        isDesktop: false,
        projectSharingSettingEnabled: true,
      }).find((command) => command.id === 'settings:project-sharing'),
    ).toEqual(
      expect.objectContaining({ view: 'system', highlight: 'project-sharing' }),
    );
    expect(desktop.find((command) => command.id === 'settings:theme')).toEqual(
      expect.objectContaining({ view: 'appearance', highlight: 'theme' }),
    );
    expect(
      desktop.find((command) => command.id === 'settings:haptic-feedback'),
    ).toEqual(expect.objectContaining({ unavailable: true }));
    expect(
      settingsPaletteCommands({ isMobile: true, isDesktop: false }).find(
        (command) => command.id === 'settings:haptic-feedback',
      )?.unavailable,
    ).toBeUndefined();
  });

  test('projects the desktop-only update row with its honest unavailability', () => {
    const unavailable = settingsPaletteCommands({
      isMobile: false,
      isDesktop: false,
    }).find((command) => command.id === 'settings:desktop-app-updates');
    expect(unavailable).toEqual(
      expect.objectContaining({
        unavailable: true,
        unavailableReason: 'desktop',
      }),
    );
    expect(
      settingsPaletteCommands({ isMobile: false, isDesktop: true }).find(
        (command) => command.id === 'settings:desktop-app-updates',
      )?.unavailable,
    ).toBeUndefined();
  });

  test('keeps export and import authority truthful across Station and device data', () => {
    expect(
      settingsPaletteCommands({ isMobile: false, isDesktop: false }).find(
        (command) => command.id === 'settings:backup-restore',
      ),
    ).toEqual(expect.objectContaining({ scope: 'mixed' }));
  });

  test('localized Settings search and palette keep English lookups and stable destinations', () => {
    const locale = { locale: 'es-MX', translation: es };
    expect(
      matchingSettingsRows('Taman\u0303o del texto', { locale }).map(
        (row) => row.id,
      ),
    ).toEqual(['text-size']);
    expect(
      matchingSettingsRows('Text size', { locale }).some(
        (row) => row.id === 'text-size',
      ),
    ).toBe(true);
    expect(
      matchingSettingsRows('Vista previa del idioma', { locale }).map(
        (row) => row.id,
      ),
    ).toEqual(['experimental-language']);
    const commands = buildSettingsCommands(
      { isMobile: false, isDesktop: false },
      locale,
      () => undefined,
      () => undefined,
    );
    for (const query of ['Tamaño del texto', 'Text size']) {
      expect(rankCommands(query, commands)).toContainEqual(
        expect.objectContaining({
          id: 'settings:text-size',
          label: 'Ajustes: Tamaño del texto',
        }),
      );
    }
  });

  test('retains English title search terms when palette labels are pseudo-localized', () => {
    const commands = buildSettingsCommands(
      {
        isMobile: false,
        isDesktop: false,
        isOperator: true,
        developerToolsEnabled: true,
        experimentalTrustEnabled: true,
        experimentalStationRoutesEnabled: true,
        chatWorkspaceEnabled: true,
        projectSharingSettingEnabled: true,
      },
      { locale: 'en-XA' },
      () => undefined,
      () => undefined,
    );
    const accounts = commands.find(
      ({ id }) => id === 'settings:local-accounts',
    );
    expect(accounts?.label).toContain(pseudoLocalize('Accounts and sign-in'));
    for (const entry of SETTINGS_CATALOG) {
      expect(rankCommands(entry.title, commands).map(({ id }) => id)).toContain(
        `settings:${entry.id}`,
      );
    }
  });

  test('marks read-only and session-only targets with explicit authority', () => {
    const commands = settingsPaletteCommands({
      isMobile: false,
      isDesktop: false,
    });
    expect(
      commands.find((command) => command.id === 'settings:deployed-build'),
    ).toEqual(expect.objectContaining({ scope: 'informational' }));
    expect(
      commands.find((command) => command.id === 'settings:message-context'),
    ).toEqual(expect.objectContaining({ scope: 'temporary' }));
  });

  test('the Settings search hides the operator-only section from a collaborator', () => {
    // #2067. The section renders only when the SERVER agrees the caller is
    // the operator, so offering a jump to it otherwise sends a collaborator
    // to an anchor that is not in the document. Absent `isOperator` reads as
    // "not known to be" — the fail-closed direction.
    expect(
      matchingSettingsRows('plugin visibility').map((entry) => entry.id),
    ).not.toContain('plugin-visibility');
    expect(
      matchingSettingsRows('plugin visibility', { isOperator: true }).map(
        (entry) => entry.id,
      ),
    ).toContain('plugin-visibility');
  });

  test('Device hosts is offered by the palette only with Developer tools on and the operator read answered', () => {
    const ids = (options: {
      isOperator?: boolean;
      developerToolsEnabled?: boolean;
    }) =>
      settingsPaletteCommands({
        isMobile: false,
        isDesktop: false,
        ...options,
      }).map((command) => command.id);
    // No answer (a 403 or a 500 on the operator read leaves it undefined).
    expect(ids({ developerToolsEnabled: true })).not.toContain(
      'settings:device-hosts',
    );
    expect(
      ids({ developerToolsEnabled: true, isOperator: false }),
    ).not.toContain('settings:device-hosts');
    // An answer without Developer tools is still not enough.
    expect(ids({ isOperator: true })).not.toContain('settings:device-hosts');
    expect(ids({ developerToolsEnabled: true, isOperator: true })).toContain(
      'settings:device-hosts',
    );
  });

  test('the palette still offers plugin visibility, because it holds no operator fact until asked', () => {
    // Filtering on a fact the palette cannot have removed the entry for
    // EVERYONE including the operator — a capability removal dressed as a
    // fix. It is offered here exactly as `answer-shares` is, which is
    // credential-gated the same way.
    expect(
      settingsPaletteCommands({ isMobile: false, isDesktop: false }).map(
        (command) => command.id,
      ),
    ).toContain('settings:plugin-visibility');
  });
});
