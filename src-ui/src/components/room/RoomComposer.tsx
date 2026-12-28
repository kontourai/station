import {
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
  type Ref,
  type TextareaHTMLAttributes,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
} from 'react';
import { useChatPaneFileDrop } from '../../hooks/useChatPaneFileDrop';
import { useClipboardImagePaste } from '../../hooks/useClipboardImagePaste';
import { useFileAttachment } from '../../hooks/useFileAttachment';
import { useIsMobile } from '../../hooks/useIsMobile';
import { useMobileVisualViewport } from '../../hooks/useMobileVisualViewport';
import type { useRoomAttachments } from '../../hooks/useRoomAttachments';
import { filesFromDataTransfer } from '../../utils/attachment-file-transfer';
import { Button } from '../Button';
import { ComposerAttachmentStrip } from '../chat/ComposerAttachmentStrip';
import { IconButton } from '../IconButton';
import { AttachmentGlyph, PasteGlyph } from '../icons/Glyph';
import {
  AttachedNotice,
  type AttachedNoticeMessage,
} from '../state/AttachedNotice';
import { composerEnterAction, useTouchKeyboard } from './composerKeys';
import './RoomComposer.css';
import { useKeepAboveKeyboard } from './useKeepAboveKeyboard';

function fitDraft(element: HTMLTextAreaElement) {
  element.style.height = 'auto';
  element.style.height = `${element.scrollHeight}px`;
}

/** The attachment port a room offers when its messages can carry files. */
export type RoomComposerAttachments = Pick<
  ReturnType<typeof useRoomAttachments>,
  'files' | 'error' | 'setError' | 'selectFiles' | 'remove' | 'busy'
>;

type InputProps = Omit<
  TextareaHTMLAttributes<HTMLTextAreaElement>,
  'value' | 'onChange' | 'placeholder' | 'id'
>;

export interface RoomNotice extends AttachedNoticeMessage {
  /**
   * How things stand, not the answer to a press. A short answer may cover it
   * for a moment; when it is back, it is not read out again.
   */
  lasting?: true;
}

/** The lasting notice a screen reader has heard, until there is none. */
function useReadOutOnce(notice: RoomNotice | null | undefined) {
  const heard = useRef<string>(undefined);
  const text = notice?.lasting ? notice.text : undefined;
  const none = !notice;
  useEffect(() => {
    if (none) heard.current = undefined;
    else if (text !== undefined) heard.current = text;
  }, [none, text]);
  if (!notice) return null;
  const { lasting, ...shown } = notice;
  return lasting && heard.current === notice.text
    ? { ...shown, silent: true }
    : shown;
}

/**
 * The one room composer (#4793): an auto-growing field, a round send button,
 * and slots for the room's own tools. Enter sends on a hardware keyboard;
 * Return adds a line on a touch keyboard; composition never sends. On a phone
 * it rides above the on-screen keyboard.
 */
