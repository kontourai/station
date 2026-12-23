import type {
  KnowledgeStoreRoot,
  KnowledgeStoreRootView,
} from '@kontourai/station-contracts/knowledge-store';
import {
  useDeleteKnowledgeRootMutation,
  useKnowledgeRootsQuery,
  useKnowledgeSourceCapabilitiesQuery,
} from '@kontourai/station-sdk';
import { useRef, useState } from 'react';
import { Button } from '../components/Button';
import { FolderGlyph } from '../components/icons/Glyph';
import { ConfirmModal } from '../components/modals/ConfirmModal';
import { PageGroup, PageGroupList } from '../components/PageGroup';
import { PageRow } from '../components/PageRow';
import { useHostRequestAuthorityScope } from '../contexts/ApiBaseContext';

/** Libraries whose Project no longer exists. A listed Project always keeps its own. */
export function leftoverLibraries(
  roots: readonly KnowledgeStoreRootView[],
  projects: readonly { id: string; slug: string }[],
): KnowledgeStoreRoot[] {
  return roots.filter((root): root is KnowledgeStoreRoot => {
    if (root.scope.kind !== 'project' || !root.storeRoot || root.readPolicy)
      return false;
    const { projectSlug } = root.scope;
    return !projects.some((project) =>
      root.projectId
        ? project.id === root.projectId
        : project.slug === projectSlug,
    );
  });
}

/**
 * Deleting a Project keeps its libraries. Their page is gone with the Project,
 * so this is where they can be disconnected.
 */
export function LeftoverLibraries({
  projects,
}: {
  /** Undefined until the whole list is known: a missing Project looks deleted. */
  projects: readonly { id: string; slug: string }[] | undefined;
}) {
  const authority = useHostRequestAuthorityScope() ?? undefined;
  const capabilities = useKnowledgeSourceCapabilitiesQuery(authority);
  const canManage =
    !capabilities.isError && capabilities.data?.canManageSources === true;
  const roots = useKnowledgeRootsQuery({
    requestScope: authority,
    requireRequestScope: true,
    keepPreviousData: false,
  });
  const disconnect = useDeleteKnowledgeRootMutation(authority);
  const [selected, setSelected] = useState<KnowledgeStoreRoot>();
  const place = useRef<HTMLDivElement>(null);
  const libraries =
    canManage && projects && roots.data && !roots.isError
      ? leftoverLibraries(roots.data, projects)
      : [];
  return (
    // Keeps the keyboard's place when the last row goes.
    <div ref={place} tabIndex={-1} className="knowledge-status__leftover">
      {libraries.length > 0 && (
        <PageGroup label="Libraries of deleted Projects">
          <PageGroupList>
            {libraries.map((root) => (
              <PageRow
                key={root.id}
                icon={<FolderGlyph />}
                title={root.displayName}
                description="Its Project was deleted. The files are still here."
                control={
                  <Button
                    aria-label={`Disconnect ${root.displayName}`}
                    onClick={() => {
                      disconnect.reset();
                      setSelected(root);
                    }}
                  >
                    Disconnect
                  </Button>
                }
              >
                <details className="knowledge-status__folder">
                  <summary>Show folder</summary>
                  <bdi dir="ltr">{root.storeRoot}</bdi>
                </details>
              </PageRow>
            ))}
          </PageGroupList>
        </PageGroup>
      )}
      <ConfirmModal
        isOpen={Boolean(selected)}
        title="Disconnect this library?"
        overlayClassName="responsive-sheet"
        message={`Station stops using “${selected?.displayName ?? 'this library'}”. Its files stay where they are.`}
        confirmLabel="Disconnect"
        pending={disconnect.isPending}
        error={
          disconnect.isError ? "Couldn't disconnect the library." : undefined
        }
        onCancel={() => setSelected(undefined)}
        onConfirm={() => {
          if (!selected) return;
          void disconnect
            .mutateAsync({ rootId: selected.id, expectedRoot: selected })
            .then(() => {
              setSelected(undefined);
              requestAnimationFrame(() => place.current?.focus());
            })
            .catch(() => {});
        }}
      />
    </div>
  );
}
