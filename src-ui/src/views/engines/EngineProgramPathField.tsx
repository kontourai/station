import { sanitizeConnectionBinaryPath } from '@kontourai/station-contracts/connection';
import type { Prerequisite } from '@kontourai/station-contracts/tool';
import { useId, useState } from 'react';
import { Button } from '../../components/Button';
import { ConfirmModal } from '../../components/modals/ConfirmModal';
import { PathAutocomplete } from '../../components/PathAutocomplete';
import { StatusChip } from '../../components/StatusChip';

/** A drive-letter or UNC path, the way Windows writes one. */
const WINDOWS_PATH = /^(?:[A-Za-z]:[\\/]|\\\\)/;

export function EngineProgramPathField({
  binaryPath,
  program,
  hasSavedEnvironment,
  managed,
  disabled,
  onSave,
}: {
  binaryPath?: string;
  program?: Prerequisite;
  hasSavedEnvironment: boolean;
  managed: boolean;
  disabled: boolean;
  onSave: (config: { binaryPath?: string; envConfigured?: string[] }) => void;
}) {
  const id = useId();
  const [draft, setDraft] = useState(binaryPath ?? '');
  const [confirm, setConfirm] = useState<{ path?: string } | null>(null);
  const [invalid, setInvalid] = useState(false);
  const broken =
    program?.source === 'connection-override' && program.status !== 'installed';
  // The page does not know the host's system, so the example follows the paths
  // the host has shown it: the program it found, the one saved, or the draft.
  const windowsHost = [program?.programPath, binaryPath, draft].some(
    (path) => path !== undefined && WINDOWS_PATH.test(path),
  );

  function requestSave(value: string) {
    if (confirm || managed || disabled) return;
    const path = sanitizeConnectionBinaryPath(value);
    if (value.trim() && !path) {
      setInvalid(true);
      return;
    }
    setInvalid(false);
    if (path === binaryPath && (!broken || path !== undefined)) return;
    if (hasSavedEnvironment) setConfirm({ path });
    else onSave({ binaryPath: path });
  }

  return (
    <div className="editor-field">
      <div className="engine-setting-label">
        <label className="editor-label" htmlFor={id}>
          Program
        </label>
        {managed ? (
          <StatusChip>Set by your organization</StatusChip>
        ) : broken ? (
          <StatusChip tone="caution">Not found</StatusChip>
        ) : binaryPath && program?.status === 'installed' ? (
          <StatusChip tone="positive">Found</StatusChip>
        ) : binaryPath ? (
          <StatusChip>Checking</StatusChip>
        ) : (
          <StatusChip>Automatic</StatusChip>
        )}
      </div>
      <div className="engine-setting-input">
        <PathAutocomplete
          id={id}
          value={managed ? '' : draft}
          placeholder={
            managed ? 'Set by your organization' : program?.programPath
          }
          includeFiles
          autoFocus={false}
          suggestionsInitiallyOpen={false}
          disabled={managed || disabled}
          aria-invalid={invalid}
          aria-describedby={`${id}-help`}
          onChange={(value) => {
            setDraft(value);
            setInvalid(false);
          }}
          onSubmit={() => {
            if (draft !== (binaryPath ?? '')) requestSave(draft);
          }}
          onBlur={() => {
            if (draft !== (binaryPath ?? '')) requestSave(draft);
          }}
          onFileSelect={requestSave}
        />
        {(binaryPath || broken) && !managed && (
          <Button
            size="sm"
            variant="secondary"
            disabled={disabled}
            onPointerDown={(event) => event.preventDefault()}
            onClick={() => requestSave('')}
          >
            Clear
          </Button>
        )}
      </div>
      {!managed && (
        <p
          id={`${id}-help`}
          className={invalid ? 'editor-error' : 'editor-help'}
        >
          {invalid
            ? `Enter the full path to the program, like ${
                windowsHost
                  ? 'C:\\Users\\you\\AppData\\Roaming\\npm\\claude.exe'
                  : '/usr/local/bin/claude'
              }.`
            : 'Leave empty to let Station find it.'}
        </p>
      )}
      <ConfirmModal
        isOpen={confirm !== null}
        title="Change program path"
        message="Changing the program removes this engine’s saved environment variables. You can add them again after."
        confirmLabel="Change program"
        cancelLabel="Cancel"
        variant="warning"
        onCancel={() => {
          setConfirm(null);
          setDraft(binaryPath ?? '');
        }}
        onConfirm={() => {
          if (!confirm) return;
          setConfirm(null);
          onSave({ binaryPath: confirm.path, envConfigured: [] });
        }}
      />
    </div>
  );
}
