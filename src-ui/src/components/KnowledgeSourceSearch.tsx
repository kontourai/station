import {
  type KnowledgeStoreRootView,
  MARKDOWN_FOLDER_ADAPTER_ID,
} from '@kontourai/station-contracts/knowledge-store';
import {
  useFeaturePreviewsQuery,
  useKnowledgeRootsQuery,
} from '@kontourai/station-sdk';
import {
  type ApiRequestScope,
  type KnowledgeSearchResult,
  searchKnowledgeIndexWithReport,
} from '@kontourai/station-sdk/client';
import { knowledgeRootIncarnationKey } from '@kontourai/station-shared/knowledge-root-identity';
import { Select } from '@kontourai/ui/react';
import { useMutation } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { useHostRequestAuthorityScope } from '../contexts/ApiBaseContext';
import { copyToClipboard } from '../lib/clipboard';
import { userFacingErrorMessage } from '../utils/errorText';
import { Button } from './Button';
import { Dialog } from './Dialog';
import { DisclosureToggle } from './DisclosureToggle';
import {
  ArrowRightGlyph,
  CopyGlyph,
  DocumentGlyph,
  FolderGlyph,
  SearchGlyph,
} from './icons/Glyph';
import { LazyBoundary, MissingPart } from './LazyBoundary';
import { PersonalRecordEditor } from './PersonalRecordEditor';
import { ErrorState, FilteredEmpty, SkeletonBlock } from './state';
import './KnowledgeSourceSearch.css';

export function canSearchText(root: KnowledgeStoreRootView) {
  return (
    !root.readPolicy &&
    [
      'kit-default-store',
      'kit-obsidian-store',
      MARKDOWN_FOLDER_ADAPTER_ID,
    ].includes(root.adapterId)
  );
}

export function canAddPersonalNote(root: KnowledgeStoreRootView) {
  return (
    !root.readPolicy &&
    root.scope.kind === 'personal' &&
    root.adapterId === 'kit-default-store'
  );
}

export function useScopedRecallAuthority() {
  const authority = useHostRequestAuthorityScope();
  const previews = useFeaturePreviewsQuery(
    authority?.apiBase,
    { enabled: !!authority, keepPreviousData: false },
    authority ?? undefined,
  );
  return !previews.isError &&
    previews.data?.some(
      (preview) => preview.id === 'scoped-recall' && preview.enabled,
    )
    ? authority
    : null;
}

export function KnowledgeSourceSearch({
  root,
}: {
  root: KnowledgeStoreRootView;
}) {
  const authority = useScopedRecallAuthority();
  if (!authority || !root.registrationId || !canSearchText(root)) return null;
  return (
    <SourceSearch
      key={JSON.stringify([
        authority.apiBase,
        authority.authorityKey,
        knowledgeRootIncarnationKey(root),
      ])}
      targets={[
        {
          rootId: root.id,
          scope: root.scope.kind,
          registrationId: root.registrationId,
          label: root.displayName,
          canAddNote: canAddPersonalNote(root),
        },
      ]}
      authority={authority}
    />
  );
}

type SearchMode = 'local' | 'indexed' | 'hybrid';

type Target = {
  rootId: string;
  scope: KnowledgeStoreRootView['scope']['kind'];
  registrationId: string;
  label: string;
  canAddNote: boolean;
};

type SourceSearchProps = {
  mode?: 'local' | 'indexed' | 'messages' | 'tasks';
  selectionKey?: string;
  allowIndex?: boolean;
  onEditingChange?: (editing: boolean) => void;
  onBeginNote?: () => void;
  targets: Target[];
  authority: ApiRequestScope;
};

type QueryProps = {
  query: string;
  setQuery: (query: string) => void;
  inputRef: React.RefObject<HTMLInputElement | null>;
};

