import {
  STATION_RELEASE_HISTORY_URL,
  useStationReleaseHistoryQuery,
} from '@kontourai/station-sdk/release-notes-query';
import { Field, Select } from '@kontourai/ui/react';
import { useId, useState } from 'react';
import { releaseVersionLabel } from '../../lib/releaseVersionLabel';
import { Button } from '../Button';
import { DisclosureToggle } from '../DisclosureToggle';
import { Empty, ErrorState, SkeletonBlock } from '../state';
import { Tabs, tabElementId, tabPanelElementId } from '../Tabs';
import { PublishedNotes, ReleaseNotes, releasesFor } from './ReleaseNotes';
import './Updates.css';

/** One product whose notes Updates can show: the app or the server. */
export interface ReleaseNotesSource {
  key: 'app' | 'server';
  label: string;
  /** Whether its notes are published as desktop releases. */
  nativeApp: boolean;
  installed?: string | null;
  available?: string | null;
  /** Notes the updater shipped with the available version, if any. */
  availableNotes?: string | null;
}

function SourceNotes({
  source,
  active,
}: {
  source: ReleaseNotesSource;
  active: boolean;
}) {
  const id = useId();
  const [selected, setSelected] = useState('');
  const history = useStationReleaseHistoryQuery(active);
  const pinned = [
    source.available && {
      value: `version:${source.available}`,
      version: source.available,
      label: `${releaseVersionLabel(source.available)} · Available`,
    },
    source.installed &&
      source.installed !== source.available && {
        value: `version:${source.installed}`,
        version: source.installed,
        label: `${releaseVersionLabel(source.installed)} · Installed`,
      },
  ].filter((entry) => !!entry);
  const releases = releasesFor(history.data, source.key)?.filter(
    (entry) => !pinned.some((pin) => pin.version === entry.version),
  );
  const value =
    selected ||
    pinned[0]?.value ||
    (releases?.[0] ? `tag:${releases[0].tag}` : '');
  const version = pinned.find((pin) => pin.value === value)?.version;
  const release = value.startsWith('tag:')
    ? releases?.find((entry) => `tag:${entry.tag}` === value)
    : undefined;

  return (
    <div className="content-stack">
      {(pinned.length > 0 || !!releases?.length) && (
        <Field label="Version" htmlFor={`${id}-version`}>
          <Select
            id={`${id}-version`}
            value={value}
            onChange={(event) => setSelected(event.target.value)}
          >
            {pinned.map((pin) => (
              <option key={pin.value} value={pin.value}>
                {pin.label}
              </option>
            ))}
            {!!releases?.length && (
              <optgroup label="Earlier releases">
                {releases.map((entry) => (
                  <option key={entry.tag} value={`tag:${entry.tag}`}>
                    {entry.name}
                  </option>
                ))}
              </optgroup>
            )}
          </Select>
        </Field>
      )}
      {version ? (
        <ReleaseNotes
          key={version}
          version={version}
          nativeApp={source.nativeApp}
          notes={version === source.available ? source.availableNotes : null}
          active={active}
          title={null}
        />
      ) : release ? (
        <PublishedNotes release={release} history />
      ) : history.isError ? (
        <ErrorState
          variant="compact"
          title="Could not load release history."
          action={
            <Button onClick={() => void history.refetch()}>
              Retry release history
            </Button>
          }
        />
      ) : history.data ? (
        <>
          <Empty
            label="Nothing here yet"
            description="There are no matching entries in recent releases."
          />
          <a
            href={STATION_RELEASE_HISTORY_URL}
            target="_blank"
            rel="noopener noreferrer"
          >
            All releases on GitHub
          </a>
        </>
      ) : (
        <SkeletonBlock count={1} label="Loading release history" />
      )}
    </div>
  );
}

/**
 * The one way into release notes from Updates: a fold that, once opened,
 * offers the available and installed versions and earlier releases, with an
 * App/Server switch when both update separately. Nothing loads until it opens.
 */
export function UpdatesReleaseNotes({
  active,
  sources,
}: {
  active: boolean;
  sources: ReleaseNotesSource[];
}) {
  const [expanded, setExpanded] = useState(false);
  const [tab, setTab] = useState<string>('');
  const id = useId();
  const source = sources.find((entry) => entry.key === tab) ?? sources[0];
  if (!source) return null;
  const tabs = sources.length > 1;
  const notes = (
    <SourceNotes key={source.key} source={source} active={active} />
  );
  return (
    <section className="release-notes content-stack">
      <DisclosureToggle
        className="updates-panel__disclosure"
        expanded={expanded}
        onToggle={() => setExpanded(!expanded)}
        controls={id}
      >
        Release notes
      </DisclosureToggle>
      {expanded && (
        <div id={id} className="content-stack">
          {tabs && (
            <Tabs
              id={`${id}-tabs`}
              aria-label="Release notes for"
              activation="automatic"
              fill
              items={sources.map(({ key, label }) => ({ key, label }))}
              activeKey={source.key}
              onSelect={setTab}
            />
          )}
          {tabs ? (
            <div
              role="tabpanel"
              id={tabPanelElementId(`${id}-tabs`, source.key)}
              aria-labelledby={tabElementId(`${id}-tabs`, source.key)}
            >
              {notes}
            </div>
          ) : (
            notes
          )}
        </div>
      )}
    </section>
  );
}
