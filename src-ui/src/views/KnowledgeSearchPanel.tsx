import {
  type KnowledgeStoreRoot,
  MARKDOWN_FOLDER_ADAPTER_ID,
} from '@kontourai/station-contracts/knowledge-store';
import { useKnowledgeRootsQuery } from '@kontourai/station-sdk';
import type { ApiRequestScope } from '@kontourai/station-sdk/client';
import { Select } from '@kontourai/ui/react';
import { useState } from 'react';
import { Button } from '../components/Button';
import { InlineLink } from '../components/InlineLink';
import {
  canAddPersonalNote,
  canSearchText,
  SourceSearch,
} from '../components/KnowledgeSourceSearch';
import { PageSection } from '../components/PageSection';
import { ErrorState, Skeleton } from '../components/state';

type Registered = KnowledgeStoreRoot & { registrationId: string };
type PanelProps = { authority: ApiRequestScope; indexReady: boolean };

export const YOUR_KNOWLEDGE_PATH =
  '/settings?view=knowledge&highlight=personal-knowledge-store';

function label(root: Registered) {
  const scope =
    root.scope.kind === 'personal' ? 'Personal' : root.scope.projectSlug;
  return scope === root.displayName ? scope : `${scope} · ${root.displayName}`;
}

function selection(root: Registered) {
  return JSON.stringify([root.id, root.registrationId]);
}

export function useKnowledgeSources(
  authority: ApiRequestScope | null | undefined,
) {
  const query = useKnowledgeRootsQuery({
    requestScope: authority ?? undefined,
    requireRequestScope: true,
    keepPreviousData: false,
  });
  if (!authority) return null;
  const roots = (query.data ?? []).filter((root): root is Registered =>
    Boolean(
      root.registrationId &&
        !root.readPolicy &&
        root.adapterId !== 'conversation-store',
    ),
  );
  return {
    authority,
    query,
    roots,
    needsSetup: !query.isPending && !query.isError && roots.length === 0,
  };
}

export function KnowledgeSearchPanel({
  sources,
  indexReady,
}: {
  sources: NonNullable<ReturnType<typeof useKnowledgeSources>>;
  indexReady: boolean;
}) {
  const [editing, setEditing] = useState(false);
  const { authority, roots, query } = sources;
  const refresh = () => void query.refetch();
  return (
    <PageSection
      title="Search sources"
      region
      className={sources.needsSetup ? 'page-section--embedded' : undefined}
      actions={
        sources.needsSetup ? (
          <InlineLink
            to={YOUR_KNOWLEDGE_PATH}
            className="knowledge-status__link"
          >
            Connect a source
          </InlineLink>
        ) : (
          !query.isError &&
          roots.length > 0 && (
            <Button
              variant="ghost"
              onClick={refresh}
              disabled={editing || query.isFetching}
            >
              Refresh
            </Button>
          )
        )
      }
    >
      {query.isError ? (
        <ErrorState
          variant="compact"
          title="Couldn't load sources"
          action={<Button onClick={refresh}>Retry</Button>}
        />
      ) : query.isPending ? (
        <Skeleton variant="block" />
      ) : roots.length ? (
        <SourcePicker
          editing={editing}
          onEditingChange={setEditing}
          roots={roots}
          authority={authority}
          indexReady={indexReady}
        />
      ) : null}
    </PageSection>
  );
}

function SourcePicker({
  editing,
  onEditingChange,
  roots,
  authority,
  indexReady,
}: PanelProps & {
  roots: Registered[];
  editing: boolean;
  onEditingChange: (editing: boolean) => void;
}) {
  const [selected, setSelected] = useState(() =>
    selection(
      roots.find(
        (root) => root.scope.kind === 'personal' && canSearchText(root),
      ) ??
        roots.find(canSearchText) ??
        roots[0],
    ),
  );

  const root = roots.find((candidate) => selection(candidate) === selected);
  const direct = root && canSearchText(root);

  const labels = new Map<string, number>();
  for (const item of roots)
    labels.set(label(item), (labels.get(label(item)) ?? 0) + 1);
  return (
    <div className="knowledge-source-picker">
      <Select
        aria-label="Knowledge source"
        disabled={editing}
        title={root && label(root)}
        value={root ? selected : ''}
        onChange={(event) => {
          setSelected(event.target.value);
        }}
      >
        {!root && (
          <option value="" disabled>
            Choose a source
          </option>
        )}
        {roots.map((item) => (
          <option key={selection(item)} value={selection(item)}>
            {label(item)}
            {labels.get(label(item))! > 1 ? ` · ${item.id}` : ''}
          </option>
        ))}
      </Select>
      {!root ? (
        <p role="status">Source changed. Choose a source to continue.</p>
      ) : !direct && !indexReady ? (
        <p role="status">Choose a search model to use the index.</p>
      ) : (
        <SourceSearch
          key={selected}
          onEditingChange={onEditingChange}
          rootId={root.id}
          registrationId={root.registrationId}
          authority={authority}
          mode={direct ? 'local' : 'indexed'}
          allowIndex={
            direct &&
            indexReady &&
            root.adapterId !== MARKDOWN_FOLDER_ADAPTER_ID
          }
          canAddNote={canAddPersonalNote(root)}
        />
      )}
    </div>
  );
}
