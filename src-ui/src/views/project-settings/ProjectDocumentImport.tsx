import { currentDeviceNoun } from '@kontourai/station-connect/current-device';
import {
  KNOWLEDGE_DOCUMENT_BATCH_MAX_BYTES,
  KNOWLEDGE_DOCUMENT_BATCH_MAX_FILES,
  KNOWLEDGE_DOCUMENT_MAX_BYTES,
  type KnowledgeDocumentImportReceipt,
  type KnowledgeStoreRoot,
} from '@kontourai/station-contracts/knowledge-store';
import {
  useImportKnowledgeDocumentsMutation,
  useKnowledgeDocumentImportQuery,
  useResumeKnowledgeDocumentImportMutation,
} from '@kontourai/station-sdk';
import type { ApiRequestScope } from '@kontourai/station-sdk/client';
import { knowledgeRootIncarnationKey } from '@kontourai/station-shared/knowledge-root-identity';
import { randomCorrelationId } from '@kontourai/station-shared/random-id';
import { Field } from '@kontourai/ui/react';
import { useEffect, useId, useState } from 'react';
import { z } from 'zod/v3';
import { ActionRow } from '../../components/ActionRow';
import { Button } from '../../components/Button';
import { ChoiceMenu } from '../../components/ChoiceMenu';
import { ConfirmModal } from '../../components/modals/ConfirmModal';
import { SkeletonBlock } from '../../components/state';
import { OutcomeChip } from '../../components/WriteOutcome';
import { useUnsavedGuard } from '../../hooks/useUnsavedGuard';
import {
  readDocumentImportRecovery,
  readLegacyDocumentImportRecovery,
  removeDocumentImportRecovery,
  removeLegacyDocumentImportRecovery,
  writeDocumentImportRecovery,
} from '../../lib/project-onboarding-recovery';
import { userFacingErrorMessage } from '../../utils/errorText';
import { sha256Hex } from '../../utils/sha256';

const pointerSchema = z.object({
  requestId: z.string().uuid(),
  rootId: z.string(),
  registrationId: z.string().uuid(),
  files: z
    .array(
      z.object({
        filename: z.string(),
        sha256: z.string().regex(/^[a-f0-9]{64}$/),
      }),
    )
    .max(8),
});
type Pointer = z.infer<typeof pointerSchema>;
function retainedPointers(
  authority: ApiRequestScope & { draftRecoveryKey?: string },
  projectId: string,
): Pointer[] {
  const pointers: Pointer[] = [];
  for (const value of readDocumentImportRecovery(authority, projectId)) {
    try {
      pointers.push(pointerSchema.parse(JSON.parse(value)));
    } catch {
      // Preserve unreadable entries for manual recovery.
    }
  }
  return pointers;
}
/**
 * The state of a saved import as one chip, in Station's words, never the raw
 * phase: Not finished and Partly imported offer Continue, Couldn't confirm and
 * Can't reach store offer Check.
 */
function ImportChip({
  phase,
  onCheck,
  onContinue,
}: {
  phase: KnowledgeDocumentImportReceipt['phase'] | 'unknown';
  onCheck?: () => void;
  onContinue?: () => void;
}) {
  switch (phase) {
    case 'imported':
      return <OutcomeChip tone="positive" chip="Imported" />;
    case 'pending':
      return (
        <OutcomeChip
          tone="caution"
          chip="Not finished"
          action={onContinue && { label: 'Continue', onClick: onContinue }}
        />
      );
    case 'partial':
      return (
        <OutcomeChip
          tone="caution"
          chip="Partly imported"
          action={onContinue && { label: 'Continue', onClick: onContinue }}
        />
      );
    case 'unavailable':
      return (
        <OutcomeChip
          tone="negative"
          chip="Can't reach store"
          action={onCheck && { label: 'Check', onClick: onCheck }}
        />
      );
    default:
      // Uncertain, or a receipt that could not be read: Station does not know.
      return (
        <OutcomeChip
          tone="caution"
          chip="Couldn't confirm"
          hover="Station couldn't confirm whether it was imported."
          action={onCheck && { label: 'Check', onClick: onCheck }}
        />
      );
  }
}

interface Preview {
  filename: string;
  sha256: string;
  bytes: number;
  text: string;
  contentBase64: string;
}