export function SourceSearch(props: SourceSearchProps) {
  const { onEditingChange } = props;
  const [editing, setEditing] = useState(false);
  useEffect(() => {
    if (!editing || !onEditingChange) return;
    onEditingChange(true);
    return () => onEditingChange(false);
  }, [editing, onEditingChange]);
  const [query, setQuery] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);
  if (props.mode === 'messages' || props.mode === 'tasks')
    return (
      <WorkspaceSearch
        key={props.mode}
        filter={props.mode === 'tasks' ? 'Tasks' : 'Messages'}
        query={query}
        setQuery={setQuery}
        inputRef={inputRef}
      />
    );
  // Source changes retain the query and reset results and model consent.
  return (
    <ScopedSearch
      key={props.selectionKey}
      {...props}
      editing={editing}
      setEditing={setEditing}
      inputRef={inputRef}
      query={query}
      setQuery={setQuery}
    />
  );
}

const loadWorkspaceSearch = () => import('./search/WorkspaceSearchPalette');

function WorkspaceSearch({
  filter,
  ...field
}: QueryProps & { filter: 'Tasks' | 'Messages' }) {
  const [opener, setOpener] = useState<HTMLInputElement | null>(null);
  const close = () => setOpener(null);
  const label = filter === 'Tasks' ? 'Search Tasks' : 'Search chat messages';
  const frame = (children: React.ReactNode) => (
    <Dialog
      title={label}
      closeLabel="Close search"
      historyMode="none"
      returnFocusTarget={opener}
      onClose={close}
    >
      {children}
    </Dialog>
  );
  return (
    <div className="knowledge-source-search">
      <SearchRow
        {...field}
        label={label}
        placeholder="Search"
        submit={() => setOpener(field.inputRef.current)}
      />
      {opener && (
        <LazyBoundary
          load={loadWorkspaceSearch}
          componentProps={{
            initialFilter: filter,
            query: field.query,
            returnFocusTarget: opener,
            onQueryChange: field.setQuery,
            onClose: close,
          }}
          pending={frame(<SkeletonBlock count={1} label="Opening search" />)}
          unavailable={(retry, gone) =>
            frame(
              <MissingPart
                title="Search unavailable"
                gone={gone}
                onRetry={retry}
              />,
            )
          }
        />
      )}
    </div>
  );
}

function SearchRow({
  label,
  placeholder,
  query,
  setQuery,
  pending,
  submit,
  onAddNote,
  inputRef,
}: QueryProps & {
  label: string;
  placeholder: string;
  pending?: boolean;
  submit: () => void;
  onAddNote?: () => void;
}) {
  const disabled = !query.trim() || pending;
  return (
    <search aria-label={label} className="page__search-row">
      <input
        ref={inputRef}
        type="search"
        className="editor-input"
        value={query}
        aria-label={label}
        placeholder={placeholder}
        maxLength={1024}
        onChange={(event) => setQuery(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
            event.preventDefault();
            if (!disabled) submit();
          }
        }}
      />
      <Button
        variant="ghost"
        aria-label={pending ? 'Searching…' : 'Search'}
        title="Search"
        disabled={disabled}
        onClick={submit}
      >
        <SearchGlyph />
      </Button>
      {onAddNote && <Button onClick={onAddNote}>Add note</Button>}
    </search>
  );
}

type SearchRequest = { text: string; mode: SearchMode; targets: Target[] };

async function searchSources(
  authority: ApiRequestScope,
  { text, mode, targets }: SearchRequest,
) {
  const rootIds = targets.map((item) => item.rootId);
  const registrationIds =
    targets.length === 1 && mode !== 'hybrid'
      ? targets[0].registrationId
      : targets.map((item) => item.registrationId);
  const topK = targets.length === 1 ? 5 : 10;
  const { index, results } = await searchKnowledgeIndexWithReport(
    authority.apiBase,
    {
      query: text,
      rootIds,
      ...(mode === 'local'
        ? { localRegistrationId: registrationIds }
        : { indexedRegistrationId: registrationIds }),
      topK,
    },
    { requestScope: authority },
  );
  const fallback =
    mode === 'hybrid' &&
    index?.mode === 'local' &&
    (index.semanticUnavailable ||
      index.emptyIndex ||
      index.staleRoots?.some(({ rootId }) => rootIds.includes(rootId)));
  const skipped = index?.skippedRoots ?? [];
  if (
    !index ||
    (index.mode !== mode && !fallback) ||
    rootIds.every((id) => skipped.includes(id)) ||
    skipped.some((id) => !rootIds.includes(id)) ||
    results.some(
      (hit) => !rootIds.includes(hit.rootId) || skipped.includes(hit.rootId),
    )
  )
    throw new Error('Search is unavailable for this source.');
  return { index, results, topK };
}

