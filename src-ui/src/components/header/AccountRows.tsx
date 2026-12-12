import { useNavigationActions } from '../../contexts/NavigationContext';
import { StationToolLibraryProvider } from '../../views/agent-editor/ToolLibraryContext';
import {
  ChartGlyph,
  EditGlyph,
  QuestionGlyph,
  SettingsGlyph,
  ShieldGlyph,
} from '../icons/Glyph';
import { MyAccessPanel } from '../profile/MyAccessPanel';
import { useAccountIdentity } from './AccountIdentity';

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
  const { name, avatar } = useAccountIdentity();
  const { navigate } = useNavigationActions();
  const go = onNavigate ?? navigate;
  const rows = [
    ['My account', <EditGlyph key="account" />, '/profile'],
    ['Usage & insights', <ChartGlyph key="chart" />, '/profile?section=usage'],
    [
      'Access & permissions',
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
        <StationToolLibraryProvider>
          <MyAccessPanel compact />
        </StationToolLibraryProvider>
      </div>
      {rows.map(([label, icon, path]) => (
        <button
          key={label}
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
          {label}
        </button>
      ))}
    </>
  );
}
