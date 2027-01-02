import { useConnections } from '@kontourai/station-connect';
import { useOwnToolAccess } from '@kontourai/station-sdk/tool-library';
import { useState, useSyncExternalStore } from 'react';
import { Button } from '../components/Button';
import {
  ACCOUNT_TITLES,
  useAccountIdentity,
} from '../components/header/AccountIdentity';
import {
  BellGlyph,
  FolderGlyph,
  InboxGlyph,
  MonitorGlyph,
  PeopleGlyph,
  SettingsGlyph,
  ShieldGlyph,
  SunGlyph,
  TimeGlyph,
} from '../components/icons/Glyph';
import { UserDetailModal } from '../components/modals/UserDetailModal';
import { PageHeaderScope, usePageHeader } from '../components/page-frame';
import { MyAccessPanel } from '../components/profile/MyAccessPanel';
import { StationPeoplePanel } from '../components/profile/StationPeoplePanel';
import { ToolRequestsPanel } from '../components/profile/ToolRequestsPanel';
import { SignInBadge } from '../components/SignInBadge';
import {
  navigationStore,
  useNavigationActions,
} from '../contexts/NavigationContext';
import {
  StationToolLibraryProvider,
  useToolLibraryClient,
} from '../views/agent-editor/ToolLibraryContext';
import { stationSectionPath } from '../views/station/station-sections';
import { StationPicker } from './StationPicker';
import { UsageExplorer } from './UsageExplorer';
import './AccountWorkspace.css';

function section() {
  const value = new URLSearchParams(window.location.search).get('section');
  return value === 'usage' || value === 'access' ? value : 'account';
}
export function AccountWorkspace() {
  const { activeConnection } = useConnections();
  const page = useSyncExternalStore(navigationStore.subscribe, section);
  const title = ACCOUNT_TITLES[page];
  usePageHeader({ title, subtitle: '' });
  return (
    <PageHeaderScope>
      <div className="profile-page">
        <div className="account-workspace">
          {page === 'account' ? (
            <Identity />
          ) : (
            <StationToolLibraryProvider>
              <StationView key={activeConnection?.id} page={page} />
            </StationToolLibraryProvider>
          )}
        </div>
      </div>
    </PageHeaderScope>
  );
}

function Identity() {
  const { user, name, avatar, waiting, fromApp } = useAccountIdentity();
  const { navigate } = useNavigationActions();
  const [lookup, setLookup] = useState(false);
  return (
    <>
      <section className="profile-card account-identity">
        <div className="account-banner">
          <span className="account-avatar" aria-hidden="true">
            {avatar}
          </span>
          <div className="account-person">
            {fromApp && (
              // An App can answer late: what it brings has its room already.
              <div className="account-person__room" aria-hidden="true">
                <h2>&nbsp;</h2>
                <Button variant="ghost">@</Button>
                <p>&nbsp;</p>
                <p>&nbsp;</p>
              </div>
            )}
            <div className="account-person__shown">
              <h2>{waiting ?? name}</h2>
              {user?.alias && (
                <Button variant="ghost" onClick={() => setLookup(true)}>
                  @{user.alias}
                </Button>
              )}
              {user?.title && <p>{user.title}</p>}
              {user?.email && <p>{user.email}</p>}
            </div>
          </div>
        </div>
        <div className={fromApp ? 'account-sign-in' : undefined}>
          <SignInBadge />
        </div>
      </section>
      <section className="profile-card account-links">
        <h2>Personal preferences</h2>
        <p>
          <TimeGlyph /> Device time zone ·{' '}
          {Intl.DateTimeFormat().resolvedOptions().timeZone}
        </p>
        {[
          {
            label: 'Account preferences',
            icon: SettingsGlyph,
            open: () =>
              navigate('/settings', { section: 'account-preferences' }),
          },
          {
            label: 'Appearance',
            icon: SunGlyph,
            open: () => navigate('/appearance'),
          },
          {
            label: 'Notifications',
            icon: BellGlyph,
            open: () => navigate('/settings', { section: 'notifications' }),
          },
        ].map(({ label, icon: Icon, open }) => (
          <Button key={label} variant="ghost" onClick={open}>
            <Icon />
            <span>{label}</span> →
          </Button>
        ))}
      </section>
      {lookup && user?.alias && (
        <UserDetailModal alias={user.alias} onClose={() => setLookup(false)} />
      )}
    </>
  );
}

function StationView({ page }: { page: 'usage' | 'access' }) {
  const client = useToolLibraryClient();
  const access = useOwnToolAccess(client);
  const station = access.isError ? undefined : access.data?.station;
  const operator = station?.operator === true;
  const { navigate } = useNavigationActions();
  const [tab, setTab] = useState('My access');
  const projects = access.isError
    ? []
    : (access.data?.projects.filter(
        (p) =>
          p.role === 'operator' || p.role === 'admin' || p.role === 'owner',
      ) ?? []);
  const tabs = [
    'My access',
    ...(projects.length ? ['Projects'] : []),
    ...(operator ? ['People', 'Devices', 'Requests'] : []),
  ];
  const current = tabs.includes(tab) && !access.isError ? tab : 'My access';
  if (page === 'usage')
    return <UsageExplorer operator={operator} station={station?.name} />;
  return (
    <>
      {station && (
        <div className="account-banner">
          <span className="account-scope-icon">
            <ShieldGlyph />
          </span>
          <div>
            <small>Current Station</small>
            <h2>{station.name}</h2>
          </div>
          <div className="account-role">{operator ? 'Operator' : 'Member'}</div>
        </div>
      )}
      <StationPicker section="access" />
      <nav className="account-views" aria-label="Access views">
        {tabs.map((label) => (
          <Button
            key={label}
            variant={current === label ? 'primary' : 'ghost'}
            aria-pressed={current === label}
            onClick={() => setTab(label)}
          >
            {
              {
                'My access': <ShieldGlyph />,
                Projects: <FolderGlyph />,
                People: <PeopleGlyph />,
                Devices: <MonitorGlyph />,
                Requests: <InboxGlyph />,
              }[label]
            }
            {label}
          </Button>
        ))}
      </nav>
      {current === 'My access' && <MyAccessPanel projectsOnly />}
      {current === 'Projects' && (
        <section className="profile-card">
          <h2>Project memberships</h2>
          <p>Review roles and sharing in each project's access settings.</p>
          {projects.map((project) => (
            <Button
              key={project.id}
              variant="ghost"
              onClick={() =>
                navigate(
                  '/projects/' + encodeURIComponent(project.slug) + '/settings',
                  { section: 'access' },
                )
              }
            >
              {project.name} · {project.role} →
            </Button>
          ))}
        </section>
      )}
      {current === 'People' && (
        <section className="profile-card">
          <Button onClick={() => navigate(stationSectionPath('people'))}>
            Manage people and roles →
          </Button>
          <StationPeoplePanel />
        </section>
      )}
      {current === 'Devices' && (
        <section className="profile-card">
          <h2>Devices with access</h2>
          <p>
            Review connected devices, change permissions or revoke access on{' '}
            {station?.name}.
          </p>
          <Button onClick={() => navigate(stationSectionPath('devices'))}>
            Manage devices →
          </Button>
        </section>
      )}
      {current === 'Requests' && <ToolRequestsPanel />}
    </>
  );
}
