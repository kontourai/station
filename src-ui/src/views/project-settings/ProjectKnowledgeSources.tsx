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
import { ErrorState, SkeletonBlock } from '../../components/state';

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
  const legacyRoots =
    currentRoots?.filter(
      (root) =>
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
      else setError("Couldn't check the library path.");
    } catch {
      setError("Couldn't check the library path.");
    }
  }
  return (
    <PageSection title="Knowledge libraries">
      {roots.isPending ? (
        <SkeletonBlock count={1} label="Loading sources" />
      ) : roots.isError ? (
        <ErrorState
          title="Couldn't load knowledge libraries"
          action={
            <Button onClick={() => void roots.refetch()}>Retry sources</Button>
          }
        />
      ) : (
        <>
          {projectRoots.length ? (
            <ul className="project-sources__list">
              {projectRoots.map((root) => (
                <li key={root.id}>
                  <div>
                    <strong>{root.displayName}</strong>
                    <details className="project-sources__diagnostics">
                      <summary>Library details</summary>
                      <p>Format: {root.adapterId}</p>
                      <code>{root.storeRoot}</code>
                    </details>
                  </div>
                  {canManage && (
                    <Button
                      disabled={busy || root.adapterId === 'conversation-store'}
                      onClick={() => {
                        setSelected(root);
                        disconnect.reset();
                      }}
                    >
                      Disconnect
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          ) : (
            <p>No document library is connected yet.</p>
          )}
          {legacyRoots.length > 0 &&
            canManage &&
            capabilities.data?.canAttachLegacy && (
              <div>
                <h3>Stores awaiting attachment</h3>
                <ul className="project-sources__list">
                  {legacyRoots.map((root) => (
                    <li key={root.id}>
                      <div>
                        <strong>{root.displayName}</strong>
                        <code>{root.storeRoot}</code>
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
          <Button
            disabled={busy || roots.isFetching}
            onClick={() => void roots.refetch()}
          >
            Refresh sources
          </Button>
          {canManage && (
            <div className="project-sources__form">
              <details className="project-sources__diagnostics">
                <summary>Connect an existing library on this Station</summary>
                {adapters.isError ? (
                  <ErrorState
                    title="Couldn't load store formats"
                    action={
                      <Button onClick={() => void adapters.refetch()}>
                        Retry store formats
                      </Button>
                    }
                  />
                ) : (
                  <label htmlFor={formatId}>
                    Store format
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
                            {adapter.displayName}
                          </option>
                        ))}
                    </Select>
                  </label>
                )}
                <label>
                  Source name (optional)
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
                <ResponsiveSurfaceActions>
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
                    Check source
                  </Button>
                  <Button
                    disabled={
                      busy ||
                      checked?.path !== path ||
                      checked?.adapterId !== adapterId
                    }
                    onClick={() => void connect()}
                  >
                    Connect store
                  </Button>
                </ResponsiveSurfaceActions>
                {checked?.path === path && checked?.adapterId === adapterId && (
                  <p role="status">
                    Ready to connect. Reading and indexing are checked
                    separately.
                  </p>
                )}
              </details>
            </div>
          )}
          {!canManage && !checkingPermissions && !capabilities.isError && (
            <p>
              This connection can read Project stores. Source setup is available
              to the Station operator.
            </p>
          )}
        </>
      )}
      {checkingPermissions && (
        <SkeletonBlock
          count={1}
          label="Checking source management permission"
        />
      )}
      {capabilities.isError && (
        <ErrorState
          title="Couldn't check source permissions"
          action={
            <Button onClick={() => void capabilities.refetch()}>
              Retry source permissions
            </Button>
          }
        />
      )}
      {error && <ErrorState variant="compact" title={error} />}
      {notice && <p role="status">{notice}</p>}
      <ConfirmModal
        isOpen={Boolean(legacy)}
        title="Attach knowledge store?"
        overlayClassName="responsive-sheet"
        message={`Attach ${legacy?.displayName ?? 'this store'} to this Project's current identity. Project members with view access can read its records. Its files stay in place.`}
        confirmLabel="Attach store"
        confirmDisabled={!canManage || !capabilities.data?.canAttachLegacy}
        pending={attach.isPending}
        error={
          checkingPermissions
            ? 'Checking source management permission…'
            : !canManage || !capabilities.data?.canAttachLegacy
              ? 'Source attachment is no longer available to this connection.'
              : attach.isError
                ? "Couldn't attach the knowledge store."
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
        title="Disconnect knowledge source?"
        overlayClassName="responsive-sheet"
        message={`Disconnect ${selected?.displayName ?? 'this source'} from Station's registry. Its files remain on the host.`}
        confirmLabel="Disconnect"
        confirmDisabled={!canManage}
        pending={disconnect.isPending}
        error={
          checkingPermissions
            ? 'Checking source management permission…'
            : !canManage
              ? 'Source management is no longer available to this connection.'
              : disconnect.isError
                ? "Couldn't disconnect the knowledge source."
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
