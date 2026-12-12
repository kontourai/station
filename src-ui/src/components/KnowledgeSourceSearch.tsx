import type { KnowledgeStoreRoot } from '@kontourai/station-contracts/knowledge-store';
import { useFeaturePreviewsQuery } from '@kontourai/station-sdk';
import {
  type ApiRequestScope,
  searchKnowledgeIndexWithReport,
} from '@kontourai/station-sdk/client';
import { knowledgeRootIncarnationKey } from '@kontourai/station-shared/knowledge-root-identity';
import { useMutation } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { useHostRequestAuthorityScope } from '../contexts/ApiBaseContext';
import { userFacingErrorMessage } from '../utils/errorText';
import { Button } from './Button';
import { SearchGlyph } from './icons/Glyph';
import { PersonalRecordEditor } from './PersonalRecordEditor';
import { Empty, ErrorState } from './state';
import './KnowledgeSourceSearch.css';

export function KnowledgeSourceSearch({ root }: { root: KnowledgeStoreRoot }) {
  const authority = useHostRequestAuthorityScope();
  const previews = useFeaturePreviewsQuery(
    authority?.apiBase,
    { enabled: !!authority, keepPreviousData: false },
    authority ?? undefined,
  );
  if (
    !authority ||
    !root.registrationId ||
    root.readPolicy ||
    !['kit-default-store', 'kit-obsidian-store'].includes(root.adapterId) ||
    previews.isError ||
    !previews.data?.some(
      (preview) => preview.id === 'scoped-recall' && preview.enabled,
    )
  )
    return null;
  return (
    <SourceSearch
      key={JSON.stringify([
        authority.apiBase,
        authority.authorityKey,
        knowledgeRootIncarnationKey(root),
      ])}
      canAddNote={
        root.scope.kind === 'personal' && root.adapterId === 'kit-default-store'
      }
      rootId={root.id}
      registrationId={root.registrationId}
      authority={authority}
    />
  );
}

function SourceSearch({
  canAddNote,
  rootId,
  registrationId,
  authority,
}: {
  canAddNote: boolean;
  rootId: string;
  registrationId: string;
  authority: ApiRequestScope;
}) {
  const [editing, setEditing] = useState(false);
  const [saved, setSaved] = useState('');
  const searchInput = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState('');
  const search = useMutation({
    retry: false,
    gcTime: 0,
    mutationFn: async (text: string) => {
      const result = await searchKnowledgeIndexWithReport(
        authority.apiBase,
        {
          query: text,
          rootIds: [rootId],
          localRegistrationId: registrationId,
          topK: 5,
        },
        { requestScope: authority },
      );
      if (
        result.index?.mode !== 'local' ||
        result.index.skippedRoots?.length ||
        result.results.some((hit) => hit.rootId !== rootId)
      )
        throw new Error('Local search is unavailable for this source.');
      return result;
    },
  });
  const text = query.trim();
  const result = search.data;
  const submit = () => {
    if (text && !search.isPending) search.mutate(text);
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
              search.mutate(record.id);
            }
            requestAnimationFrame(() => searchInput.current?.select());
          }}
        />
      ) : (
        <>
          <search aria-label="Search this source" className="page__search-row">
            <input
              ref={searchInput}
              type="search"
              className="editor-input"
              value={query}
              aria-label="Search this source"
              placeholder="Search records"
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
              <p role="status">
                {result.index?.scanLimitReached
                  ? 'Partial results. Search reached its record limit.'
                  : result.results.length === 5
                    ? 'Top 5 matches'
                    : result.results.length === 1
                      ? '1 match'
                      : `${result.results.length} matches`}
              </p>
              {!result.results.length && (
                <Empty
                  label="No matching records"
                  description="Try a shorter phrase or check another source."
                />
              )}
              {result.results.map((hit) => (
                <details key={hit.recordId}>
                  <summary>{hit.title}</summary>
                  <p>{hit.excerpt}</p>
                  <code>{hit.recordId}</code>
                </details>
              ))}
            </>
          )}
        </>
      )}
    </div>
  );
}
