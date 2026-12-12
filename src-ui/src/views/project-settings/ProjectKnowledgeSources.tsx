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
import { useRef, useState } from 'react';
import { Button } from '../../components/Button';
import { RefreshGlyph } from '../../components/icons/Glyph';
import { MarkdownFolderRow } from '../../components/MarkdownFolderRow';
import { ConfirmModal } from '../../components/modals/ConfirmModal';
import { PageSection } from '../../components/PageSection';
import { SkeletonBlock } from '../../components/state';
import { userFacingErrorMessage } from '../../utils/errorText';
import { describeStationFailure } from '../../utils/stationFailure';
import { ProjectDocumentImport } from './ProjectDocumentImport';

export function ProjectKnowledgeSources({
  slug,
  projectId,
  authority,
}: {
  slug: string;
  projectId?: string;
  authority: ApiRequestScope & { draftRecoveryKey?: string };
}) {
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
    !checkingPermissions &&
    !capabilities.isError &&
    capabilities.data?.canManageSources === true;
  const create = useCreateKnowledgeRootMutation(authority);
  const attach = useAttachKnowledgeRootProjectMutation(authority);
  const validate = useValidateKnowledgeRootMutation(authority);
  const disconnect = useDeleteKnowledgeRootMutation(authority);
  const connection = useRef<HTMLDetailsElement>(null);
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
  const busy =
    create.isPending ||
    disconnect.isPending ||
    validate.isPending ||
    attach.isPending;
  const canCheck =
    !busy &&
    !adapters.isError &&
    capabilities.data?.canCheckHostPaths &&
    !!path.trim() &&
    adapters.data?.some((adapter) => adapter.id === adapterId);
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
  async function add(existing: boolean) {
    setError(undefined);
    setNotice(undefined);
    try {
      const result = await create.mutateAsync({
        scope: { kind: 'project', projectSlug: slug },
        expectedProjectId: projectId,
        adapterId: existing ? adapterId : 'kit-default-store',
        ...(existing ? { storeRoot: path } : {}),
        ...(existing && folder
          ? { expectedFolderIdentity: checked?.folderIdentity }
          : {}),
        ...(name.trim() ? { displayName: name.trim() } : {}),
      });
      setNotice(
        result.adapterId === MARKDOWN_FOLDER_ADAPTER_ID
          ? `Connected ${result.displayName} for read-only search.`
          : `Connected ${result.displayName}. You can add documents or browse its records.`,
      );
      setName('');
      if (existing) {
        setPath('');
        setChecked(undefined);
        if (connection.current) connection.current.open = false;
      }
    } catch (cause) {
      const failure = describeStationFailure(cause);
      const sharingFolder = existing && folder;
      if (sharingFolder) setChecked(undefined);
      setError(
        sharingFolder && failure.unexplained
          ? 'Check the folder again before sharing.'
          : failure.body,
      );
    }
  }
  async function check() {
    setError(undefined);
    setChecked(undefined);
    const candidate = { path, adapterId };
    try {
      const result = await validate.mutateAsync({ adapterId, storeRoot: path });
      if (!result.ok)
        setError(result.reason ?? 'This store could not be validated.');
      else if (folder && !result.folderIdentity)
        setError('Update Station to verify this folder.');
      else setChecked({ ...candidate, folderIdentity: result.folderIdentity });
    } catch (cause) {
      setError(userFacingErrorMessage(cause));
    }
  }
  if (!projectId)
    return (
      <p>
        Project identity is unavailable. Reload the Project before managing
        sources.
      </p>
    );
  return (
    <PageSection
      title="Documents and knowledge"
      bodyClassName="content-stack"
      actions={
        <Button
          variant="ghost"
          aria-label="Refresh sources"
          title="Refresh sources"
          disabled={busy || roots.isFetching || !sourcesAvailable}
          onClick={() => void roots.refetch()}
        >
          <RefreshGlyph />
        </Button>
      }
    >
      {roots.isPending ? (
        <SkeletonBlock count={1} label="Loading sources" />
      ) : roots.isError ? (
        <div role="alert">
          <p>{userFacingErrorMessage(roots.error)}</p>
          <Button onClick={() => void roots.refetch()}>Retry sources</Button>
        </div>
      ) : (
        <>
          {projectRoots.length ? (
            <ul className="project-sources__list">
              {projectRoots.map((root) => {
                const control = canManage && (
                  <Button
                    disabled={busy || root.adapterId === 'conversation-store'}
                    onClick={() => {
                      setSelected(root);
                      setNotice(undefined);
                      disconnect.reset();
                    }}
                  >
                    Disconnect
                  </Button>
                );
                return root.adapterId === MARKDOWN_FOLDER_ADAPTER_ID ? (
                  <li key={root.id}>
                    <MarkdownFolderRow root={root} control={control} />
                  </li>
                ) : (
                  <li key={root.id}>
                    <div>
                      <strong>{root.displayName}</strong>
                      <p className="project-sources__hint">
                        Project document library
                      </p>
                      <details className="project-sources__diagnostics">
                        <summary>Library details</summary>
                        <p>Format: {root.adapterId}</p>
                        <code>{root.storeRoot}</code>
                        <p>
                          Registration is separate from successful reading or
                          indexing.
                        </p>
                      </details>
                    </div>
                    {control}
                  </li>
                );
              })}
            </ul>
          ) : (
            <p>No document library is connected yet.</p>
          )}
          {legacyRoots.length > 0 &&
            canManage &&
            capabilities.data?.canAttachLegacy && (
              <div>
                <h3>Legacy stores awaiting attachment</h3>
                <p>
                  These registrations name this Project but have no durable
                  Project identity. Attach a selected store to make it available
                  to this Project. Its files stay in place.
                </p>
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
          {canManage && (
            <div className="project-sources__form">
              <div className="project-sources__actions">
                <label>
                  Source name (optional)
                  <input
                    value={name}
                    disabled={busy}
                    onChange={(event) => setName(event.target.value)}
                  />
                </label>
                {projectRoots.some(
                  (root) => root.adapterId === 'kit-default-store',
                ) ? (
                  <p>A document library is connected.</p>
                ) : (
                  <Button
                    disabled={busy || roots.isFetching}
                    pending={create.isPending}
                    onClick={() => void add(false)}
                  >
                    Create document library
                  </Button>
                )}
              </div>
              <details
                ref={connection}
                className="project-sources__diagnostics"
              >
                <summary>Connect an existing library on this Station</summary>
                <div className="content-stack">
                  <div className="project-sources__actions">
                    {adapters.isError ? (
                      <div role="alert">
                        <p>{userFacingErrorMessage(adapters.error)}</p>
                        <Button onClick={() => void adapters.refetch()}>
                          Retry store formats
                        </Button>
                      </div>
                    ) : (
                      <label>
                        Store format
                        <select
                          value={adapterId}
                          disabled={busy || adapters.isPending}
                          onChange={(event) => {
                            setAdapterId(event.target.value);
                            setNotice(undefined);
                            setError(undefined);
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
                        </select>
                      </label>
                    )}
                    <label>
                      Path on the Station host
                      <input
                        value={path}
                        disabled={busy}
                        onChange={(event) => {
                          setPath(event.target.value);
                          setNotice(undefined);
                          setError(undefined);
                          setChecked(undefined);
                        }}
                      />
                    </label>
                  </div>
                  {folder && (
                    <p className="project-sources__hint">
                      Project members and agents with access can read Markdown
                      and text files here, including future edits.
                    </p>
                  )}
                  <div className="project-sources__actions">
                    <Button
                      disabled={!canCheck}
                      pending={validate.isPending}
                      onClick={() => void check()}
                    >
                      Check source
                    </Button>
                    <Button
                      variant="primary"
                      disabled={
                        !canCheck ||
                        checked?.path !== path ||
                        checked?.adapterId !== adapterId
                      }
                      onClick={() => void add(true)}
                    >
                      {folder ? 'Share folder' : 'Connect store'}
                    </Button>
                  </div>
                  {checked?.path === path &&
                    checked?.adapterId === adapterId && (
                      <p role="status">
                        {folder
                          ? 'Folder checked. Share it to enable read-only search.'
                          : 'Source accepted for registration. This does not confirm that the path exists or that records can be read.'}
                      </p>
                    )}
                </div>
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
        <div role="alert">
          <p>{userFacingErrorMessage(capabilities.error)}</p>
          <Button onClick={() => void capabilities.refetch()}>
            Retry source permissions
          </Button>
        </div>
      )}
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      <ProjectDocumentImport
        key={JSON.stringify([
          authority.apiBase,
          authority.authorityKey,
          projectId,
        ])}
        projectId={projectId}
        roots={projectRoots}
        authority={authority}
        sourcesAvailable={sourcesAvailable}
        canManage={canManage && sourcesAvailable && !roots.isFetching}
        permissionPending={checkingPermissions || roots.isFetching}
      />
      <ConfirmModal
        isOpen={Boolean(legacy)}
        title="Attach legacy store?"
        message={`Attach ${legacy?.displayName ?? 'this store'} to this Project's current identity. Project members with view access will be able to read its records. Its files stay in place.`}
        confirmLabel="Attach store"
        confirmDisabled={!canManage || !capabilities.data?.canAttachLegacy}
        pending={attach.isPending}
        error={
          checkingPermissions
            ? 'Checking source management permission…'
            : !canManage || !capabilities.data?.canAttachLegacy
              ? 'Source attachment is no longer available to this connection.'
              : attach.isError
                ? userFacingErrorMessage(attach.error)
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
                ? userFacingErrorMessage(disconnect.error)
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