export function RoomComposer({
  id,
  label,
  placeholder,
  value,
  onValueChange,
  onSend,
  canSend,
  pending = false,
  queuesWhilePending = false,
  sendLabel,
  sendOnEnter = true,
  readOnly = false,
  disabled = false,
  textareaRef,
  inputProps,
  edge,
  notice,
  above,
  tools,
  below,
  sendGlyph,
  attachments,
  className,
}: {
  id: string;
  /** Accessible name of the message field. */
  label: string;
  placeholder: string;
  value: string;
  onValueChange(value: string, caret: number | null): void;
  onSend(): void;
  canSend: boolean;
  pending?: boolean;
  /** The box holds a next message, which `onSend` puts in line meanwhile. */
  queuesWhilePending?: boolean;
  /** Accessible name of the send button, such as "Send to task room". */
  sendLabel: string;
  /** Set false for requests that require the explicit send control. */
  sendOnEnter?: boolean;
  readOnly?: boolean;
  /** Locks the field (an unconfirmed send is held); sending follows `canSend`. */
  disabled?: boolean;
  textareaRef?: Ref<HTMLTextAreaElement>;
  /** Picker wiring and composition handlers. Its onKeyDown runs first. */
  inputProps?: InputProps;
  /**
   * The frame's last line, below the tools. A notice takes it over without
   * moving anything or taking a tool away. A box that can have a notice and
   * nothing to say here only has a slightly deeper margin.
   */
  edge?: ReactNode;
  /** What became of the last message, on the `edge` line. Null: nothing. */
  notice?: RoomNotice | null;
  /** Chips inside the frame, above the field (reply target, recipient). */
  above?: ReactNode;
  /** Controls beside the send button. */
  tools?: ReactNode;
  /** Below the frame: a picker, notices. */
  below?: ReactNode;
  /** Replaces the send arrow, such as a check for saving an edit. */
  sendGlyph?: ReactNode;
  attachments?: {
    port: RoomComposerAttachments;
    locked: boolean;
    /** Resets a drag in progress when the room changes. */
    owner: string;
  };
  className?: string;
}) {
  const field = useRef<HTMLTextAreaElement>(null);
  // The field always renders, so the handle is set whenever a caller reads it.
  useImperativeHandle(
    textareaRef,
    () => field.current as HTMLTextAreaElement,
    [],
  );
  const shownNotice = useReadOutOnce(notice);
  const root = useRef<HTMLDivElement>(null);
  const touchKeyboard = useTouchKeyboard();
  const mobile = useIsMobile();
  const viewport = useMobileVisualViewport();

  useKeepAboveKeyboard(root, mobile, viewport);

  // Grow with the text up to the CSS cap, then scroll inside the field.
  useLayoutEffect(() => {
    void value;
    const element = field.current;
    if (element) fitDraft(element);
  }, [value]);

  // Wrapping also changes when a pane narrows or a hidden draft reopens.
  useLayoutEffect(() => {
    const element = field.current;
    if (!element || typeof ResizeObserver === 'undefined') return;
    let width = element.clientWidth;
    let frame = 0;
    const observer = new ResizeObserver(() => {
      if (element.clientWidth === width) return;
      width = element.clientWidth;
      cancelAnimationFrame(frame);
      if (width) frame = requestAnimationFrame(() => fitDraft(element));
    });
    observer.observe(element);
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
    };
  }, []);

  const port = attachments?.port;
  const attachLocked = !port || !!attachments?.locked || disabled;
  const drop = useChatPaneFileDrop({
    rootRef: root,
    resetKey: attachments?.owner ?? id,
    enabled: !attachLocked,
    selectFiles: async (files) => port?.selectFiles(files),
    reportError: (error) => port?.setError(error),
  });
  const picker = useFileAttachment({
    onFilesSelected: (files) => port?.selectFiles(files),
  });
  // Paste image: mobile WebViews offer no Paste for an image-only clipboard,
  // so the clipboard's images enter through the same port as Attach.
  const clipboard = useClipboardImagePaste({
    onFiles: async (files) => port?.selectFiles(files),
    onMessage: (message) => port?.setError(message),
  });

  const busy = pending && !queuesWhilePending;
  const send = () => {
    if (canSend && !busy) onSend();
  };
  // Pressing Send leaves the focus where the person writes: on a phone the
  // keyboard stays open, and the next letters are not lost.
  const keepWriting = (event: MouseEvent) => {
    if (document.activeElement === field.current) event.preventDefault();
  };
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    // A key that belongs to an IME composition is the IME's: neither the @
    // list nor sending may act on it (#4810 review 4).
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    inputProps?.onKeyDown?.(event);
    if (event.defaultPrevented || !sendOnEnter) return;
    const action = composerEnterAction(
      {
        key: event.key,
        shiftKey: event.shiftKey,
        isComposing: event.nativeEvent.isComposing,
        keyCode: event.keyCode,
      },
      touchKeyboard,
    );
    if (action !== 'send') return;
    event.preventDefault();
    send();
  };

  return (
    <div
      ref={root}
      className={[
        'room-composer',
        mobile && 'room-composer--compact',
        className,
      ]
        .filter(Boolean)
        .join(' ')}
      style={
        mobile && viewport.bottomInset > 0
          ? { marginBottom: viewport.bottomInset }
          : undefined
      }
      {...(port
        ? {
            onDragEnter: drop.onDragEnter,
            onDragOver: drop.onDragOver,
            onDragLeave: drop.onDragLeave,
            onDragEnd: drop.onDragEnd,
            onDrop: (event: React.DragEvent<HTMLDivElement>) => {
              drop.onDrop(event);
              if (event.defaultPrevented) event.stopPropagation();
            },
          }
        : {})}
    >
      <div
        className={`room-composer__frame${drop.isDraggingFiles ? ' room-composer__frame--drop' : ''}`}
      >
        {above && <div className="room-composer__above">{above}</div>}
        {drop.isDraggingFiles && (
          <p className="room-composer__drop" role="status">
            Drop images or files to attach
          </p>
        )}
        {port && port.files.length > 0 && (
          <fieldset
            disabled={attachLocked}
            className="room-composer__attachments"
          >
            <ComposerAttachmentStrip
              attachments={port.files}
              onRemove={port.remove}
            />
          </fieldset>
        )}
        <label className="sr-only" htmlFor={id}>
          {label}
        </label>
        <textarea
          {...inputProps}
          ref={field}
          id={id}
          className="room-composer__field"
          rows={1}
          value={value}
          placeholder={placeholder}
          readOnly={readOnly}
          disabled={disabled}
          enterKeyHint={touchKeyboard || !sendOnEnter ? 'enter' : 'send'}
          onChange={(event) =>
            onValueChange(
              event.currentTarget.value,
              event.currentTarget.selectionStart,
            )
          }
          onKeyDown={onKeyDown}
          onPaste={(event) => {
            inputProps?.onPaste?.(event);
            if (attachLocked || event.defaultPrevented) return;
            const files = filesFromDataTransfer(event.clipboardData);
            if (!files.length) return;
            event.preventDefault();
            void port?.selectFiles(files);
          }}
        />
        <div className="room-composer__bar">
          {port && (
            <>
              <input
                type="file"
                ref={picker.fileInputRef}
                className="attachment-input"
                multiple
                accept="image/*,.heic,.heif,.pdf,.txt,.csv,.md,.json"
                onChange={picker.handleFileSelect}
                disabled={attachLocked || port.busy}
                hidden
              />
              <IconButton
                ref={picker.attachButtonRef}
                aria-label="Attach files"
                title="Attach files"
                className="room-composer__tool"
                disabled={attachLocked || port.busy}
                onClick={picker.openFilePicker}
              >
                <AttachmentGlyph />
              </IconButton>
              {clipboard.available && (
                <IconButton
                  aria-label="Paste image"
                  title="Paste image"
                  className="room-composer__tool"
                  disabled={attachLocked || port.busy || clipboard.pending}
                  onClick={() => void clipboard.paste()}
                >
                  <PasteGlyph />
                </IconButton>
              )}
            </>
          )}
          {tools}
          <Button
            type="button"
            variant="primary"
            className="room-composer__send"
            aria-label={busy ? 'Sending…' : sendLabel}
            title={sendLabel}
            pending={busy}
            pendingLabel={<span className="sr-only">Sending…</span>}
            disabled={!canSend}
            onPointerDown={keepWriting}
            onMouseDown={keepWriting}
            onClick={send}
          >
            {sendGlyph ?? (
              <svg
                aria-hidden="true"
                focusable="false"
                viewBox="0 0 16 16"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="M8 13V3.5M3.75 7.5 8 3.25l4.25 4.25" />
              </svg>
            )}
          </Button>
        </div>
        {(edge || notice !== undefined) && (
          <AttachedNotice
            notice={shownNotice}
            className={`room-composer__edge${edge ? '' : ' room-composer__edge--margin'}`}
          >
            {edge && <div className="room-composer__edge-rest">{edge}</div>}
          </AttachedNotice>
        )}
      </div>
      {port?.error && (
        <p className="room-composer__status" role="alert">
          {port.error}
        </p>
      )}
      {below}
    </div>
  );
}
