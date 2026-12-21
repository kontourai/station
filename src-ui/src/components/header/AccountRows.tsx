import { useNavigationActions } from '../../contexts/NavigationContext';
import { useLocale } from '../../i18n/LocaleContext';
import {
  ChartGlyph,
  EditGlyph,
  QuestionGlyph,
  SettingsGlyph,
  ShieldGlyph,
} from '../icons/Glyph';
import { useAccountIdentity } from './AccountIdentity';
import { ACCOUNT_TITLES } from './utils';

export function AccountRows({
  initials,
  close,
  help,
  onNavigate,
  menu = false,
}: {
  initials: string;
  close: () => void;
  help: () => void;
  onNavigate?: (path: string) => void;
  menu?: boolean;
}) {
  const locale = useLocale();
  const { name, avatar } = useAccountIdentity();
  const { navigate } = useNavigationActions();
  const go = onNavigate ?? navigate;
  const rows = [
    [ACCOUNT_TITLES.account, <EditGlyph key="account" />, '/profile'],
    [
      ACCOUNT_TITLES.usage,
      <ChartGlyph key="chart" />,
      '/profile?section=usage',
    ],
    [
      ACCOUNT_TITLES.access,
      <ShieldGlyph key="access" />,
      '/profile?section=access',
    ],
    ['Settings', <SettingsGlyph key="settings" />, '/settings'],
    ['Help & feedback', <QuestionGlyph key="help" />, null],
  ] as const;
  return (
    <>
      <div className="account-menu-summary">
        <span
          className="app-toolbar__overflow-initials account-menu-avatar"
          aria-hidden="true"
        >
          {avatar || initials}
        </span>
        <strong>{name}</strong>
      </div>
      {rows.map(([label, icon, path]) => (
        <button
          key={label}
          {...locale.textProps}
          type="button"
          role={menu ? 'menuitem' : undefined}
          className="menu-row account-menu-item"
          onClick={(event) => {
            event.stopPropagation();
            close();
            if (path) go(path);
            else help();
          }}
        >
          <span className="menu-row__glyph" aria-hidden="true">
            {icon}
          </span>
          {locale.builtIn(label)}
        </button>
      ))}
    </>
  );
}
