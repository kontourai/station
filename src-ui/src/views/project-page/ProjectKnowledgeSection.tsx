import {
  StationHttpError,
  updateKnowledgeNamespace,
  uploadKnowledge,
  useGlobalKnowledgeStatusQuery,
  useKnowledgeBulkDeleteMutation,
  useKnowledgeDeleteMutation,
  useKnowledgeDocContentQuery,
  useKnowledgeSaveMutation,
  useKnowledgeScanMutation,
  useKnowledgeUpdateMutation,
  useMigratePreIndexKnowledgeMutation,
} from '@kontourai/station-sdk';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { ActionRow } from '../../components/ActionRow';
import { Button } from '../../components/Button';
import {
  AttachmentGlyph,
  CheckGlyph,
  FolderGlyph,
  TimeGlyph,
} from '../../components/icons/Glyph';
import { ConfirmModal } from '../../components/modals/ConfirmModal';
import {
  describeReadFailure,
  describeWriteFailure,
  ErrorState,
} from '../../components/state';
import { useUnsavedGuard } from '../../hooks/useUnsavedGuard';
import { plural } from '../../utils/plural';
import {
  type KnowledgeScanResult,
  knowledgeScanResultText,
} from '../project-settings/utils';
import { ProjectKnowledgeDocGroup } from './ProjectKnowledgeDocGroup';
import {
  ProjectKnowledgeNamespaceConfig,
  type StorageSettings,
} from './ProjectKnowledgeNamespaceConfig';
import { ProjectKnowledgeRulesEditor } from './ProjectKnowledgeRulesEditor';
import { ProjectKnowledgeScanModal } from './ProjectKnowledgeScanModal';
import { ProjectKnowledgeStores } from './ProjectKnowledgeStores';
import { ProjectKnowledgeViewerModal } from './ProjectKnowledgeViewerModal';
import type {
  DocMeta,
  KnowledgeNamespace,
  KnowledgeStatusSummary,
} from './types';
import {
  buildKnowledgeScanOptions,
  splitKnowledgeDocs,
  timeAgo,
} from './utils';

