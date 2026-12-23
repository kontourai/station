import {
  isProjectKnowledgeRoot,
  type KnowledgeStoreRootView,
  MARKDOWN_FOLDER_ADAPTER_ID,
} from '@kontourai/station-contracts/knowledge-store';
import {
  KnowledgeRecallBrowser,
  knowledgeRootIncarnationKey,
  useKnowledgeGraphQuery,
  useKnowledgeRecallGraph,
  useKnowledgeRecordQuery,
  useKnowledgeRootsQuery,
} from '@kontourai/station-sdk';
import type { ApiRequestScope } from '@kontourai/station-sdk/client';
import { useState } from 'react';
import { Button } from '../../components/Button';
import { InfoTip } from '../../components/InfoTip';
import { KnowledgeSourceSearch } from '../../components/KnowledgeSourceSearch';
import { PageRow } from '../../components/PageRow';
import { ErrorState, Skeleton } from '../../components/state';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { errorText } from '../../utils/errorText';
import './ProjectKnowledgeStores.css';

function StoreRecords({
  root,
  authority,
}: {
  root: KnowledgeStoreRootView;
  authority: ApiRequestScope;
}) {
  function useScopedGraph(rootId: string | undefined) {
    return useKnowledgeGraphQuery(rootId, {
      requestScope: authority,
      requireRequestScope: true,
      keepPreviousData: false,
    });
  }
  function useScopedRecord(
    rootId: string | undefined,
    recordId: string | undefined,
  ) {
    return useKnowledgeRecordQuery(rootId, recordId, {
      requestScope: authority,
      requireRequestScope: true,
      keepPreviousData: false,
    });
  }
  const authorityKey = knowledgeRootIncarnationKey(root);
  const graph = useKnowledgeRecallGraph(root.id, authorityKey, useScopedGraph);
  if (graph.isAuthorityLoading) return <Skeleton variant="block" />;
  if (graph.isError)
    return (
      <ErrorState
        title="Could not load records"
        description={errorText(graph.error)}
        action={<Button onClick={() => void graph.refetch()}>Retry</Button>}
      />
    );
  return graph.data ? (
    <KnowledgeRecallBrowser
      key={authorityKey}
      rootId={root.id}
      authorityKey={authorityKey}
      graph={graph.data}
      useRecordQuery={useScopedRecord}
    />
  ) : null;
}

function Store({
  root,
  authority,
}: {
  root: KnowledgeStoreRootView;
  authority: ApiRequestScope;
}) {
  const [open, setOpen] = useState(false);
  return (
    <details
      className="project-knowledge-stores__store"
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary>{root.displayName}</summary>
      {open && <KnowledgeSourceSearch root={root} />}
      {open && root.adapterId !== MARKDOWN_FOLDER_ADAPTER_ID && (
        <StoreRecords root={root} authority={authority} />
      )}
    </details>
  );
}

export function ProjectKnowledgeStores({
  slug,
  projectId,
}: {
  slug: string;
  projectId?: string;
}) {
  const authority = useHostRequestAuthorityScope();
  return authority ? (
    <ScopedProjectKnowledgeStores
      key={`${projectId}:${slug}:${authority.apiBase}:${authority.authorityKey}`}
      projectId={projectId}
      authority={authority}
    />
  ) : (
    <p>Connect to this Station to read project knowledge.</p>
  );
}

/**
 * Browses the libraries connected to this Project. The Knowledge libraries
 * section above reads the same registry and owns its loading, failure, empty
 * and create states, so this says nothing until there is a library to open.
 */
function ScopedProjectKnowledgeStores({
  projectId,
  authority,
}: {
  projectId?: string;
  authority: ApiRequestScope;
}) {
  const roots = useKnowledgeRootsQuery({
    requestScope: authority,
    requireRequestScope: true,
    keepPreviousData: false,
  });
  if (!projectId)
    return (
      <p>
        Project identity is unavailable. Reload the Project before reading its
        libraries.
      </p>
    );
  const stores = roots.isError
    ? []
    : (roots.data?.filter((root) => isProjectKnowledgeRoot(root, projectId)) ??
      []);
  if (!stores.length) return null;
  return (
    <div className="project-knowledge-stores">
      <PageRow
        label={
          <>
            Browse knowledge libraries{' '}
            <InfoTip label="Project knowledge libraries">
              Browse records in libraries connected to this Project. Project
              agents can read records with the Knowledge tools when their
              permissions allow it.
            </InfoTip>
          </>
        }
      />
      {stores.map((root) => (
        <Store
          key={knowledgeRootIncarnationKey(root)}
          root={root}
          authority={authority}
        />
      ))}
    </div>
  );
}
