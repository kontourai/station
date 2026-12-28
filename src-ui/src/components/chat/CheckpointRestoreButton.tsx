import {
  type CheckpointRestorePreview,
  confirmCheckpointRestore,
  previewCheckpointRestore,
} from '@kontourai/station-sdk/client/checkpoint-restore';
import { refreshFolderReads } from '@kontourai/station-sdk/folder-reads';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import {
  useApiBase,
  useHostRequestAuthorityScope,
} from '../../contexts/ApiBaseContext';
import { useToast } from '../../contexts/ToastContext';
import { userFacingErrorMessage } from '../../utils/errorText';
import { plural } from '../../utils/plural';
import { formatDateTime } from '../../utils/relativeTime';
import { somebodyElsesPart } from '../../utils/stationFailure';
import { Button } from '../Button';
import { useOptionalConversationConnection } from '../conversation/ConversationConnectionContext';
import { Dialog } from '../Dialog';
import { Tag } from '../Tag';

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
    /^(?:workspace_(?:changed|has_active_turn|of_active_turn_unknown)|preview_invalid|checkpoint_(?:missing|pruned|identity_mismatch)|authorization_changed)$/u.test(
      refusal.reason,
    )
  ) {
    const action =
      refusal.reason === 'workspace_changed'
        ? 'The workspace changed after the preview. Review a new preview.'
        : refusal.reason === 'workspace_has_active_turn'
          ? 'Wait for work in this folder to finish, then review a new preview.'
          : refusal.reason === 'workspace_of_active_turn_unknown'
            ? 'Another chat is working, and Station can’t tell in which folder. Wait until it has finished, then review a new preview.'
            : refusal.reason === 'checkpoint_missing' ||
                refusal.reason === 'checkpoint_pruned'
              ? 'That checkpoint is no longer available. Choose another checkpoint.'
              : refusal.reason === 'authorization_changed' ||
                  refusal.reason === 'preview_invalid'
                ? 'The preview expired or its authority changed. Review a new preview.'
                : 'The checkpoint identity changed. Review a new preview.';
    return `${action} No files were changed.`;
  }
  if (somebodyElsesPart(cause))
    return 'Somebody else started all or part of this chat, so you can’t restore files from it. No files were changed.';
  const detail = userFacingErrorMessage(cause).replace(/\.$/u, '');
  return `Restore outcome not confirmed: ${detail}. Inspect the workspace before trying again.`;
}