export function ProjectKnowledgeSection({
  slug,
  projectId,
  projectWorkingDirectory,
  docs,
  docsError = false,
  docsFailure,
  onRetryDocs,
  namespaces,
  knowledgeStatus,
}: {
  slug: string;
  projectId?: string;
  projectWorkingDirectory?: string;
  docs: DocMeta[];
  docsError?: boolean;
  docsFailure?: unknown;
  onRetryDocs?: () => void;
  namespaces: KnowledgeNamespace[];
  knowledgeStatus?: KnowledgeStatusSummary | null;
}) {
  const qc = useQueryClient();
  const [selectedNs, setSelectedNs] = useState<string | null>(null);
  const [draft, setDraft] = useState<{
    id: string | null;
    original: string;
    content: string;
  } | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [uploadFailures, setUploadFailures] = useState<
    Array<{ filename: string; error: unknown }>
  >([]);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [showScanDialog, setShowScanDialog] = useState(false);
  const [scanInclude, setScanInclude] = useState('');
  const [scanExclude, setScanExclude] = useState('');
  const [scanResult, setScanResult] = useState<KnowledgeScanResult | null>(
    null,
  );
  const [selectedDocs, setSelectedDocs] = useState<Set<string>>(new Set());
  const [dirOpen, setDirOpen] = useState(true);
  const [uploadOpen, setUploadOpen] = useState(true);
  const [storageDraft, setStorageDraft] = useState<StorageSettings | null>(
    null,
  );
  const storage = useMutation({
    mutationFn: ({ id, settings }: { id: string; settings: StorageSettings }) =>
      updateKnowledgeNamespace(slug, id, settings),
    onSuccess: async () => {
      await Promise.all(
        ['namespaces', 'docs', 'status'].map((view) =>
          qc.invalidateQueries({ queryKey: ['knowledge', view, slug] }),
        ),
      );
      setStorageDraft(null);
      setSelectedDocs(new Set());
    },
  });
  const [viewingDoc, setViewingDoc] = useState<DocMeta | null>(null);
  const [pendingRemoval, setPendingRemoval] = useState<DocMeta[]>([]);

  const rulesId =
    docs.find(
      (doc) => doc.namespace === 'rules' && doc.filename === 'project-rules.md',
    )?.id ?? null;
  const rules = useKnowledgeDocContentQuery(
    slug,
    selectedNs === 'rules' && !docsError ? rulesId : null,
    'rules',
    { staleTime: 0, retry: false },
  );
  const createRules = useKnowledgeSaveMutation(slug, 'rules');
  const updateRules = useKnowledgeUpdateMutation(slug, 'rules');
  const savingRules = createRules.isPending || updateRules.isPending;
  const original = rulesId ? rules.data : '';
  const rulesChanged =
    draft !== null && (draft.id !== rulesId || draft.original !== original);
  const { guard, DiscardModal } = useUnsavedGuard(
    draft !== null || storageDraft !== null,
    () => {
      setStorageDraft(null);
      setDraft(null);
      return true;
    },
  );
  const viewing = useKnowledgeDocContentQuery(
    slug,
    viewingDoc && !viewingDoc.textLost ? viewingDoc.id : null,
    viewingDoc?.namespace,
    { staleTime: 0, retry: false },
  );
  const deleteMutation = useKnowledgeDeleteMutation(slug);
  const bulkDeleteMutation = useKnowledgeBulkDeleteMutation(slug);
  const scanMutation = useKnowledgeScanMutation(slug);
  const migrate = useMigratePreIndexKnowledgeMutation();
  const searchStatus = useGlobalKnowledgeStatusQuery();

  const { filteredDocs, dirDocs, uploadDocs } = splitKnowledgeDocs(
    docsError ? [] : docs,
    selectedNs,
  );
  const selection = filteredDocs.filter((doc) => selectedDocs.has(doc.id));
  const selectedNamespace =
    selectedNs === null
      ? null
      : namespaces.find((entry) => entry.id === selectedNs) || null;

  const stored = {
    storageDir: selectedNamespace?.storageDir ?? '',
    writeFiles: selectedNamespace?.writeFiles !== false,
  };

  function selectNamespace(id: string | null) {
    if (id === selectedNs || savingRules || storage.isPending) return;
    guard(() => {
      setSelectedDocs(new Set());
      setSelectedNs(id);
      storage.reset();
      createRules.reset();
      updateRules.reset();
    });
  }

  function handleSaveRules() {
    if (
      !draft?.content.trim() ||
      rulesChanged ||
      savingRules ||
      rules.isError ||
      docsError
    )
      return;
    const saved = { onSuccess: () => setDraft(null) };
    if (draft.id) {
      updateRules.mutate({ docId: draft.id, content: draft.content }, saved);
    } else {
      createRules.mutate(
        { filename: 'project-rules.md', content: draft.content },
        saved,
      );
    }
  }

  async function uploadFiles(files: FileList | File[]) {
    setUploading(true);
    setUploadFailures([]);
    const failures: Array<{ filename: string; error: unknown }> = [];
    for (const file of Array.from(files)) {
      try {
        const content = await file.text();
        await uploadKnowledge(
          slug,
          file.name,
          content,
          selectedNs ?? undefined,
        );
      } catch (error) {
        failures.push({ filename: file.name, error });
      }
    }
    qc.invalidateQueries({ queryKey: ['knowledge', 'docs', slug] });
    qc.invalidateQueries({ queryKey: ['knowledge', 'status', slug] });
    if (failures.length > 0) {
      qc.invalidateQueries({ queryKey: ['knowledge', 'namespaces', slug] });
    }
    setUploadFailures(failures);
    setUploading(false);
  }

  function handleDrop(event: React.DragEvent) {
    event.preventDefault();
    setDragOver(false);
    if (
      !uploading &&
      !storage.isPending &&
      event.dataTransfer.files.length > 0
    ) {
      uploadFiles(event.dataTransfer.files);
    }
  }

  function handleScan() {
    setScanResult(null);
    scanMutation.mutate(buildKnowledgeScanOptions(scanInclude, scanExclude), {
      onSuccess: (data: any) => {
        setScanResult(data);
        setShowScanDialog(false);
      },
    });
  }

  const removing = deleteMutation.isPending || bulkDeleteMutation.isPending;
  const removalError = deleteMutation.error ?? bulkDeleteMutation.error;
  const visibleFiles = new Map(
    filteredDocs.map((doc) => [doc.id, doc.filename]),
  );
  const removalChanged = pendingRemoval.some(
    (doc) => visibleFiles.get(doc.id) !== doc.filename,
  );

  function closeRemoval() {
    setPendingRemoval([]);
    deleteMutation.reset();
    bulkDeleteMutation.reset();
  }

  function confirmRemoval() {
    if (
      !pendingRemoval.length ||
      removing ||
      removalChanged ||
      savingRules ||
      storage.isPending
    )
      return;
    const ids = pendingRemoval.map((doc) => doc.id);
    const onSuccess = () => {
      setSelectedDocs((current) => {
        const next = new Set(current);
        for (const id of ids) next.delete(id);
        return next;
      });
      closeRemoval();
    };
    if (ids.length === 1) deleteMutation.mutate(ids[0], { onSuccess });
    else bulkDeleteMutation.mutate(ids, { onSuccess });
  }

  const removalSubject =
    pendingRemoval.length === 1
      ? `"${pendingRemoval[0].filename}"`
      : plural(pendingRemoval.length, 'document');

  function toggleDoc(id: string) {
    setSelectedDocs((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function toggleAllInGroup(groupDocs: DocMeta[]) {
    const ids = groupDocs.map((doc) => doc.id);
    const allSelected = ids.every((id) => selectedDocs.has(id));
    setSelectedDocs((current) => {
      const next = new Set(current);
      for (const id of ids) {
        if (allSelected) next.delete(id);
        else next.add(id);
      }
      return next;
    });
  }

  return (
    <div className="project-page__knowledge">
      <div className="project-page__knowledge-header">
        <div className="project-page__knowledge-title-row">
          <div className="project-page__knowledge-actions">
            {selection.length > 0 && (
              <button
                type="button"
                className="project-page__add-btn project-page__add-btn--danger"
                onClick={() => setPendingRemoval(selection)}
                disabled={removing || savingRules || storage.isPending}
              >
                {`Remove ${selection.length}`}
              </button>
            )}
            {projectWorkingDirectory && (
              <button
                type="button"
                className="project-page__add-btn"
                onClick={() => {
                  scanMutation.reset();
                  setShowScanDialog(true);
                }}
                disabled={scanMutation.isPending}
              >
                {scanMutation.isPending ? '⟳ Scanning…' : 'Index directory'}
              </button>
            )}
          </div>
        </div>
        {knowledgeStatus && knowledgeStatus.totalChunks > 0 && (
          <div className="project-page__knowledge-stats">
            {plural(knowledgeStatus.documentCount, 'document')} ·{' '}
            {plural(knowledgeStatus.totalChunks, 'chunk')}
            {knowledgeStatus.lastIndexed &&
              ` · updated ${timeAgo(knowledgeStatus.lastIndexed)}`}
          </div>
        )}
      </div>

      <ProjectKnowledgeStores slug={slug} projectId={projectId} />
      {!docsError && docs.length > 0 && (
        <details className="editor-disclosure editor-field">
          <summary>Migrate existing knowledge</summary>
          <div className="content-stack">
            <p>
              Copy documents to a Project library and build its index. Originals
              stay in place.
            </p>
            <ActionRow
              className="project-page__knowledge-actions"
              overflowLabel="Migration actions"
              primary={
                <Button
                  variant="primary"
                  pending={migrate.isPending}
                  onClick={() => migrate.mutate({ projectSlug: slug })}
                >
                  Copy and index
                </Button>
              }
            />
            {migrate.isError && (
              <ErrorState
                variant="compact"
                title="Couldn't migrate knowledge"
                description={
                  migrate.error instanceof StationHttpError &&
                  migrate.error.code === 'no_embedding_provider'
                    ? 'Enable an embedding model in Customize → Providers, then try again.'
                    : 'Check the destination library before trying again.'
                }
              />
            )}
            {migrate.data && (
              <p role="status">
                Migrated {plural(migrate.data.documentsMigrated, 'document')}.
                {migrate.data.namespaceResults.some(
                  ({ status }) => status === 'error',
                ) && ' Some document categories could not be migrated.'}
              </p>
            )}
          </div>
        </details>
      )}

      {docsError && (
        <ErrorState
          variant="compact"
          title="Couldn't load project knowledge"
          description={describeReadFailure(docsFailure)}
          action={
            onRetryDocs ? (
              <button type="button" onClick={onRetryDocs}>
                Retry
              </button>
            ) : undefined
          }
        />
      )}

      {namespaces.length > 0 && (
        <div className="project-page__ns-tabs">
          <button
            type="button"
            className={`project-page__ns-tab${selectedNs === null ? ' project-page__ns-tab--active' : ''}`}
            aria-pressed={selectedNs === null}
            disabled={savingRules || storage.isPending || uploading}
            onClick={() => selectNamespace(null)}
          >
            All
          </button>
          {namespaces.map((namespace) => (
            <button
              type="button"
              key={namespace.id}
              className={`project-page__ns-tab${selectedNs === namespace.id ? ' project-page__ns-tab--active' : ''}`}
              aria-pressed={selectedNs === namespace.id}
              disabled={savingRules || storage.isPending || uploading}
              onClick={() => selectNamespace(namespace.id)}
            >
              {namespace.label}
            </button>
          ))}
        </div>
      )}

      <DiscardModal />
      {selectedNs === 'rules' && !docsError && (
        <ProjectKnowledgeRulesEditor
          rulesLoaded={
            (!rulesId || rules.isFetchedAfterMount) &&
            original !== undefined &&
            !rules.isError
          }
          rulesLoading={rules.isLoading}
          rulesError={rules.isError}
          rulesFailure={rules.error}
          onRetryRules={() => void rules.refetch()}
          rulesContent={draft?.content ?? original ?? ''}
          savingRules={savingRules}
          dirty={draft !== null}
          changed={rulesChanged}
          onDiscard={() =>
            guard(() => {
              createRules.reset();
              updateRules.reset();
            })
          }
          rulesSaveFailure={createRules.error ?? updateRules.error}
          onRulesChange={(content) => {
            const base = draft ?? { id: rulesId, original: original ?? '' };
            setDraft(content === base.original ? null : { ...base, content });
          }}
          onSaveRules={handleSaveRules}
        />
      )}

      {selectedNamespace && !selectedNamespace.builtIn && (
        <ProjectKnowledgeNamespaceConfig
          key={selectedNamespace.id}
          settings={storageDraft ?? stored}
          dirty={storageDraft !== null}
          pending={storage.isPending}
          error={storage.error}
          onChange={(next) =>
            setStorageDraft(
              next.storageDir === stored.storageDir &&
                next.writeFiles === stored.writeFiles
                ? null
                : next,
            )
          }
          onSave={() => {
            if (storageDraft)
              storage.mutate({
                id: selectedNamespace.id,
                settings: storageDraft,
              });
          }}
        />
      )}

      {scanResult && (
        <div className="project-page__scan-result">
          <CheckGlyph /> {knowledgeScanResultText(scanResult)}
        </div>
      )}

      {dirDocs.length > 0 && (
        <ProjectKnowledgeDocGroup
          title="Directory Index"
          icon={<FolderGlyph />}
          docs={dirDocs}
          open={dirOpen}
          allSelected={dirDocs.every((doc) => selectedDocs.has(doc.id))}
          onToggleOpen={() => setDirOpen((open) => !open)}
          onToggleAll={() => toggleAllInGroup(dirDocs)}
          headerMeta={
            <div className="project-page__doc-group-meta">
              From: {projectWorkingDirectory}
            </div>
          }
          onToggleDoc={toggleDoc}
          onDeleteDoc={(doc) => setPendingRemoval([doc])}
          onViewDoc={setViewingDoc}
          selectedDocs={selectedDocs}
        />
      )}

      <ProjectKnowledgeDocGroup
        title="Documents"
        icon={<AttachmentGlyph />}
        docs={uploadDocs}
        open={uploadOpen}
        allSelected={
          uploadDocs.length > 0 &&
          uploadDocs.every((doc) => selectedDocs.has(doc.id))
        }
        onToggleOpen={() => setUploadOpen((open) => !open)}
        onToggleAll={() => toggleAllInGroup(uploadDocs)}
        onToggleDoc={toggleDoc}
        onDeleteDoc={(doc) => setPendingRemoval([doc])}
        onViewDoc={setViewingDoc}
        selectedDocs={selectedDocs}
      >
        <div>
          <input
            ref={fileInputRef}
            type="file"
            multiple
            accept=".txt,.md,.json,.csv,.html,.ts,.tsx,.js,.py,.yaml,.yml,.toml,.xml,.sql,.sh,.css"
            style={{ display: 'none' }}
            onChange={(event) => {
              if (event.target.files) uploadFiles(event.target.files);
              event.target.value = '';
            }}
          />
          <button
            type="button"
            className={`project-page__dropzone${dragOver ? ' project-page__dropzone--active' : ''}`}
            onDragOver={(event) => {
              event.preventDefault();
              setDragOver(true);
            }}
            onDragLeave={() => setDragOver(false)}
            onDrop={handleDrop}
            disabled={uploading || storage.isPending}
            onClick={() => fileInputRef.current?.click()}
          >
            <span className="project-page__dropzone-icon">
              {uploading ? <TimeGlyph /> : <AttachmentGlyph />}
            </span>
            <span className="project-page__dropzone-text">
              {uploading
                ? 'Uploading…'
                : dragOver
                  ? 'Drop files here'
                  : selectedNamespace
                    ? `Add documents to ${selectedNamespace.label}`
                    : 'Add documents'}
            </span>
            <span className="project-page__dropzone-hint">
              {' · .md .txt .json .ts .py .yaml and more'}
            </span>
          </button>
          {uploadFailures.length > 0 && (
            <ErrorState
              variant="compact"
              title={`Couldn't upload ${uploadFailures.length === 1 ? uploadFailures[0].filename : `${uploadFailures.length} files`}`}
              description={uploadFailures
                .map(
                  ({ filename, error }) =>
                    `${filename}: ${describeWriteFailure(error, 'upload this file')}`,
                )
                .join(' ')}
            />
          )}
        </div>
      </ProjectKnowledgeDocGroup>

      {viewingDoc && (
        <ProjectKnowledgeViewerModal
          doc={viewingDoc}
          content={viewing.data}
          loading={!viewing.isFetchedAfterMount || viewing.isFetching}
          failure={viewing.error}
          onRetry={() => void viewing.refetch()}
          onClose={() => setViewingDoc(null)}
        />
      )}

      <ConfirmModal
        isOpen={pendingRemoval.length > 0}
        variant="danger"
        title={
          pendingRemoval.length > 1 ? 'Remove documents' : 'Remove document'
        }
        message={`Remove ${removalSubject} from this project's knowledge? Indexed chunks are deleted too.`}
        confirmLabel="Remove"
        pending={removing}
        confirmDisabled={removalChanged || savingRules || storage.isPending}
        error={
          removalChanged
            ? 'The document list changed. Cancel and review your selection.'
            : removalError
              ? describeWriteFailure(removalError, 'remove these documents')
              : null
        }
        onConfirm={confirmRemoval}
        onCancel={closeRemoval}
      />

      {showScanDialog && (
        <ProjectKnowledgeScanModal
          projectWorkingDirectory={projectWorkingDirectory}
          searchOn={Boolean(searchStatus.data?.embedding?.enabled)}
          scanInclude={scanInclude}
          scanExclude={scanExclude}
          scanning={scanMutation.isPending}
          scanFailure={scanMutation.error}
          onClose={() => setShowScanDialog(false)}
          onScan={handleScan}
          onScanIncludeChange={setScanInclude}
          onScanExcludeChange={setScanExclude}
        />
      )}
    </div>
  );
}
