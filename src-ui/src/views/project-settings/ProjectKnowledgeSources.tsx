import {
  isProjectKnowledgeRoot,
  type KnowledgeStoreRoot,
  MARKDOWN_FOLDER_ADAPTER_ID,
} from '@kontourai/station-contracts/knowledge-store';
import {
  useAttachKnowledgeRootProjectMutation,
  useCreateKnowledgeRootMutation,
  useDeleteKnowledgeRootMutation,
  useKnowledgeAdaptersQuery,
  useKnowledgeRootsQuery,
  useKnowledgeSourceCapabilitiesQuery,
  useValidateKnowledgeRootMutation,
} from '@kontourai/station-sdk';
import type { ApiRequestScope } from '@kontourai/station-sdk/client';
import { Select } from '@kontourai/ui/react';
import { useId, useState } from 'react';
import { Button } from '../../components/Button';
import { MarkdownFolderRow } from '../../components/MarkdownFolderRow';
import { ConfirmModal } from '../../components/modals/ConfirmModal';
import { PageSection } from '../../components/PageSection';
import { ResponsiveSurfaceActions } from '../../components/ResponsiveDialogSurface';
import { Empty, ErrorState, SkeletonBlock } from '../../components/state';
import { ProjectDocumentImport } from './ProjectDocumentImport';
import './ProjectSourcesSection.css';

function libraryFormat(id: string, displayName: string) {
  if (id === 'kit-default-store') return 'Station file library';
  if (id === 'kit-obsidian-store') return 'Obsidian vault';
  return displayName;
}

/** Takes focus only when the control that led here is gone and dropped it. */
function catchLostFocus(node: HTMLElement | null) {
  if (node && document.activeElement === document.body) node.focus();
}

