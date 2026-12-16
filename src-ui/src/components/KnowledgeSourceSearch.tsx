import {
  type KnowledgeStoreRoot,
  MARKDOWN_FOLDER_ADAPTER_ID,
} from '@kontourai/station-contracts/knowledge-store';
import { useFeaturePreviewsQuery } from '@kontourai/station-sdk';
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
import { DisclosureToggle } from './DisclosureToggle';
import { CopyGlyph, SearchGlyph } from './icons/Glyph';
import { PersonalRecordEditor } from './PersonalRecordEditor';
import { ErrorState, FilteredEmpty } from './state';
import './KnowledgeSourceSearch.css';

export function canSearchText(root: KnowledgeStoreRoot) {
  return (
    !root.readPolicy &&
    [
      'kit-default-store',
      'kit-obsidian-store',
      MARKDOWN_FOLDER_ADAPTER_ID,
    ].includes(root.adapterId)
  );
}

export function canAddPersonalNote(root: KnowledgeStoreRoot) {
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

export function KnowledgeSourceSearch({ root }: { root: KnowledgeStoreRoot }) {
  const authority = useScopedRecallAuthority();
  if (!authority || !root.registrationId || !canSearchText(root)) return null;
  return (
    <SourceSearch
      key={JSON.stringify([
        authority.apiBase,
        authority.authorityKey,
        knowledgeRootIncarnationKey(root),
      ])}
      canAddNote={canAddPersonalNote(root)}
      rootId={root.id}
      registrationId={root.registrationId}
      authority={authority}
    />
  );
}

type SearchMode = 'local' | 'indexed';

export function SourceSearch({
  mode: initialMode = 'local',
  allowIndex = false,
  canAddNote,
  onEditingChange,
  rootId,
  registrationId,
  authority,
}: {
  mode?: SearchMode;
  allowIndex?: boolean;
  canAddNote: boolean;
  onEditingChange?: (editing: boolean) => void;
  rootId: string;
  registrationId: string;
  authority: ApiRequestScope;
}) {
  const [mode, setMode] = useState(initialMode);
  const [editing, setEditing] = useState(false);
  useEffect(() => {
    if (!editing || !onEditingChange) return;
    onEditingChange(true);
    return () => onEditingChange(false);
  }, [editing, onEditingChange]);
  const [saved, setSaved] = useState('');
  const searchInput = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState('');
  const search = useMutation({
    retry: false,
    gcTime: 0,
    mutationFn: async ({ text, mode }: { text: string; mode: SearchMode }) => {
      const result = await searchKnowledgeIndexWithReport(
        authority.apiBase,
        {
          query: text,
          rootIds: [rootId],
          ...(mode === 'local'
            ? { localRegistrationId: registrationId }
            : { indexedRegistrationId: registrationId }),
          topK: 5,
        },
        { requestScope: authority },
      );
      if (
        result.index?.mode !== mode ||
        result.index.skippedRoots?.length ||
        result.results.some((hit) => hit.rootId !== rootId)
      )
        throw new Error('Search is unavailable for this source.');
      return result;
    },
  });
  // Index availability can change while a person is writing a note.
  // Retire the old results without remounting the editor.
  const resetSearch = search.reset;
  useEffect(() => {
    if (!allowIndex && mode !== initialMode) {
      setMode(initialMode);
      resetSearch();
    }
  }, [allowIndex, initialMode, mode, resetSearch]);
  const text = query.trim();
  const result = search.data;
  const incomplete = result?.index?.emptyIndex
    ? 'Nothing indexed yet.'
    : result?.index?.staleRoots?.length || result?.index?.staleRecords
      ? 'Index out of date. Rebuild to include changed records.'
      : result?.index?.incompleteRoots?.length
        ? 'Partial results. Some files couldn’t be read.'
        : result?.index?.scanLimitReached
          ? 'Partial results. Search reached its record limit.'
          : null;
  const submit = () => {
    if (text && !search.isPending) search.mutate({ text, mode });
  };
  return (
    <div className="knowledge-source-search content-stack">
      {editing ? (
        <PersonalRecordEditor
          rootId={rootId}
          registrationId={registrationId}
          authority={authority}
          onClose={(record) => {
            setEditing(false);
            if (record) {
              setSaved(record.title);
              setQuery(record.id);
              // A new note can be read from the store before the next index build.
              setMode('local');
              search.mutate({ text: record.id, mode: 'local' });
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
                setMode(event.target.value === 'indexed' ? 'indexed' : 'local');
              }}
            >
              <option value="local">Text</option>
              <option value="indexed">Agent index</option>
            </Select>
          )}
          <search aria-label="Search this source" className="page__search-row">
            <input
              ref={searchInput}
              type="search"
              className="editor-input"
              value={query}
              aria-label="Search this source"
              placeholder={allowIndex ? 'Search' : 'Search records'}
              maxLength={1024}
              onChange={(event) => {
                setSaved('');
                setQuery(event.target.value);
                search.reset();
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                  event.preventDefault();
                  submit();
                }
              }}
            />
            <Button
              variant="ghost"
              aria-label={search.isPending ? 'Searching…' : 'Search'}
              title="Search"
              disabled={!text || search.isPending}
              onClick={submit}
            >
              <SearchGlyph />
            </Button>
            {canAddNote && (
              <Button onClick={() => setEditing(true)}>Add note</Button>
            )}
          </search>
          {search.isPending && <p role="status">Searching…</p>}
          {saved && (
            <p role="status">Saved “{saved}” to your personal store.</p>
          )}
          {search.isError && (
            <ErrorState
              variant="compact"
              title="Couldn’t search this source"
              description={userFacingErrorMessage(search.error)}
              action={<Button onClick={submit}>Retry</Button>}
            />
          )}
          {result && (
            <>
              {incomplete || result.results.length ? (
                <p role="status">
                  {incomplete ??
                    (result.results.length === 5
                      ? 'Top 5 matches'
                      : result.results.length === 1
                        ? '1 match'
                        : `${result.results.length} matches`)}
                </p>
              ) : (
                <div role="status">
                  <FilteredEmpty
                    query={text}
                    noun="this source"
                    clearLabel="Clear search"
                    onClear={() => {
                      setSaved('');
                      setQuery('');
                      search.reset();
                      searchInput.current?.focus();
                    }}
                  />
                </div>
              )}
              {result.results.map((hit, index) => (
                <SearchHit
                  key={JSON.stringify([hit.recordId, index])}
                  hit={hit}
                  text={text}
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
  text,
}: {
  hit: KnowledgeSearchResult;
  text: string;
}) {
  const [copied, setCopied] = useState<boolean>();
  const [showIds, setShowIds] = useState(false);
  const start = hit.excerpt.toLowerCase().indexOf(text.toLowerCase());
  return (
    <details>
      <summary>
        <strong>{hit.title}</strong>
        <p>
          {start === -1 ? (
            hit.excerpt
          ) : (
            <>
              {hit.excerpt.slice(0, start)}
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
