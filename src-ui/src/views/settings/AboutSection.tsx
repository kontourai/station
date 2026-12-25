import { useQuery } from '@tanstack/react-query';
import { type MouseEvent, useId, useState } from 'react';
import { buildInfo, verifiedBuildLabel } from '../../build-info';
import { Button } from '../../components/Button';
import { DisclosureToggle } from '../../components/DisclosureToggle';
import { InfoGlyph } from '../../components/icons/Glyph';
import { Empty, ErrorState, SkeletonList } from '../../components/state';
import { openExternalLink } from '../../platform/openExternalLink';
import { usePlatformProfile } from '../../platform/PlatformProfileContext';
import { InstalledAppBuildProvenance } from './BuildProvenance';
import { CopyValue, SettingDetails } from './SettingDetails';
import { SettingsPageRow as PageRow } from './SettingsPageRow';
import { SettingsSection } from './SettingsSection';
import { settingsRow } from './settings-catalog';
import './AboutSection.css';

/** Written next to index.html by `scripts/vite-third-party-licenses.ts`. */
const THIRD_PARTY_LICENSES_URL = '/third-party-licenses.json';

const PRIVACY_POLICY_URL = 'https://kontourai.io/privacy/station/';
const SUPPORT_URL = 'https://kontourai.io/support/';
const STATION_LICENSE_URL =
  'https://github.com/kontourai/station/blob/main/LICENSE';

interface ThirdPartyPackage {
  name: string;
  version: string;
  license: string;
  repository?: string;
  text?: string;
}

const CHANNEL_LABELS = {
  stable: 'Stable',
  nightly: 'Nightly',
  dev: 'Development',
} as const;

async function fetchThirdPartyLicenses(): Promise<ThirdPartyPackage[]> {
  const response = await fetch(THIRD_PARTY_LICENSES_URL, {
    cache: 'no-cache',
  });
  if (!response.ok)
    throw new Error(`License list unavailable (HTTP ${response.status})`);
  const body = (await response.json()) as { packages?: unknown };
  if (!Array.isArray(body.packages))
    throw new Error('License list is malformed');
  return body.packages as ThirdPartyPackage[];
}

function ExternalLink({ href, children }: { href: string; children: string }) {
  // A plain anchor would navigate the native webview away from Station.
  const open = (event: MouseEvent<HTMLAnchorElement>) => {
    event.preventDefault();
    void openExternalLink(href);
  };
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" onClick={open}>
      {children}
    </a>
  );
}

function OpenSourceLicenses() {
  const [expanded, setExpanded] = useState(false);
  const [filter, setFilter] = useState('');
  const regionId = useId();
  const licenses = useQuery({
    queryKey: ['third-party-licenses'],
    queryFn: fetchThirdPartyLicenses,
    enabled: expanded,
    staleTime: Number.POSITIVE_INFINITY,
    retry: false,
  });
  const needle = filter.trim().toLowerCase();
  const shown = (licenses.data ?? []).filter(
    (entry) =>
      !needle ||
      entry.name.toLowerCase().includes(needle) ||
      entry.license.toLowerCase().includes(needle),
  );
  return (
    <PageRow
      {...settingsRow('open-source-licenses')}
      description="Packages bundled in this app and their licenses."
    >
      <DisclosureToggle
        expanded={expanded}
        onToggle={() => setExpanded((open) => !open)}
        controls={regionId}
        className="about__toggle"
      >
        {licenses.data
          ? `${licenses.data.length} packages`
          : 'Bundled packages'}
      </DisclosureToggle>
      {expanded && (
        <div id={regionId} className="about__licenses">
          {licenses.isPending && (
            <SkeletonList count={4} withIcon={false} label="Loading licenses" />
          )}
          {licenses.isError && (
            <ErrorState
              variant="compact"
              title="License list unavailable"
              description="Only release builds include it."
              action={
                <Button
                  variant="secondary"
                  onClick={() => void licenses.refetch()}
                >
                  Retry
                </Button>
              }
            />
          )}
          {licenses.data && (
            <>
              <input
                type="search"
                className="about__licenses-filter"
                placeholder="Filter packages"
                aria-label="Filter open source packages"
                value={filter}
                onChange={(event) => setFilter(event.target.value)}
              />
              {shown.length === 0 ? (
                <Empty
                  variant="compact"
                  label={needle ? 'No matching packages' : 'No packages listed'}
                />
              ) : (
                <ul className="about__license-list">
                  {shown.map((entry) => (
                    <li key={`${entry.name}@${entry.version}`}>
                      <details className="about__license">
                        <summary>
                          <span className="about__license-name">
                            {entry.name}
                          </span>{' '}
                          <span className="about__license-meta">
                            {entry.version} · {entry.license}
                          </span>
                        </summary>
                        {entry.repository && (
                          <p className="about__license-source">
                            <ExternalLink href={entry.repository}>
                              {entry.repository}
                            </ExternalLink>
                          </p>
                        )}
                        {entry.text ? (
                          <pre className="about__license-text">
                            {entry.text}
                          </pre>
                        ) : (
                          <p className="settings__field-hint">
                            No license file included.
                          </p>
                        )}
                      </details>
                    </li>
                  ))}
                </ul>
              )}
            </>
          )}
        </div>
      )}
    </PageRow>
  );
}

/** App version, open source notices and legal links. Local to this build. */
export function AboutSection({
  onOpenSection,
}: {
  onOpenSection: (section: string) => void;
}) {
  const platform = usePlatformProfile();
  const channel = platform.channel ? CHANNEL_LABELS[platform.channel] : null;
  return (
    <SettingsSection icon={<InfoGlyph />} title="About" id="section-about">
      <PageRow
        {...settingsRow('app-version')}
        description={
          verifiedBuildLabel
            ? `${platform.productName ?? 'Station'} ${buildInfo.version}${channel ? ` · ${channel}` : ''}`
            : 'Development build'
        }
      >
        <SettingDetails summary="Build details">
          {verifiedBuildLabel && (
            <>
              <p>Commit of this app:</p>
              <CopyValue label="commit" value={buildInfo.commit} />
            </>
          )}
          {platform.isTauri && (
            <InstalledAppBuildProvenance
              build={platform.clientBuild}
              development={platform.isDevBuild}
            />
          )}
          <p>
            <Button
              variant="ghost"
              tone="link"
              onClick={() => onOpenSection('system')}
            >
              Build of the connected Station
            </Button>
          </p>
        </SettingDetails>
        <div className="about__links">
          <Button
            variant="secondary"
            onClick={() => onOpenSection('diagnostics')}
          >
            Diagnostics
          </Button>
        </div>
      </PageRow>
      <OpenSourceLicenses />
      <PageRow {...settingsRow('legal')}>
        <ul className="about__legal" aria-label="Legal links">
          <li>
            <ExternalLink href={PRIVACY_POLICY_URL}>
              Privacy policy
            </ExternalLink>
          </li>
          <li>
            <ExternalLink href={STATION_LICENSE_URL}>
              License (Apache 2.0)
            </ExternalLink>
          </li>
          <li>
            <ExternalLink href={SUPPORT_URL}>Support</ExternalLink>
          </li>
        </ul>
      </PageRow>
    </SettingsSection>
  );
}
