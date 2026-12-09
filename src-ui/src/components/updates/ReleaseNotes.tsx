import {
  STATION_RELEASE_HISTORY_URL,
  type StationReleaseNotes,
  useStationReleaseHistoryQuery,
  useStationReleaseNotesQuery,
} from '@kontourai/station-sdk/release-notes-query';
import { Field, Select } from '@kontourai/ui/react';
import { useId, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { Button } from '../Button';
import { DisclosureToggle } from '../DisclosureToggle';
import { Empty, ErrorState, SkeletonBlock } from '../state';
import './Updates.css';

function changelogBody(body: string) {
  return (
    body
      .replace(/^## Installation[^\n]*\n[\s\S]*?(?=^## |$(?![\s\S]))/gm, '')
      // Exact legacy portable-server template, before Installation had a heading.
      .replace(
        /^Portable server Nightly (\d+\.\d+\.\d+-nightly\.\d+(?:\.\d+)?) from ([a-f0-9]{40})\. Install with: curl -fsSL https:\/\/raw\.githubusercontent\.com\/kontourai\/station\/main\/install\.sh \| STATION_CHANNEL=nightly sh \(this release's install\.sh and install\.ps1 are the installers at \2\)\. These assets are immutable\.\s*$/,
        '',
      )
      .replace(
        /^Portable server Nightly \d+\.\d+\.\d+-nightly\.\d+(?:\.\d+)? from [a-f0-9]{40}\. Install through the signed rolling manifest \(portable-nightly\); these assets are immutable\.\s*$/,
        '',
      )
      .trim()
  );
}

function NotesBody({ body, url }: { body: string; url: string }) {
  const entries = [...body.matchAll(/^(?:[-*+] |\d+\. )/gm)];
  const truncated = entries.length > 50;
  const visible = truncated ? body.slice(0, entries[50].index).trim() : body;
  return (
    <div className="release-notes__body">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        skipHtml
        components={{
          a: ({ children, href }) => {
            const pull =
              /^https:\/\/github\.com\/kontourai\/station\/pull\/(\d+)$/.exec(
                href ?? '',
              );
            return (
              <a href={href} target="_blank" rel="noopener noreferrer">
                {pull && children === href ? `#${pull[1]}` : children}
              </a>
            );
          },
          img: ({ alt }) => <span>{alt}</span>,
        }}
      >
        {visible}
      </ReactMarkdown>
      {truncated && (
        <a href={url} target="_blank" rel="noopener noreferrer">
          See all changes
        </a>
      )}
    </div>
  );
}

function MissingNotes({ retry }: { retry?: () => void }) {
  return (
    <Empty
      label="Release notes unavailable"
      description="A changelog has not been published for this version."
      action={
        retry ? (
          <Button onClick={retry}>Check release notes again</Button>
        ) : undefined
      }
    />
  );
}

export function PublishedNotes({
  release,
  history = false,
}: {
  release: StationReleaseNotes;
  history?: boolean;
}) {
  const body = changelogBody(release.body);
  return (
    <article className="content-stack">
      {body ? <NotesBody body={body} url={release.url} /> : <MissingNotes />}
      <footer className="release-notes__links">
        <a href={release.url} target="_blank" rel="noopener noreferrer">
          View this release on GitHub
        </a>
        {history && (
          <a
            href={STATION_RELEASE_HISTORY_URL}
            target="_blank"
            rel="noopener noreferrer"
          >
            All releases on GitHub
          </a>
        )}
      </footer>
    </article>
  );
}

export function ReleaseNotes({
  version,
  nativeApp = false,
  notes,
  active = true,
  collapsible = false,
  title = 'What’s new',
}: {
  version: string;
  nativeApp?: boolean;
  notes?: string | null;
  active?: boolean;
  collapsible?: boolean;
  /** `null` when the host already names the version (a picker). */
  title?: string | null;
}) {
  const fallback = changelogBody(notes ?? '');
  const [open, setOpen] = useState(false);
  const expanded = !collapsible || open;
  const id = useId();
  const query = useStationReleaseNotesQuery(
    version,
    nativeApp,
    active && expanded,
  );
  return (
    <section className="release-notes content-stack">
      {collapsible ? (
        <DisclosureToggle
          expanded={expanded}
          onToggle={() => setOpen(!open)}
          controls={id}
        >
          {title}
        </DisclosureToggle>
      ) : (
        title && <h4>{title}</h4>
      )}
      {expanded && (
        <div id={id} className="content-stack">
          {query.data?.body.trim() ? (
            <PublishedNotes release={query.data} />
          ) : (
            <>
              {fallback && (
                <NotesBody
                  body={fallback}
                  url={`${STATION_RELEASE_HISTORY_URL}/tag/${nativeApp && version.includes('-nightly.') ? 'desktop-' : ''}v${encodeURIComponent(version)}`}
                />
              )}
              {query.isFetching && !fallback && (
                <SkeletonBlock count={1} label="Loading release notes" />
              )}
              {query.isError ? (
                <ErrorState
                  variant="compact"
                  title="Could not load release notes."
                  action={
                    <Button onClick={() => void query.refetch()}>
                      Retry release notes
                    </Button>
                  }
                />
              ) : (
                !query.isFetching &&
                !fallback && <MissingNotes retry={() => void query.refetch()} />
              )}
            </>
          )}
        </div>
      )}
    </section>
  );
}

/** Published releases for one product, newest first as GitHub lists them. */
export function releasesFor<T extends { tag: string; version: string }>(
  releases: T[] | undefined,
  kind: 'app' | 'server' | undefined,
): T[] | undefined {
  return releases?.filter((entry) => {
    if (kind === 'server') return !entry.tag.startsWith('desktop-');
    if (kind === 'app')
      return (
        entry.tag.startsWith('desktop-') || !entry.version.includes('-nightly.')
      );
    return true;
  });
}

export function ReleaseHistory({
  active = true,
  nativeApp = false,
  kind,
}: {
  active?: boolean;
  nativeApp?: boolean;
  kind?: 'app' | 'server';
}) {
  const [expanded, setExpanded] = useState(false);
  const [selected, setSelected] = useState('');
  const id = useId();
  const query = useStationReleaseHistoryQuery(active && expanded);
  const releases = releasesFor(query.data, kind);
  if (nativeApp && !kind)
    releases?.sort(
      (a, b) =>
        Number(b.tag.startsWith('desktop-')) -
        Number(a.tag.startsWith('desktop-')),
    );
  const release =
    releases?.find((entry) => entry.tag === selected) ?? releases?.[0];
  return (
    <section className="release-history content-stack">
      <DisclosureToggle
        expanded={expanded}
        onToggle={() => setExpanded(!expanded)}
        controls={id}
      >
        {kind === 'app'
          ? 'App releases'
          : kind === 'server'
            ? 'Server releases'
            : 'Previous versions and changelogs'}
      </DisclosureToggle>
      {expanded && (
        <div id={id} className="content-stack">
          {query.isFetching && !query.data && (
            <SkeletonBlock count={1} label="Loading release history" />
          )}
          {query.isError && (
            <ErrorState
              variant="compact"
              title="Could not load release history."
              action={
                <Button onClick={() => void query.refetch()}>
                  Retry release history
                </Button>
              }
            />
          )}
          {query.data &&
            (releases?.length ? (
              <>
                <Field label="Release" htmlFor={`${id}-release`}>
                  <Select
                    id={`${id}-release`}
                    value={release?.tag ?? ''}
                    onChange={(event) => setSelected(event.target.value)}
                  >
                    {releases?.map((entry) => (
                      <option key={entry.tag} value={entry.tag}>
                        {entry.name}
                      </option>
                    ))}
                  </Select>
                </Field>
                {release && <PublishedNotes release={release} history />}
              </>
            ) : (
              <Empty
                label="Nothing here yet"
                description={
                  kind
                    ? 'There are no matching entries in recent releases.'
                    : 'Versioned releases have not been published yet.'
                }
              />
            ))}
          {!releases?.length && (
            <a
              href={STATION_RELEASE_HISTORY_URL}
              target="_blank"
              rel="noopener noreferrer"
            >
              All releases on GitHub
            </a>
          )}
        </div>
      )}
    </section>
  );
}