function ScopedSearch({
  mode: initialMode,
  allowIndex = false,
  onBeginNote,
  editing,
  setEditing,
  targets,
  authority,
  query,
  setQuery,
  inputRef: searchInput,
}: SourceSearchProps &
  QueryProps & { editing: boolean; setEditing: (editing: boolean) => void }) {
  const defaultMode = initialMode === 'indexed' ? 'indexed' : 'local';
  const [mode, setMode] = useState<SearchMode>(defaultMode);
  const [saved, setSaved] = useState('');
  const multiple = targets.length > 1;
  const destinations = targets.filter((item) => item.canAddNote);
  const destination = destinations.length === 1 ? destinations[0] : undefined;
  const sources = new Map(targets.map((item) => [item.rootId, item]));
  const search = useMutation({
    retry: false,
    gcTime: 0,
    mutationFn: (request: SearchRequest) => searchSources(authority, request),
  });
  // Index availability can change while a person is writing a note.
  // Retire the old results without remounting the editor.
  const resetSearch = search.reset;
  useEffect(() => {
    if (!allowIndex && mode !== defaultMode) {
      setMode(defaultMode);
      resetSearch();
    }
  }, [allowIndex, defaultMode, mode, resetSearch]);
  const text = query.trim();
  const result = search.data;
  // A disconnect in a different client doesn't invalidate this client's cache.
  // Recheck only the shared, authority-scoped registry while results are open.
  // The picker and individual source rows own removal and replacement. Never
  // replay a search, which could send the query to a model a second time.
  useKnowledgeRootsQuery({
    requestScope: authority,
    requireRequestScope: true,
    enabled: !editing && Boolean(result?.results.length),
    refetchInterval: 5_000,
    refetchOnWindowFocus: true,
    retry: false,
  });
  const report = result?.index;
  const warnings = [
    report?.semanticUnavailable && 'Model unavailable. Showing text matches.',
    report?.skippedRoots?.length &&
      `Couldn’t search ${report.skippedRoots.map((id) => sources.get(id)?.label).join(', ')}.`,
    report?.emptyIndex &&
      (report.mode === 'local'
        ? 'Nothing indexed yet. Searched by text.'
        : 'Nothing indexed yet.'),
    (report?.staleRoots?.length || report?.staleRecords) &&
      (report.mode === 'local'
        ? 'Index out of date. Searched by text.'
        : 'Index out of date. Rebuild to include changed records.'),
    report?.incompleteRoots?.length &&
      'Partial results. Some files couldn’t be read.',
    report?.scanLimitReached &&
      'Partial results. Search reached its record limit.',
  ].filter(Boolean);
  const submit = () => {
    if (text && !search.isPending) search.mutate({ text, mode, targets });
  };
  function changeQuery(value: string) {
    setSaved('');
    setQuery(value);
    search.reset();
  }
  return (
    <div className="knowledge-source-search content-stack">
      {editing && destination ? (
        <PersonalRecordEditor
          rootId={destination.rootId}
          registrationId={destination.registrationId}
          authority={authority}
          onClose={(record) => {
            setEditing(false);
            if (record) {
              setSaved(record.title);
              setQuery(record.id);
              // Verify the saved record in its own source, before indexing.
              setMode('local');
              search.mutate({
                text: record.id,
                mode: 'local',
                targets: [destination],
              });
            }
            requestAnimationFrame(() => searchInput.current?.select());
          }}
        />
      ) : (
        <>
          {allowIndex && (
            <Select
              aria-label="Search method"
              value={mode}
              onChange={(event) => {
                search.reset();
                setSaved('');
                setMode(event.target.value === 'local' ? 'local' : 'hybrid');
              }}
            >
              <option value="local">Text</option>
              <option value="hybrid">Text + model</option>
            </Select>
          )}
          <SearchRow
            label={multiple ? 'Search all sources' : 'Search this source'}
            placeholder={allowIndex ? 'Search' : 'Search records'}
            inputRef={searchInput}
            query={query}
            setQuery={changeQuery}
            pending={search.isPending}
            submit={submit}
            onAddNote={
              destination
                ? () => {
                    onBeginNote?.();
                    setEditing(true);
                  }
                : undefined
            }
          />
          {mode !== 'local' && <p>Your query goes to the search model.</p>}
          {search.isPending && <p role="status">Searching…</p>}
          {saved && (
            <p role="status">Saved “{saved}” to your personal store.</p>
          )}
          {search.isError && (
            <ErrorState
              variant="compact"
              title={
                multiple
                  ? 'Couldn’t search these sources'
                  : 'Couldn’t search this source'
              }
              description={userFacingErrorMessage(search.error)}
              action={
                <Button onClick={() => search.mutate(search.variables)}>
                  Retry
                </Button>
              }
            />
          )}
          {result && (
            <>
              {warnings.length ? (
                <p role="status">{warnings.join(' ')}</p>
              ) : result.results.length ? (
                <p role="status">
                  {result.results.length === result.topK
                    ? `Top ${result.topK} matches`
                    : result.results.length === 1
                      ? '1 match'
                      : `${result.results.length} matches`}
                </p>
              ) : (
                <div role="status">
                  <FilteredEmpty
                    query={text}
                    noun={multiple ? 'these sources' : 'this source'}
                    clearLabel="Clear search"
                    onClear={() => {
                      changeQuery('');
                      searchInput.current?.focus();
                    }}
                  />
                </div>
              )}
              {result.results.map((hit, index) => (
                <SearchHit
                  key={JSON.stringify([hit.rootId, hit.recordId, index])}
                  hit={hit}
                  text={text}
                  source={multiple ? sources.get(hit.rootId) : undefined}
                />
              ))}
            </>
          )}
        </>
      )}
    </div>
  );
}

