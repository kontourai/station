import { useEffect, useId, useRef, useState } from 'react';
import { isComposingKeyEvent } from '../../lib/isComposingKeyEvent';
import { Button } from '../Button';
import { Dialog } from '../Dialog';
import './PromptModal.css';

interface PromptModalProps {
  isOpen: boolean;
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
  onConfirm: (value: string) => void;
  onCancel: () => void;
}

/**
 * A single-text-input modal — the input counterpart to ConfirmModal. Used for
 * "name your new file/folder" and "rename" flows. Enter submits, Escape
 * cancels, the input is focused and (for rename) its basename is pre-selected.
 */
export function PromptModal({
  isOpen,
  title,
  label,
  initialValue = '',
  placeholder,
  confirmLabel = 'Save',
  cancelLabel = 'Cancel',
  returnFocusTarget,
  paneHost,
  validate,
  onConfirm,
  onCancel,
}: PromptModalProps) {
  const inputId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const [value, setValue] = useState(initialValue);

  // Reset to the provided initial value each time the modal opens.
  useEffect(() => {
    if (isOpen) setValue(initialValue);
  }, [isOpen, initialValue]);

  useEffect(() => {
    if (!isOpen) return;
    // ResponsiveDialogSurface owns focus. Preserve the rename-friendly range.
    const input = inputRef.current;
    if (input) {
      const dot = input.value.lastIndexOf('.');
      input.setSelectionRange(0, dot > 0 ? dot : input.value.length);
    }
  }, [isOpen]);

  if (!isOpen) return null;

  const error = validate ? validate(value) : null;
  const submit = () => {
    if (error) return;
    const trimmed = value.trim();
    if (!trimmed) return;
    onConfirm(trimmed);
  };

  return (
    <Dialog
      title={title}
      eyebrow={paneHost?.requester ? `From ${paneHost.requester}` : undefined}
      closeLabel={`Close ${title}`}
      onClose={onCancel}
      hideClose={!paneHost}
      size="sm"
      panelClassName={paneHost ? undefined : 'dialog-prompt'}
      mobilePlacement={paneHost ? 'sheet' : 'center'}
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
      {error && <p className="dialog-prompt__error">{error}</p>}
    </Dialog>
  );
}
