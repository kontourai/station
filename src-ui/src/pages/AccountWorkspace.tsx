import { AuthStatusBadge } from '@kontourai/station-sdk';
import { useOwnToolAccess } from '@kontourai/station-sdk/tool-library';
import { useState, useSyncExternalStore } from 'react';
import { Button } from '../components/Button';
import { useAccountIdentity } from '../components/header/AccountIdentity';
import { UserDetailModal } from '../components/modals/UserDetailModal';
import {
  PageHeaderScope,
  useIsPageFramed,
  usePageHeader,
} from '../components/page-frame';
import { MyAccessPanel } from '../components/profile/MyAccessPanel';
import { StationPeoplePanel } from '../components/profile/StationPeoplePanel';
import { ToolRequestsPanel } from '../components/profile/ToolRequestsPanel';
import {
  navigationStore,
  useNavigationActions,
} from '../contexts/NavigationContext';
import {
  StationToolLibraryProvider,
  useToolLibraryClient,
} from '../views/agent-editor/ToolLibraryContext';
import { stationSectionPath } from '../views/station/station-sections';
import { PersonalPreferences } from './PersonalPreferences';
import { UsageExplorer } from './UsageExplorer';
import './AccountWorkspace.css';

function section() {
  const value = new URLSearchParams(window.location.search).get('section');
  return value === 'usage' || value === 'access' ? value : 'account';
}
export function AccountWorkspace() {
  const page = useSyncExternalStore(navigationStore.subscribe, section);
  const title = {
    account: 'My account',
    usage: 'Usage & insights',
    access: 'Access & permissions',
  }[page];
  const framed = useIsPageFramed();
  usePageHeader({ title, subtitle: '' });
  return (
    <PageHeaderScope>
      <div className="profile-page">
        <div className="account-workspace">
          {!framed && <h1>{title}</h1>}
          {page === 'account' ? (
            <Identity />
          ) : (
            <StationToolLibraryProvider>
              <StationView page={page} />
            </StationToolLibraryProvider>
          )}
        </div>
      </div>
    </PageHeaderScope>
  );
}

function Identity() {
  const { user, name, avatar, key } = useAccountIdentity();
  const { navigate } = useNavigationActions();
  const [lookup, setLookup] = useState(false);
  return (
    <>
      <section className="profile-card">
        <div className="account-line">
          <span className="account-avatar" aria-hidden="true">
            {avatar}
          </span>
          <div>
            <h2>{name}</h2>
            {user?.alias && (
              <Button variant="ghost" onClick={() => setLookup(true)}>
                @{user.alias}
              </Button>
            )}
            {user?.title && <p>{user.title}</p>}
            {user?.email && <p>{user.email}</p>}
          </div>
        </div>
        <AuthStatusBadge expanded />
        {user?.alias && <PersonalPreferences key={key} />}
      </section>
      <section className="profile-card">
        <h2>Personal preferences</h2>
        <p>
          Device time zone · {Intl.DateTimeFormat().resolvedOptions().timeZone}
        </p>
        {Object.entries({
          'account-preferences': 'Account preferences',
          appearance: 'Appearance',
          notifications: 'Notifications',
        }).map(([key, label]) => (
          <Button
            key={key}
            variant="ghost"
            onClick={() => navigate('/settings', { section: key })}
          >
            {label} →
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
      <nav className="account-line" aria-label="Access views">
        {tabs.map((label) => (
          <Button
            key={label}
            variant={current === label ? 'primary' : 'ghost'}
            aria-pressed={current === label}
            onClick={() => setTab(label)}
          >
            {label}
          </Button>
        ))}
      </nav>
      {current === 'My access' && <MyAccessPanel />}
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
