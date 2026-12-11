import {
  isProjectKnowledgeRoot,
  type KnowledgeStoreRoot,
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
import { ConfirmModal } from '../../components/modals/ConfirmModal';
import { PageSection } from '../../components/PageSection';
import { ResponsiveSurfaceActions } from '../../components/ResponsiveDialogSurface';
import { Empty, ErrorState, SkeletonBlock } from '../../components/state';
import './ProjectSourcesSection.css';

function libraryFormat(id: string, displayName: string) {
  if (id === 'kit-default-store') return 'Station file library';
  if (id === 'kit-obsidian-store') return 'Obsidian vault';
  return displayName;
}

export default function ProjectKnowledgeSources({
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
  const create = useCreateKnowledgeRootMutation(authority);
  const attach = useAttachKnowledgeRootProjectMutation(authority);
  const validate = useValidateKnowledgeRootMutation(authority);
  const disconnect = useDeleteKnowledgeRootMutation(authority);
  const [path, setPath] = useState('');
  const [adapterId, setAdapterId] = useState('kit-default-store');
  const [name, setName] = useState('');
  const [checked, setChecked] = useState<{ path: string; adapterId: string }>();
  const [selected, setSelected] = useState<KnowledgeStoreRoot>();
  const [legacy, setLegacy] = useState<KnowledgeStoreRoot>();
  const [error, setError] = useState<string>();
  const [notice, setNotice] = useState<string>();
  const busy =
    create.isPending ||
    disconnect.isPending ||
    validate.isPending ||
    attach.isPending;
  const sourcesAvailable = !roots.isPending && !roots.isError;
  const currentRoots = sourcesAvailable ? roots.data : undefined;
  const projectRoots =
    currentRoots?.filter((root) => isProjectKnowledgeRoot(root, projectId)) ??
    [];
  const attachableLibraries =
    currentRoots?.filter(
      (root): root is KnowledgeStoreRoot =>
        Boolean(root.storeRoot) &&
        root.scope.kind === 'project' &&
        root.scope.projectSlug === slug &&
        root.readPolicy === undefined &&
        !root.projectId,
    ) ?? [];
  async function connect() {
    setError(undefined);
    setNotice(undefined);
    try {
      const result = await create.mutateAsync({
        scope: { kind: 'project', projectSlug: slug },
        expectedProjectId: projectId,
        adapterId,
        storeRoot: path,
        ...(name.trim() ? { displayName: name.trim() } : {}),
      });
      setNotice(`Connected ${result.displayName}.`);
      setChecked(undefined);
    } catch {
      setError("Couldn't connect the library.");
    }
  }
  async function check() {
    setError(undefined);
    setChecked(undefined);
    const candidate = { path, adapterId };
    try {
      const result = await validate.mutateAsync({ adapterId, storeRoot: path });
      if (result.ok) setChecked(candidate);
      else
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
        !roots.isPending &&
        !roots.isError && (
          <Button
            disabled={busy || roots.isFetching}
            onClick={() => void roots.refetch()}
          >
            Refresh libraries
          </Button>
        )
      }
    >
      {roots.isPending ? (
        <SkeletonBlock count={1} label="Loading libraries" />
      ) : roots.isError ? (
        <ErrorState
          title="Couldn't load knowledge libraries"
          action={
            <Button onClick={() => void roots.refetch()}>
              Retry libraries
            </Button>
          }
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
                    {storeRoot && root.adapterId !== 'conversation-store' && (
                      <Button
                        disabled={busy}
                        onClick={() => {
                          setSelected({ ...root, storeRoot });
                          disconnect.reset();
                        }}
                      >
                        Disconnect
                      </Button>
                    )}
                  </li>
                );
              })}
            </ul>
          ) : canManage ? (
            <Empty
              variant="compact"
              label="Library connections are optional"
              description="Only the Station operator can connect one. Documents below work independently."
            />
          ) : null}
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
                    Connect library
                  </Button>
                </ResponsiveSurfaceActions>
                {checked?.path === path && checked?.adapterId === adapterId && (
                  <p role="status">
                    Ready to connect. Reading and indexing are checked
                    separately.
                  </p>
                )}
              </div>
            </details>
          )}
          {!canManage && !checkingPermissions && !capabilities.isError && (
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
      {notice && <p role="status">{notice}</p>}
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