export function ProjectDocumentImport({
  projectId,
  roots,
  authority,
  canManage,
  permissionPending = false,
  sourcesAvailable = true,
}: {
  projectId: string;
  roots: KnowledgeStoreRoot[];
  authority: ApiRequestScope & { draftRecoveryKey?: string };
  canManage: boolean;
  /**
   * The permission has not been read yet (or is being read again). That is a
   * wait, not a refusal: the refusal is said only once it is confirmed.
   */
  permissionPending?: boolean;
  sourcesAvailable?: boolean;
}) {
  const choiceId = useId();
  const [pointers, setPointers] = useState(() =>
    retainedPointers(authority, projectId),
  );
  const [selectedImport, setSelectedImport] = useState<Pointer | undefined>(
    pointers[0],
  );
  useEffect(() => {
    const refresh = () => {
      const retained = retainedPointers(authority, projectId);
      setPointers(retained);
      setSelectedImport(
        (current) =>
          retained.find((item) => item.requestId === current?.requestId) ??
          retained[0],
      );
    };
    window.addEventListener('storage', refresh);
    return () => window.removeEventListener('storage', refresh);
  }, [authority, projectId]);
  const [destination, setDestination] = useState<KnowledgeStoreRoot>();
  const [preview, setPreview] = useState<Preview[]>([]);
  const [preparing, setPreparing] = useState(false);
  // Keep other tabs' receipts current without replacing a local file selection.
  const hasLocalFiles = preparing || preview.length > 0;
  const saved = hasLocalFiles ? undefined : selectedImport;
  const [error, setError] = useState<string>();
  const [retryRequestId, setRetryRequestId] = useState<string>();
  const upload = useImportKnowledgeDocumentsMutation(authority);
  const resume = useResumeKnowledgeDocumentImportMutation(authority);
  const eligible = roots.filter(
    (root) =>
      root.projectId === projectId &&
      root.registrationId &&
      root.adapterId === 'kit-default-store',
  );
  const target =
    sourcesAvailable && destination
      ? eligible.find(
          (root) =>
            knowledgeRootIncarnationKey(root) ===
            knowledgeRootIncarnationKey(destination),
        )
      : undefined;
  const savedRoot = eligible.find(
    (root) =>
      root.id === saved?.rootId && root.registrationId === saved.registrationId,
  );
  const writing = upload.isPending || resume.isPending;
  const canCheck =
    canManage &&
    sourcesAvailable &&
    !permissionPending &&
    !!savedRoot &&
    !writing;
  const receipt = useKnowledgeDocumentImportQuery(
    authority,
    canCheck ? savedRoot.id : undefined,
    canCheck ? saved?.requestId : undefined,
  );
  const currentReceipt =
    canCheck && !receipt.isPlaceholderData && !receipt.isError
      ? receipt.data
      : undefined;
  const uncertain = currentReceipt?.documents.some(
    (file) => file.phase === 'uncertain',
  );
  const busy = preparing || writing;
  const { DiscardModal } = useUnsavedGuard(hasLocalFiles);
  async function choose(files: FileList | null) {
    setError(undefined);
    setPreview([]);
    if (!files?.length) return;
    setPreparing(true);
    try {
      const selected = Array.from(files);
      if (
        selected.length > KNOWLEDGE_DOCUMENT_BATCH_MAX_FILES ||
        selected.reduce((sum, file) => sum + file.size, 0) >
          KNOWLEDGE_DOCUMENT_BATCH_MAX_BYTES
      )
        return setError('Choose up to 8 files, at most 1 MiB in total.');
      const result: Preview[] = [];
      for (const file of selected) {
        if (
          !/\.(md|markdown|txt)$/i.test(file.name) ||
          file.name.length > 240 ||
          /[/\\\r\n\0]/.test(file.name) ||
          file.size === 0 ||
          file.size > KNOWLEDGE_DOCUMENT_MAX_BYTES
        )
          return setError(
            'Choose nonempty Markdown or plain-text files, at most 256 KiB each.',
          );
        const bytes = new Uint8Array(await file.arrayBuffer());
        let text: string;
        try {
          text = new TextDecoder('utf-8', {
            fatal: true,
            ignoreBOM: true,
          }).decode(bytes);
        } catch {
          return setError('Choose files saved as UTF-8 text.');
        }
        if (!text.trim() || text.includes('\0'))
          return setError('Choose nonempty UTF-8 text without binary content.');
        const sha256 = await sha256Hex(bytes);
        let binary = '';
        for (const byte of bytes) binary += String.fromCharCode(byte);
        result.push({
          filename: file.name,
          bytes: bytes.length,
          text,
          sha256,
          contentBase64: btoa(binary),
        });
      }
      if (
        new Set(result.map((file) => `${file.filename}\0${file.sha256}`))
          .size !== result.length
      )
        return setError('Select each identical document only once.');
      setPreview(result);
    } catch (cause) {
      setError(userFacingErrorMessage(cause));
    } finally {
      setPreparing(false);
    }
  }
  async function start() {
    if (
      !canManage ||
      !target?.registrationId ||
      !preview.length ||
      busy ||
      saved
    )
      return;
    setError(undefined);
    try {
      const pointer: Pointer = {
        requestId: randomCorrelationId(),
        rootId: target.id,
        registrationId: target.registrationId,
        files: preview.map(({ filename, sha256 }) => ({ filename, sha256 })),
      };
      // Persist identity before sending; a lost acknowledgement must not create a new request.
      writeDocumentImportRecovery(
        authority,
        projectId,
        pointer.requestId,
        JSON.stringify(pointer),
      );
      setPointers(retainedPointers(authority, projectId));
      setSelectedImport(pointer);
      const documents = preview.map(({ filename, contentBase64 }) => ({
        filename,
        contentBase64,
      }));
      setPreview([]);
      await upload.mutateAsync({
        requestId: pointer.requestId,
        expectedRoot: target,
        documents,
      });
    } catch (cause) {
      setError(userFacingErrorMessage(cause));
    }
  }
  async function continueImport(retryUncertain: boolean) {
    if (
      !saved ||
      !savedRoot ||
      busy ||
      receipt.isFetching ||
      !currentReceipt ||
      (retryUncertain && (!uncertain || retryRequestId !== saved.requestId))
    )
      return;
    setError(undefined);
    setRetryRequestId(undefined);
    try {
      await resume.mutateAsync({
        expectedRoot: savedRoot,
        requestId: saved.requestId,
        retryUncertain,
      });
    } catch (cause) {
      setError(userFacingErrorMessage(cause));
    }
  }
  function setAside() {
    try {
      if (!saved) return;
      removeDocumentImportRecovery(authority, projectId, saved.requestId);
      // Older versions used one shared slot; remove it only when it still names this import.
      const legacy = readLegacyDocumentImportRecovery(authority, projectId);
      if (
        legacy &&
        pointerSchema.parse(JSON.parse(legacy)).requestId === saved.requestId
      )
        removeLegacyDocumentImportRecovery(authority, projectId);
      const remaining = retainedPointers(authority, projectId);
      setPointers(remaining);
      setSelectedImport(remaining[0]);
      setError(undefined);
    } catch (cause) {
      setError(userFacingErrorMessage(cause));
    }
  }
  if (!saved && !hasLocalFiles && !error && (!eligible.length || !canManage)) {
    // With no library at all, the section above already offers to add one.
    if (!canManage || !sourcesAvailable || !roots.length) return null;
    return (
      <p>
        {roots.some((root) => root.adapterId === 'kit-default-store')
          ? 'Connect a new library to import files. Older libraries only support browsing.'
          : 'Connect a Station file library to import documents.'}
      </p>
    );
  }
  return (
    <section aria-label="Import documents" className="project-sources__form">
      <h3>Import documents</h3>
      {saved ? (
        <>
          <Field htmlFor={choiceId} label="Saved imports">
            <ChoiceMenu
              fieldId={choiceId}
              label="Saved imports"
              value={saved.requestId}
              disabled={busy}
              options={Array.from(
                new Map(
                  pointers.map((item) => [item.requestId, item]),
                ).values(),
              ).map(({ requestId, files }, _, saves) => {
                const name = files[0]?.filename ?? 'Documents';
                const shared = saves.some(
                  (other) =>
                    other.requestId !== requestId &&
                    (other.files[0]?.filename ?? 'Documents') === name,
                );
                return {
                  id: requestId,
                  label: shared ? `${name} · ${requestId.slice(0, 8)}` : name,
                };
              })}
              onChange={(requestId) => {
                const pointer = retainedPointers(authority, projectId).find(
                  (item) => item.requestId === requestId,
                );
                if (pointer) setSelectedImport(pointer);
              }}
            />
          </Field>
          {writing ? (
            <SkeletonBlock count={1} label="Importing documents" />
          ) : permissionPending ? (
            <SkeletonBlock count={1} label="Checking permission" />
          ) : !sourcesAvailable ? (
            <p>Reload sources to check this saved import.</p>
          ) : !canManage ? (
            <p>
              Current operator permission is required to check or continue this
              import.
            </p>
          ) : !savedRoot ? (
            <p>
              The original source registration is unavailable. Reconnecting a
              store does not transfer this import.
            </p>
          ) : receipt.isPending || receipt.isPlaceholderData ? (
            <SkeletonBlock count={1} label="Checking saved import" />
          ) : receipt.isError ? (
            <ImportChip
              phase="unknown"
              onCheck={() => void receipt.refetch()}
            />
          ) : (
            <>
              <ImportChip
                phase={currentReceipt?.phase ?? 'unknown'}
                onCheck={
                  busy || receipt.isFetching
                    ? undefined
                    : () => void receipt.refetch()
                }
                onContinue={
                  busy || receipt.isFetching
                    ? undefined
                    : () => void continueImport(false)
                }
              />
              <ul className="project-sources__import-files">
                {currentReceipt?.documents.map((file) => (
                  <li key={file.recordId}>
                    {file.filename}
                    {file.phase !== currentReceipt.phase && (
                      <>
                        {' '}
                        <ImportChip phase={file.phase} />
                      </>
                    )}
                  </li>
                ))}
              </ul>
            </>
          )}
          <p>
            Keep import ID <code>{saved.requestId}</code> for recovery. Set
            aside clears the reminder from {currentDeviceNoun().noun} and leaves
            originals and records on Station.
          </p>
          <ActionRow
            className="project-sources__import-actions"
            overflowLabel={
              canManage ? 'More saved import actions' : 'Saved import actions'
            }
            overflow={[
              ...(uncertain
                ? [
                    {
                      key: 'retry',
                      label: 'Review uncertain retry',
                      disabled: busy || receipt.isFetching,
                      onSelect: () => setRetryRequestId(saved.requestId),
                    },
                  ]
                : []),
              {
                key: 'aside',
                label: 'Set aside',
                disabled: busy,
                onSelect: setAside,
              },
            ]}
          />
        </>
      ) : (
        <>
          <p>
            Preview up to 8 Markdown or plain-text files. Station keeps the
            originals after import.
          </p>
          {!sourcesAvailable ? (
            <p>
              Your document selection is kept. Reload sources before importing.
            </p>
          ) : eligible.length ? (
            <Field htmlFor={choiceId} label="Destination store">
              <ChoiceMenu
                fieldId={choiceId}
                label="Destination store"
                placeholder="Choose a Project store"
                value={target?.id ?? ''}
                disabled={!canManage || busy}
                options={eligible.map((root) => ({
                  id: root.id,
                  label: root.displayName,
                }))}
                onChange={(rootId) =>
                  setDestination(eligible.find((root) => root.id === rootId))
                }
              />
            </Field>
          ) : null}
          {sourcesAvailable && destination && !target && (
            <p role="status">
              The destination changed. Choose a store again to keep your file
              selection.
            </p>
          )}
          <label>
            Documents
            <input
              type="file"
              multiple
              accept=".md,.markdown,.txt,text/plain,text/markdown"
              disabled={!canManage || busy}
              onChange={(event) => void choose(event.target.files)}
            />
          </label>
          {preview.map((file) => (
            <details
              className="project-sources__diagnostics"
              key={`${file.filename}:${file.sha256}`}
            >
              <summary>
                {file.filename} · {file.bytes} bytes
              </summary>
              <p>
                SHA-256: <code>{file.sha256}</code>
              </p>
              <pre>{file.text.slice(0, 4000)}</pre>
              {file.text.length > 4000 && (
                <p>
                  Preview shows the first 4,000 characters. The complete file
                  will be imported.
                </p>
              )}
            </details>
          ))}
          <ActionRow
            className="project-sources__import-actions"
            overflowLabel="More import actions"
            primary={
              <Button
                variant="primary"
                disabled={!canManage || !target || !preview.length || busy}
                onClick={() => void start()}
              >
                {preview.length === 1
                  ? 'Import 1 document'
                  : preview.length
                    ? `Import ${preview.length} documents`
                    : 'Import documents'}
              </Button>
            }
          />
        </>
      )}
      {error && <p role="alert">{error}</p>}
      <ConfirmModal
        isOpen={!!saved && retryRequestId === saved.requestId}
        title="Retry uncertain documents?"
        message="The previous attempt wasn't confirmed. Station will retry missing documents from the retained originals."
        confirmLabel="Retry missing documents"
        confirmDisabled={busy || !uncertain || receipt.isFetching}
        onConfirm={() => void continueImport(true)}
        onCancel={() => setRetryRequestId(undefined)}
      />
      <DiscardModal />
    </section>
  );
}
