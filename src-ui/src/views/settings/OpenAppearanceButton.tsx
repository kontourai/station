import { Button } from '../../components/Button';
import { useNavigation } from '../../contexts/NavigationContext';
import { useLocale } from '../../i18n/LocaleContext';
import { formatSettingsMessage } from './settings-catalog';
import { settingsPageForSection } from './settings-pages';

/**
 * Color theme, flavor and accent moved to the Appearance page. Settings keeps
 * a row for `theme` and `accent-color` that leads there, so its own search,
 * the palette's Settings targets and recorded `highlight=` links still land
 * on something that answers them.
 */
export function OpenAppearanceButton({
  section,
}: {
  section: 'theme' | 'accent';
}) {
  const locale = useLocale();
  const { navigate } = useNavigation();
  const path =
    section === 'theme' ? '/appearance' : `/appearance?section=${section}`;
  return (
    <Button {...locale.textProps} size="sm" onClick={() => navigate(path)}>
      {section === 'theme'
        ? formatSettingsMessage('openPage', locale, {
            page:
              locale.translation?.pages.appearance ??
              settingsPageForSection('appearance')!.title,
          })
        : formatSettingsMessage('chooseAccent', locale)}
    </Button>
  );
}
