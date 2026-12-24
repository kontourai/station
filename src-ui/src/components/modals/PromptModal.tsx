import { useEffect, useId, useRef, useState } from 'react';
import { isComposingKeyEvent } from '../../lib/isComposingKeyEvent';
import { Button } from '../Button';
import { Dialog } from '../Dialog';
import { AttachedNotice } from '../state/AttachedNotice';
import './PromptModal.css';

interface PromptModalProps {
  title: string;
  /** Label shown above the input. */
  label?: string;
  /** Pre-filled value (e.g. the current name when renaming). */
  initialValue?: string;
  placeholder?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  returnFocusTarget?: HTMLElement | null;
  /** The pane host provides attribution and opens its prompt as a sheet. */
  paneHost?: { requester?: string };
  /** Inline validation. Return an error string to block submit, or null. */
  validate?: (value: string) => string | null;
  /** The confirmed name is being tried; the dialog stays until it worked. */
  pending?: boolean;
  /** Why the last confirmed value was refused. Gone once it is changed. */
  refused?: string | null;
  onConfirm: (value: string) => void;
  onCancel: () => void;
}

/**
 * A single-text-input modal — the input counterpart to ConfirmModal. Used for
 * "name your new file/folder" and "rename" flows. Enter submits, Escape
 * cancels, the input is focused and (for rename) its basename is pre-selected.
 */
export default function PromptModal({
  title,
  label,
  initialValue = '',
  placeholder,
  confirmLabel = 'Save',
  cancelLabel = 'Cancel',
  returnFocusTarget,
  paneHost,
  validate,
  pending = false,
  refused = null,
  onConfirm,
  onCancel,
}: PromptModalProps) {
  const inputId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const [value, setValue] = useState(initialValue);
  const [tried, setTried] = useState<{ value: string; attempt: number }>();

  useEffect(() => {
    // ResponsiveDialogSurface owns focus. Preserve the rename-friendly range.
    const input = inputRef.current;
    if (input) {
      const dot = input.value.lastIndexOf('.');
      input.setSelectionRange(0, dot > 0 ? dot : input.value.length);
    }
  }, []);

  const error = validate ? validate(value) : null;
  const answer = !pending && tried?.value === value ? refused : null;
  const submit = () => {
    if (error || pending) return;
    const trimmed = value.trim();
    if (!trimmed) return;
    setTried((last) => ({
      value,
      attempt: last?.value === value ? last.attempt + 1 : 1,
    }));
    onConfirm(trimmed);
  };

  return (
    <Dialog
      title={title}
      subtitle={paneHost?.requester && `From ${paneHost.requester}`}
      closeLabel={paneHost ? `Close ${title}` : undefined}
      onClose={onCancel}
      size="sm"
      panelClassName={paneHost ? undefined : 'modal-dialog dialog-prompt'}
      overlayClassName={paneHost ? undefined : 'modal-overlay'}
      historyMode={paneHost ? 'none' : undefined}
      initialFocusRef={inputRef}
      initialFocusPolicy="always"
      returnFocusTarget={returnFocusTarget}
      footer={
        <>
          <Button variant="secondary" onClick={onCancel}>
            {cancelLabel}
          </Button>
          <Button
            variant="primary"
            onClick={submit}
            pending={pending}
            disabled={!value.trim() || !!error}
          >
            {confirmLabel}
          </Button>
        </>
      }
    >
      {label && (
        <label className="dialog-prompt__label" htmlFor={inputId}>
          {label}
        </label>
      )}
      <input
        id={inputId}
        aria-label={label ? undefined : title}
        ref={inputRef}
        className="dialog-prompt__input"
        type="text"
        value={value}
        placeholder={placeholder}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !isComposingKeyEvent(e)) {
            e.preventDefault();
            submit();
          }
        }}
      />
      {/* A line that is always there, so an answer moves nothing. */}
      <AttachedNotice
        className="dialog-prompt__answer"
        notice={
          (error ?? answer)
            ? {
                tone: 'warning',
                text: (error ?? answer)!,
                attempt: error ? undefined : tried?.attempt,
              }
            : null
        }
      />
    </Dialog>
  );
}