export function ProjectKnowledgeSources({
  slug,
  projectId,
  authority,
}: {
  slug: string;
  projectId: string;
  authority: ApiRequestScope;
}) {
  const formatId = useId();
  const roots = useKnowledgeRootsQuery({
    requestScope: authority,
    requireRequestScope: true,
    keepPreviousData: false,
  });
  const adapters = useKnowledgeAdaptersQuery({
    requestScope: authority,
    requireRequestScope: true,
    keepPreviousData: false,
  });
  const capabilities = useKnowledgeSourceCapabilitiesQuery(authority);
  const checkingPermissions =
    capabilities.isPending ||
    capabilities.isFetching ||
    capabilities.isPlaceholderData;
  const canManage =
    !roots.isPending &&
    !roots.isFetching &&
    !roots.isError &&
    !checkingPermissions &&
    !capabilities.isError &&
    capabilities.data?.canManageSources === true;
  // Confirmed, unlike `!canManage`, which is also true while anything reloads.
  const readOnly =
    !checkingPermissions &&
    !capabilities.isError &&
    capabilities.data?.canManageSources !== true;
  const create = useCreateKnowledgeRootMutation(authority);
  const attach = useAttachKnowledgeRootProjectMutation(authority);
  const validate = useValidateKnowledgeRootMutation(authority);
  const disconnect = useDeleteKnowledgeRootMutation(authority);
  const [path, setPath] = useState('');
  const [adapterId, setAdapterId] = useState('kit-default-store');
  const folder = adapterId === MARKDOWN_FOLDER_ADAPTER_ID;
  const [name, setName] = useState('');
  const [checked, setChecked] = useState<{
    path: string;
    adapterId: string;
    folderIdentity?: string;
  }>();
  const [selected, setSelected] = useState<KnowledgeStoreRoot>();
  const [legacy, setLegacy] = useState<KnowledgeStoreRoot>();
  const [error, setError] = useState<string>();
  const [notice, setNotice] = useState<string>();
  // Set by the press itself, so a second press cannot add another library
  // before the mutation reports that it is running.
  const [adding, setAdding] = useState<'new' | 'existing'>();
  const busy =
    adding !== undefined ||
    disconnect.isPending ||
    validate.isPending ||
    attach.isPending;
  const sourcesAvailable = !roots.isPending && !roots.isError;
  const currentRoots = sourcesAvailable ? roots.data : undefined;
  const projectRoots =
    currentRoots?.filter((root) => isProjectKnowledgeRoot(root, projectId)) ??
    [];
  const importRoots = projectRoots.filter(
    (root): root is KnowledgeStoreRoot => root.storeRoot !== undefined,
  );
  const attachableLibraries =
    currentRoots?.filter(
      (root): root is KnowledgeStoreRoot =>
        Boolean(root.storeRoot) &&
        root.scope.kind === 'project' &&
        root.scope.projectSlug === slug &&
        root.readPolicy === undefined &&
        !root.projectId,
    ) ?? [];
  const canCreate =
    canManage &&
    projectRoots.every((root) => root.adapterId === MARKDOWN_FOLDER_ADAPTER_ID);
  const refreshBlocked = busy || roots.isFetching;
  async function createLibrary() {
    setAdding('new');
    setError(undefined);
    setNotice(undefined);
    try {
      const result = await create.mutateAsync({
        scope: { kind: 'project', projectSlug: slug },
        expectedProjectId: projectId,
        adapterId: 'kit-default-store',
      });
      setNotice(`Created ${result.displayName}.`);
    } catch {
      setError("Couldn't create the library.");
    } finally {
      setAdding(undefined);
    }
  }
  async function connect() {
    setAdding('existing');
    setError(undefined);
    setNotice(undefined);
    try {
      const result = await create.mutateAsync({
        scope: { kind: 'project', projectSlug: slug },
        expectedProjectId: projectId,
        adapterId,
        storeRoot: path,
        ...(folder ? { expectedFolderIdentity: checked?.folderIdentity } : {}),
        ...(name.trim() ? { displayName: name.trim() } : {}),
      });
      setNotice(
        folder
          ? `Connected ${result.displayName} for read-only search.`
          : `Connected ${result.displayName}.`,
      );
      setName('');
      setChecked(undefined);
    } catch {
      if (folder) setChecked(undefined);
      setError(
        folder
          ? 'Check the folder again before sharing.'
          : "Couldn't connect the library.",
      );
    } finally {
      setAdding(undefined);
    }
  }
  async function check() {
    setError(undefined);
    setChecked(undefined);
    const candidate = { path, adapterId };
    try {
      const result = await validate.mutateAsync({ adapterId, storeRoot: path });
      if (result.ok) {
        if (folder && !result.folderIdentity)
          setError('Update Station to verify this folder.');
        else
          setChecked({ ...candidate, folderIdentity: result.folderIdentity });
      } else
        setError(
          "Station can't use this path as a library. Check the path and format.",
        );
    } catch {
      setError("Couldn't check the library path.");
    }
  }
  return (
    <PageSection
      title="Knowledge libraries"
      region
      bodyClassName="project-sources"
      actions={
        // One button for every state, aria-disabled rather than disabled, so
        // keyboard focus survives the read it starts.
        <Button
          className="project-sources__refresh"
          aria-disabled={refreshBlocked || undefined}
          aria-busy={roots.isFetching || undefined}
          onClick={() => {
            if (!refreshBlocked) void roots.refetch();
          }}
        >
          {roots.isError ? 'Retry libraries' : 'Refresh libraries'}
        </Button>
      }
    >
      {roots.isPending ? (
        <SkeletonBlock count={1} label="Loading libraries" />
      ) : roots.isError ? (
        <ErrorState
          variant="compact"
          title="Couldn't load knowledge libraries"
        />
      ) : (
        <>
          {projectRoots.length ? (
            <ul className="project-sources__list">
              {projectRoots.map((root) => {
                const format = adapters.data?.find(
                  ({ id }) => id === root.adapterId,
                )?.displayName;
                const storeRoot = canManage ? root.storeRoot : undefined;
                const disconnectControl = storeRoot &&
                  root.adapterId !== 'conversation-store' && (
                    <Button
                      disabled={busy}
                      onClick={() => {
                        setSelected({ ...root, storeRoot });
                        disconnect.reset();
                      }}
                    >
                      Disconnect
                    </Button>
                  );
                if (root.adapterId === MARKDOWN_FOLDER_ADAPTER_ID && storeRoot)
                  return (
                    <li key={root.id}>
                      <MarkdownFolderRow
                        root={{ ...root, storeRoot }}
                        control={disconnectControl}
                      />
                    </li>
                  );
                return (
                  <li key={root.id}>
                    <div>
                      <strong>{root.displayName}</strong>
                      {(format || storeRoot) && (
                        <details className="project-sources__diagnostics">
                          <summary>Library details</summary>
                          {format && (
                            <p>
                              Format: {libraryFormat(root.adapterId, format)}
                            </p>
                          )}
                          {storeRoot && <code>{storeRoot}</code>}
                        </details>
                      )}
                    </div>
                    {disconnectControl}
                  </li>
                );
              })}
            </ul>
          ) : (
            <Empty
              variant="compact"
              label="Knowledge libraries appear here"
              description={
                readOnly
                  ? 'The Station operator can create or connect one.'
                  : 'Create one to import documents, or connect one you already have.'
              }
            />
          )}
          {canCreate && (
            <div className="project-sources__actions">
              <Button
                pending={adding === 'new'}
                disabled={busy}
                onClick={() => void createLibrary()}
              >
                Create library
              </Button>
            </div>
          )}
          {attachableLibraries.length > 0 &&
            canManage &&
            capabilities.data?.canAttachLegacy && (
              <div>
                <h3 className="project-sources__subheading">
                  Libraries waiting to be attached
                </h3>
                <ul className="project-sources__list">
                  {attachableLibraries.map((root) => (
                    <li key={root.id}>
                      <div>
                        <strong>{root.displayName}</strong>
                        <details className="project-sources__diagnostics">
                          <summary>Library details</summary>
                          <code>{root.storeRoot}</code>
                        </details>
                      </div>
                      <Button
                        disabled={busy}
                        onClick={() => {
                          setLegacy(root);
                          attach.reset();
                        }}
                      >
                        Attach to this Project
                      </Button>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          {canManage && (
            <details className="project-sources__diagnostics">
              <summary>Connect an existing library on this Station</summary>
              <div className="project-sources__form">
                {adapters.isError ? (
                  <ErrorState
                    title="Couldn't load library formats"
                    action={
                      <Button onClick={() => void adapters.refetch()}>
                        Retry formats
                      </Button>
                    }
                  />
                ) : (
                  <label htmlFor={formatId}>
                    Library format
                    <Select
                      id={formatId}
                      value={adapterId}
                      disabled={busy || adapters.isPending}
                      onChange={(event) => {
                        setAdapterId(event.target.value);
                        setChecked(undefined);
                      }}
                    >
                      {adapters.data
                        ?.filter(
                          (adapter) => adapter.id !== 'conversation-store',
                        )
                        .map((adapter) => (
                          <option key={adapter.id} value={adapter.id}>
                            {libraryFormat(adapter.id, adapter.displayName)}
                          </option>
                        ))}
                    </Select>
                  </label>
                )}
                <label>
                  Library name (optional)
                  <input
                    value={name}
                    disabled={busy}
                    onChange={(event) => setName(event.target.value)}
                  />
                </label>
                <label>
                  Path on the Station host
                  <input
                    value={path}
                    disabled={busy}
                    onChange={(event) => {
                      setPath(event.target.value);
                      setChecked(undefined);
                    }}
                  />
                </label>
                {folder && (
                  <p className="project-sources__hint">
                    Project members and agents with access can read Markdown and
                    text files here, including future edits.
                  </p>
                )}
                <ResponsiveSurfaceActions className="project-sources__actions">
                  <Button
                    disabled={
                      busy ||
                      !capabilities.data?.canCheckHostPaths ||
                      !path.trim() ||
                      !adapters.data?.some(
                        (adapter) => adapter.id === adapterId,
                      )
                    }
                    pending={validate.isPending}
                    onClick={() => void check()}
                  >
                    Check library
                  </Button>
                  <Button
                    disabled={
                      busy ||
                      checked?.path !== path ||
                      checked?.adapterId !== adapterId
                    }
                    onClick={() => void connect()}
                  >
                    {folder ? 'Share folder' : 'Connect library'}
                  </Button>
                </ResponsiveSurfaceActions>
                {checked?.path === path && checked?.adapterId === adapterId && (
                  <p role="status">
                    {folder
                      ? 'Folder checked. Share it to enable read-only search.'
                      : 'Ready to connect. Reading and indexing are checked separately.'}
                  </p>
                )}
              </div>
            </details>
          )}
          {readOnly && projectRoots.length > 0 && (
            <p className="page-section__description">
              You can read connected libraries. The Station operator manages
              them.
            </p>
          )}
        </>
      )}
      {checkingPermissions && (
        <SkeletonBlock count={1} label="Checking library permissions" />
      )}
      {capabilities.isError && (
        <ErrorState
          title="Couldn't check library permissions"
          action={
            <Button onClick={() => void capabilities.refetch()}>
              Retry permissions
            </Button>
          }
        />
      )}
      {error && <ErrorState variant="compact" title={error} />}
      {notice && (
        <p role="status" tabIndex={-1} ref={catchLostFocus}>
          {notice}
        </p>
      )}
      <ProjectDocumentImport
        key={JSON.stringify([
          authority.apiBase,
          authority.authorityKey,
          projectId,
        ])}
        projectId={projectId}
        roots={importRoots}
        authority={authority}
        sourcesAvailable={sourcesAvailable}
        canManage={canManage}
        permissionPending={checkingPermissions || roots.isFetching}
      />
      <ConfirmModal
        isOpen={Boolean(legacy)}
        title="Attach this library?"
        overlayClassName="responsive-sheet"
        message={`Attach ${legacy?.displayName ?? 'this library'} to this Project. Members with view access can read its records. Its files stay in place.`}
        confirmLabel="Attach library"
        confirmDisabled={!canManage || !capabilities.data?.canAttachLegacy}
        pending={attach.isPending}
        error={
          checkingPermissions
            ? 'Checking library permissions…'
            : !canManage || !capabilities.data?.canAttachLegacy
              ? 'This connection can no longer attach libraries.'
              : attach.isError
                ? "Couldn't attach the library."
                : undefined
        }
        onCancel={() => setLegacy(undefined)}
        onConfirm={() => {
          if (!legacy || !canManage || !capabilities.data?.canAttachLegacy)
            return;
          void attach
            .mutateAsync({ expectedRoot: legacy, projectSlug: slug, projectId })
            .then(() => setLegacy(undefined))
            .catch(() => {});
        }}
      />
      <ConfirmModal
        isOpen={Boolean(selected)}
        title="Disconnect this library?"
        overlayClassName="responsive-sheet"
        message={`Disconnect ${selected?.displayName ?? 'this library'} from this Project. Its files stay on the Station host.`}
        confirmLabel="Disconnect"
        confirmDisabled={!canManage}
        pending={disconnect.isPending}
        error={
          checkingPermissions
            ? 'Checking library permissions…'
            : !canManage
              ? 'This connection can no longer manage libraries.'
              : disconnect.isError
                ? "Couldn't disconnect the library."
                : undefined
        }
        onCancel={() => setSelected(undefined)}
        onConfirm={() => {
          if (!selected || !canManage) return;
          void disconnect
            .mutateAsync({ rootId: selected.id, expectedRoot: selected })
            .then(() => setSelected(undefined))
            .catch(() => {});
        }}
      />
    </PageSection>
  );
}

export default ProjectKnowledgeSources;
