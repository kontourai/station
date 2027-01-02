import type { NavigationActions } from '../contexts/NavigationContext';
import {
  formatSettingsMessage,
  localizedSettingsTargetLabel,
  type SettingsPaletteCommand,
  settingsPaletteCommands,
  settingsPlatformMessage,
} from '../views/settings/settings-catalog';
import {
  SETTINGS_DEEP_LINK_PATH,
  settingsDeepLinkParams,
} from '../views/settings/settings-deep-link';
import type { PaletteCommand } from './command-palette-utils';
import { SettingsGlyph, ShieldGlyph } from './icons/Glyph';

function settingsScopeDetail(
  scope: SettingsPaletteCommand['scope'],
  locale: Parameters<typeof formatSettingsMessage>[1],
) {
  switch (scope) {
    case 'station':
      return formatSettingsMessage('scopeStation', locale);
    case 'defaults':
      return formatSettingsMessage('scopeDefaults', locale);
    case 'account':
      return formatSettingsMessage('scopeAccount', locale);
    case 'personal':
      return formatSettingsMessage('scopePersonal', locale);
    case 'device':
      return formatSettingsMessage('scopeDevice', locale);
    case 'mixed':
      return formatSettingsMessage('scopeMixed', locale);
    case 'temporary':
      return formatSettingsMessage('scopeTemporary', locale);
    case 'informational':
      return formatSettingsMessage('scopeInformational', locale);
  }
}

export function buildSettingsCommands(
  options: Parameters<typeof settingsPaletteCommands>[0],
  locale: Parameters<typeof formatSettingsMessage>[1],
  navigate: NavigationActions['navigate'],
  showUnavailable: (notice: {
    label: string;
    stateLabel: string;
    reasonLabel: string;
  }) => void,
): PaletteCommand[] {
  const group = formatSettingsMessage('paletteGroup', locale);
  return settingsPaletteCommands(options).map((setting) => {
    const { highlight, id, label, unavailable, unavailableReason, view } =
      setting;
    const target = highlight
      ? localizedSettingsTargetLabel(highlight, locale)
      : typeof locale === 'string'
        ? label
        : locale.text(label);
    const unavailableDetail =
      unavailableReason && highlight
        ? settingsPlatformMessage(highlight, unavailableReason, locale)
        : undefined;
    return {
      id,
      label: highlight
        ? formatSettingsMessage('paletteTitle', locale, { target })
        : target,
      group,
      keywords: [...setting.keywords],
      matchContiguous: options.chatWorkspaceEnabled,
      icon: view === 'permissions' ? <ShieldGlyph /> : <SettingsGlyph />,
      detail:
        options.chatWorkspaceEnabled && id === 'settings:section:permissions'
          ? formatSettingsMessage('palettePermissions', locale)
          : highlight
            ? (unavailableDetail ?? settingsScopeDetail(setting.scope, locale))
            : formatSettingsMessage('paletteSection', locale, { target }),
      closeOnRun: !unavailable,
      disabled: unavailable,
      run: () => {
        if (unavailable) {
          showUnavailable({
            label: target || label,
            stateLabel: formatSettingsMessage('unavailableStatus', locale),
            reasonLabel: unavailableDetail ?? '',
          });
          return;
        }
        navigate(
          SETTINGS_DEEP_LINK_PATH,
          highlight ? settingsDeepLinkParams({ view, highlight }) : { view },
        );
      },
    };
  });
}