function SearchHit({
  hit,
  source,
  text,
}: {
  hit: KnowledgeSearchResult;
  source?: Target;
  text: string;
}) {
  const [copied, setCopied] = useState<boolean>();
  const [showIds, setShowIds] = useState(false);
  const start = hit.excerpt.toLowerCase().indexOf(text.toLowerCase());
  // Show a few words before a late match, restoring the full text on expand.
  const prefix = hit.excerpt.slice(0, Math.max(0, start));
  const previewStart =
    start > 14 ? prefix.indexOf(' ', start - 14) + 1 || start : 0;
  return (
    <details>
      <summary>
        <span className="knowledge-source-search__headline">
          <strong>{hit.title}</strong>
          {source && (
            <span className="knowledge-source-search__source">
              {source.scope === 'project' ? <FolderGlyph /> : <DocumentGlyph />}
              <span>{source.label}</span>
            </span>
          )}
          <ArrowRightGlyph className="knowledge-source-search__arrow" />
        </span>
        <p>
          {start === -1 ? (
            hit.excerpt
          ) : (
            <>
              {previewStart > 0 && (
                <span className="knowledge-source-search__prefix">
                  {prefix.slice(0, previewStart)}
                </span>
              )}
              {prefix.slice(previewStart)}
              <mark>{hit.excerpt.slice(start, start + text.length)}</mark>
              {hit.excerpt.slice(start + text.length)}
            </>
          )}
        </p>
      </summary>
      <div className="page__search-row">
        <Button
          variant="ghost"
          onClick={async () =>
            setCopied(
              await copyToClipboard(
                `${hit.title} [${hit.rootId} / ${hit.recordId}]`,
              ),
            )
          }
        >
          <CopyGlyph />
          Copy citation
        </Button>
        <DisclosureToggle
          expanded={showIds}
          onToggle={() => setShowIds(!showIds)}
        >
          Source IDs
        </DisclosureToggle>
        {copied !== undefined && (
          <span role="status">{copied ? 'Copied' : 'Couldn’t copy'}</span>
        )}
      </div>
      {showIds && (
        <div>
          <code>{hit.rootId}</code> / <code>{hit.recordId}</code>
        </div>
      )}
    </details>
  );
}
