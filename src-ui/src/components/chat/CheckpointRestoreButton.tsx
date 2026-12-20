import {
  type CheckpointRestorePreview,
  confirmCheckpointRestore,
  previewCheckpointRestore,
} from '@kontourai/station-sdk/client/checkpoint-restore';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import {
  useApiBase,
  useHostRequestAuthorityScope,
} from '../../contexts/ApiBaseContext';
import { useToast } from '../../contexts/ToastContext';
import { userFacingErrorMessage } from '../../utils/errorText';
import { useOptionalConversationConnection } from '../conversation/ConversationConnectionContext';
import { Dialog } from '../Dialog';

function restoreFailureMessage(cause: unknown): string {
  const refusal =
    cause && typeof cause === 'object'
      ? (cause as { reason?: unknown })
      : undefined;
  // #2410: refused before any file was touched, because the repository's
  // own git config defines a program restoring would run.
  if (refusal?.reason === 'repository_config_refused')
    return "This repository's git config defines a filter or diff program Station won't run. Restore from a terminal. No files were changed.";
  if (refusal?.reason === 'repository_config_unreadable')
    return "git could not read this repository's configuration, so Station did not restore it. No files were changed.";
  if (
    typeof refusal?.reason === 'string' &&
    /^(?:workspace_(?:changed|has_active_turn)|preview_invalid|checkpoint_(?:missing|pruned|identity_mismatch)|authorization_changed)$/u.test(
      refusal.reason,
    )
  ) {
    const action =
      refusal.reason === 'workspace_changed'
        ? 'The workspace changed after the preview. Review a new preview.'
        : refusal.reason === 'workspace_has_active_turn'
          ? 'Wait for work in this folder to finish, then review a new preview.'
          : refusal.reason === 'checkpoint_missing' ||
              refusal.reason === 'checkpoint_pruned'
            ? 'That checkpoint is no longer available. Choose another checkpoint.'
            : refusal.reason === 'authorization_changed' ||
                refusal.reason === 'preview_invalid'
              ? 'The preview expired or its authority changed. Review a new preview.'
              : 'The checkpoint identity changed. Review a new preview.';
    return `${action} No files were changed.`;
  }
  const detail = userFacingErrorMessage(cause).replace(/\.$/u, '');
  return `Restore outcome not confirmed: ${detail}. Inspect the workspace before trying again.`;
}

export function CheckpointRestoreButton({
  sessionId,
  turnId,
  undoTurn = false,
}: {
  sessionId: string;
  turnId: string;
  undoTurn?: boolean;
}) {
  const host = useApiBase();
  const hostAuthority = useHostRequestAuthorityScope();
  const target = useOptionalConversationConnection();
  const apiBase = target?.apiBase ?? host.apiBase;
  const authority = target?.requestScope ?? hostAuthority;
  const allowed =
    !target?.station ||
    (target.station.isCurrent() &&
      target.station.capabilities.checkpointRestore.state === 'allowed');
  const { showToast } = useToast();
  const queryClient = useQueryClient();
  const [preview, setPreview] = useState<CheckpointRestorePreview>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const generation = useRef(0);
  const trigger = useRef<HTMLButtonElement>(null);
  const owner = `${sessionId}\0${turnId}\0${authority?.authorityKey ?? ''}`;
  const ownerRef = useRef(owner);
  if (ownerRef.current !== owner) {
    ownerRef.current = owner;
    generation.current += 1;
  }
  useEffect(() => {
    if (ownerRef.current !== owner) return;
    setPreview(undefined);
    setError(undefined);
    setBusy(false);
  }, [owner]);
  useEffect(
    () => () => {
      generation.current += 1;
    },
    [],
  );
  const load = async () => {
    if (!allowed || !authority?.isCurrent()) return;
    setBusy(true);
    setError(undefined);
    const operation = ++generation.current;
    try {
      const result = await previewCheckpointRestore(
        apiBase,
        sessionId,
        turnId,
        authority,
        ...(undoTurn ? (['undo'] as const) : []),
      );
      if (undoTurn && result.undoTurn !== true)
        throw new Error('Undo is unavailable on this Station.');
      if (operation === generation.current && authority.isCurrent())
        setPreview(result);
    } catch (cause) {
      if (operation === generation.current && authority.isCurrent())
        setError(restoreFailureMessage(cause));
    } finally {
      if (operation === generation.current && authority.isCurrent())
        setBusy(false);
    }
  };
  const closePreview = () => {
    if (busy) return;
    setPreview(undefined);
    setError(undefined);
  };
  return (
    <>
      <button
        ref={trigger}
        type="button"
        className="button button--secondary"
        disabled={busy || !authority || !allowed}
        onClick={() => void load()}
      >
        {busy
          ? 'Checking workspace…'
          : undoTurn
            ? 'Undo turn changes…'
            : 'Restore workspace to here…'}
      </button>
      {error && !preview && <span role="alert">{error}</span>}
      {preview && (
        <Dialog
          title={undoTurn ? 'Undo turn changes?' : 'Restore workspace?'}
          closeLabel="Cancel workspace restore"
          onClose={closePreview}
          dismissible={!busy}
          role="alertdialog"
          returnFocusTarget={trigger.current}
          footer={
            <>
              <button
                type="button"
                className="button button--secondary"
                disabled={busy}
                onClick={closePreview}
              >
                Cancel
              </button>
              <button
                type="button"
                className="button button--danger"
                disabled={busy || Boolean(error)}
                onClick={() => {
                  const operation = ++generation.current;
                  const capturedPreview = preview;
                  const capturedAuthority = authority!;
                  setBusy(true);
                  void confirmCheckpointRestore(
                    apiBase,
                    sessionId,
                    turnId,
                    capturedPreview,
                    capturedAuthority,
                  )
                    .then(() => {
                      if (
                        operation !== generation.current ||
                        !capturedAuthority.isCurrent()
                      )
                        return;
                      for (const queryKey of [
                        ['coding-files', capturedPreview.repoRoot],
                        ['coding-diff', capturedPreview.repoRoot],
                        ['git-status', capturedPreview.repoRoot],
                        ['git-log', capturedPreview.repoRoot],
                      ])
                        void queryClient.invalidateQueries({ queryKey });
                      setPreview(undefined);
                      showToast(
                        undoTurn
                          ? 'Turn changes undone.'
                          : 'Workspace restored.',
                      );
                    })
                    .catch((cause: unknown) => {
                      if (
                        operation === generation.current &&
                        capturedAuthority.isCurrent()
                      )
                        setError(restoreFailureMessage(cause));
                    })
                    .finally(() => {
                      if (
                        operation === generation.current &&
                        capturedAuthority.isCurrent()
                      )
                        setBusy(false);
                    });
                }}
              >
                {undoTurn ? 'Undo turn changes' : 'Restore workspace'}
              </button>
            </>
          }
        >
          <div className="content-stack">
            <p>
              This changes files only. Conversation history and external tool
              effects are not undone.
            </p>
            {busy && <p role="status">Restoring workspace…</p>}
            {error && (
              <p className="form-error" role="alert">
                {error}
              </p>
            )}
            <ul>
              {preview.paths.map((path) => (
                <li key={`${path.status}:${path.path}`}>
                  {path.status} {path.path}
                </li>
              ))}
            </ul>
            {preview.pathsTruncated && <p>Additional paths are not shown.</p>}
          </div>
        </Dialog>
      )}
    </>
  );
}
