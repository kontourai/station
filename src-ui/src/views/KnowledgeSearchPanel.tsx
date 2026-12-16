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
      className={
        sources.needsSetup ? 'page-section--embedded' : 'knowledge-search-panel'
      }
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
      ) : (
        <SourcePicker
          key={JSON.stringify([
            authority.apiBase,
            authority.authorityKey,
            sources.needsSetup,
          ])}
          editing={editing}
          onEditingChange={setEditing}
          roots={roots}
          authority={authority}
          indexReady={indexReady}
        />
      )}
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
  const direct = roots.filter(canSearchText);
  // A group is a fixed set of registrations. A refresh must never silently
  // expand it, substitute a reconnected source, or search a truncated set.
  const group =
    direct.length > 1 && direct.length <= 100
      ? JSON.stringify(direct.map(selection).sort())
      : null;
  const [selected, setSelected] = useState(() =>
    !roots.length
      ? 'messages'
      : (group ??
        selection(
          direct.find((root) => root.scope.kind === 'personal') ??
            direct[0] ??
            roots[0],
        )),
  );
  const root = roots.find((candidate) => selection(candidate) === selected);
  const targets = selected === group ? direct : root ? [root] : [];
  const personal = targets.find(canAddPersonalNote);
  const workspace = selected === 'messages' || selected === 'tasks';
  const missing = !targets.length && !workspace;
  const indexedOnly = root && !canSearchText(root);

  const labels = new Map<string, number>();
  for (const item of roots)
    labels.set(label(item), (labels.get(label(item)) ?? 0) + 1);
  function sourceName(item: Registered) {
    const name = label(item);
    return labels.get(name)! > 1 ? `${name} · ${item.id}` : name;
  }
  return (
    <div className="knowledge-source-picker">
      <Select
        aria-label="Knowledge source"
        disabled={editing}
        title={root && sourceName(root)}
        value={missing ? '' : selected}
        onChange={(event) => setSelected(event.target.value)}
      >
        {missing && (
          <option value="" disabled>
            Choose a source
          </option>
        )}
        {group && (
          <option value={group}>
            {direct.length === roots.length
              ? 'All sources'
              : 'All file sources'}{' '}
            ({direct.length})
          </option>
        )}
        {roots.map((item) => (
          <option key={selection(item)} value={selection(item)}>
            {sourceName(item)}
          </option>
        ))}
        <option value="tasks">Tasks</option>
        <option value="messages">Chat messages</option>
      </Select>
      {missing ? (
        <p role="status">Source changed. Choose a source to continue.</p>
      ) : indexedOnly && !indexReady ? (
        <p role="status">Choose a search model to use the index.</p>
      ) : (
        <SourceSearch
          selectionKey={selected}
          onEditingChange={onEditingChange}
          // Pin the draft to its destination so unrelated source refreshes
          // cannot unmount the editor.
          onBeginNote={
            personal ? () => setSelected(selection(personal)) : undefined
          }
          targets={targets.map((item) => ({
            rootId: item.id,
            scope: item.scope.kind,
            registrationId: item.registrationId,
            label: sourceName(item),
            canAddNote: canAddPersonalNote(item),
          }))}
          authority={authority}
          mode={workspace ? selected : indexedOnly ? 'indexed' : 'local'}
          allowIndex={
            !indexedOnly &&
            indexReady &&
            targets.some(
              (item) => item.adapterId !== MARKDOWN_FOLDER_ADAPTER_ID,
            )
          }
        />
      )}
    </div>
  );
}