export function CheckpointRestoreButton({
  sessionId,
  turnId,
  undoTurn = false,
  phase = 'settle',
  time,
  canMutate = true,
  redesigned = false,
  menuItem,
  onStart,
  onFinish,
  onRewind,
}: {
  sessionId: string;
  turnId: string;
  undoTurn?: boolean;
  phase?: CheckpointRestorePreview['phase'];
  time?: number;
  canMutate?: boolean;
  redesigned?: boolean;
  menuItem?: boolean;
  onStart?: () => void;
  onFinish?: () => void;
  onRewind?: () => void;
}) {
  const host = useApiBase();
  const hostAuthority = useHostRequestAuthorityScope();
  const target = useOptionalConversationConnection();
  const apiBase = target?.apiBase ?? host.apiBase;
  const authority = target?.requestScope ?? hostAuthority;
  const allowed =
    canMutate &&
    target?.record?.readOnly !== true &&
    (!target?.station ||
      (target.station.isCurrent() &&
        target.station.capabilities.checkpointRestore.state === 'allowed'));
  const { showToast } = useToast();
  const queryClient = useQueryClient();
  const [captured, setCaptured] = useState<{
    apiBase: string;
    authority: NonNullable<typeof authority>;
    preview: CheckpointRestorePreview;
  }>();
  const preview = captured?.preview;
  const allowedRef = useRef(allowed);
  allowedRef.current = allowed;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const generation = useRef(0);
  const trigger = useRef<HTMLButtonElement>(null);
  const owner = `${apiBase}\0${phase}\0${sessionId}\0${turnId}\0${authority?.authorityKey ?? ''}`;
  const ownerRef = useRef(owner);
  if (ownerRef.current !== owner) {
    ownerRef.current = owner;
    generation.current += 1;
  }
  useEffect(() => {
    if (ownerRef.current !== owner) return;
    setCaptured(undefined);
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
    onStart?.();
    setBusy(true);
    setError(undefined);
    const operation = ++generation.current;
    try {
      const result = await previewCheckpointRestore(
        apiBase,
        sessionId,
        turnId,
        authority,
        undoTurn ? 'undo' : phase,
      );
      if (undoTurn && result.undoTurn !== true)
        throw new Error('Undo is unavailable on this Station.');
      if (operation !== generation.current) return;
      if (authority.isCurrent() && allowedRef.current)
        setCaptured({ apiBase, authority, preview: result });
      else {
        showToast(restoreFailureMessage({ reason: 'authorization_changed' }), {
          tone: 'error',
        });
        onFinish?.();
      }
    } catch (cause) {
      if (operation === generation.current) {
        if (redesigned)
          showToast(restoreFailureMessage(cause), { tone: 'error' });
        else setError(restoreFailureMessage(cause));
        onFinish?.();
      }
    } finally {
      if (operation === generation.current) setBusy(false);
    }
  };
  // #6794: closing forgets a refused confirm, so a fresh preview starts clean.
  const close = () => {
    setCaptured(undefined);
    setError(undefined);
    onFinish?.();
  };
  const targetTime = time === undefined ? undefined : formatDateTime(time);
  const files = plural(preview?.paths.length ?? 0, 'file');
  const countText = preview?.pathsTruncated ? `at least ${files}` : files;
  const title = redesigned
    ? undoTurn
      ? 'Undo this answer’s file changes?'
      : targetTime
        ? `Restore files to ${targetTime}?`
        : 'Restore files to here?'
    : undoTurn
      ? 'Undo turn changes?'
      : 'Restore workspace?';
  const labels: Readonly<Record<string, string>> = {
    A: 'added',
    M: 'modified',
    D: 'deleted',
    R: 'renamed',
  };
  // A chat on another Station: only that Station may restore its folder.
  const permission = target?.station?.capabilities.checkpointRestore;
  if (
    permission?.state === 'denied' &&
    permission.reason === 'direct-connection-required'
  )
    return null;
  return (
    <>
      <Button
        ref={trigger}
        type="button"
        role={menuItem ? 'menuitem' : undefined}
        variant={menuItem ? 'ghost' : 'secondary'}
        disabled={busy || !authority || !allowed}
        onClick={() => void load()}
      >
        {busy
          ? 'Checking workspace…'
          : undoTurn
            ? redesigned
              ? 'Undo this answer’s file changes…'
              : 'Undo turn changes…'
            : redesigned
              ? 'Restore files to here…'
              : 'Restore workspace to here…'}
      </Button>
      {error && !preview && <span role="alert">{error}</span>}
      {captured && preview && (
        <Dialog
          title={title}
          closeLabel="Cancel workspace restore"
          onClose={() => {
            if (!busy) close();
          }}
          dismissible={!busy}
          role="alertdialog"
          returnFocusTarget={trigger.current}
          footer={
            <>
              <button
                type="button"
                className="button button--secondary"
                disabled={busy}
                onClick={close}
              >
                Cancel
              </button>
              <button
                type="button"
                className="button button--danger"
                // #6794: a refused confirm is not retried with the same preview.
                disabled={busy || Boolean(error)}
                onClick={() => {
                  const {
                    preview: capturedPreview,
                    authority: capturedAuthority,
                    apiBase: capturedApiBase,
                  } = captured;
                  if (
                    !capturedAuthority.isCurrent() ||
                    capturedAuthority.authorityKey !==
                      authority?.authorityKey ||
                    apiBase !== capturedApiBase ||
                    !allowedRef.current
                  ) {
                    close();
                    showToast(
                      restoreFailureMessage({
                        reason: 'authorization_changed',
                      }),
                      { tone: 'error' },
                    );
                    return;
                  }
                  const operation = ++generation.current;
                  setBusy(true);
                  void confirmCheckpointRestore(
                    capturedApiBase,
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
                      // Re-enable the launcher before closing the dialog so
                      // it can take focus back (#6794).
                      setBusy(false);
                      void refreshFolderReads(
                        queryClient,
                        capturedPreview.repoRoot,
                      );
                      close();
                      showToast(
                        undoTurn
                          ? 'Turn changes undone.'
                          : redesigned
                            ? 'Files restored.'
                            : 'Workspace restored.',
                        { tone: 'success' },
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
                {redesigned
                  ? `${undoTurn ? 'Undo' : 'Restore'} ${countText}`
                  : undoTurn
                    ? 'Undo turn changes'
                    : 'Restore workspace'}
              </button>
            </>
          }
        >
          {redesigned ? (
            <>
              <div className="page-columns">
                <section>
                  <h3>Changes</h3>
                  <p>
                    {countText} {preview.paths.length === 1 ? 'goes' : 'go'}{' '}
                    back
                  </p>
                </section>
                <section>
                  <h3>Stays</h3>
                  <ul>
                    <li>Messages</li>
                    <li>Agent memory</li>
                  </ul>
                </section>
              </div>
              <p>
                Only files change. Things done outside this folder are not
                undone.
              </p>
            </>
          ) : (
            <p>
              This changes files only. Conversation history and external tool
              effects are not undone.
            </p>
          )}
          {busy && (
            <p role="status">
              {redesigned ? 'Restoring files…' : 'Restoring workspace…'}
            </p>
          )}
          {error && (
            <p className="form-error" role="alert">
              {error}
            </p>
          )}
          <ul>
            {preview.paths.map((path) => (
              <li key={`${path.status}:${path.path}`}>
                {redesigned ? (
                  <Tag>
                    <span aria-hidden="true">{path.status}</span>
                    <span className="sr-only">
                      {labels[path.status] ?? 'changed'}
                    </span>
                  </Tag>
                ) : (
                  path.status
                )}{' '}
                <bdi>{path.path}</bdi>
              </li>
            ))}
          </ul>
          {preview.pathsTruncated && (
            <p>
              {redesigned
                ? 'and more not shown'
                : 'Additional paths are not shown.'}
            </p>
          )}
          {redesigned && onRewind && (
            <p>
              Want the conversation to go back instead?{' '}
              <Button
                variant="ghost"
                tone="link"
                onClick={() => {
                  close();
                  onRewind();
                }}
              >
                Rewind chat to here
              </Button>
            </p>
          )}
        </Dialog>
      )}
    </>
  );
}
