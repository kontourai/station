import { useOptionalPreview } from '../../contexts/PreviewContext';
import type {
  ComposerAttachmentStageSnapshot,
  FileAttachment,
} from '../../types';
import type { RefusedAttachment } from '../../utils/chatAttachments';
import { formatBytes } from '../../utils/formatBytes';
import { DocumentGlyph } from '../icons/Glyph';
import './ComposerAttachmentStrip.css';

interface ComposerAttachmentStripProps {
  attachments: FileAttachment[];
  disabledDescriptionId?: string;
  stages?: ComposerAttachmentStageSnapshot[];
  refusals?: RefusedAttachment[];
  onDismissRefusal?: (id: string) => void;
  onRemove: (id: string) => void;
  onRetry?: (id: string) => void | Promise<void>;
  onCancel?: (id: string) => void | Promise<void>;
  onReplaceFile?: (id: string, files: File[]) => void | Promise<void>;
  /**
   * The bound engine/model has said it cannot take images. An image chip
   * then says so itself instead of claiming it is ready to send.
   */
  imagesRefused?: boolean;
}

function isImage(
  attachment: FileAttachment,
  stage: ComposerAttachmentStageSnapshot | undefined,
): boolean {
  return (stage?.mimeType ?? attachment.type ?? '').startsWith('image/');
}

/**
 * One short status per chip. Each label names what happened and what the
 * chip's own control does about it — a bare "Retry required before sending"
 * that appeared ten minutes after upload, with no action from the user, read
 * as a malfunction when it was the server stage's TTL running out.
 */
function chipStatus(
  stage: ComposerAttachmentStageSnapshot | undefined,
  refused: boolean,
): { label: string; tone: 'ok' | 'pending' | 'blocked' } | null {
  if (refused) return { label: 'Not accepted here', tone: 'blocked' };
  if (!stage) return null;
  if (stage.delivery === 'legacy-inline')
    return { label: 'Ready (inline delivery)', tone: 'ok' };
  switch (stage.state) {
    case 'queued':
      return { label: 'Waiting to upload', tone: 'pending' };
    case 'uploading':
      return {
        label: `Uploading ${Math.round(stage.progress * 100)}%`,
        tone: 'pending',
      };
    case 'complete':
      return { label: 'Ready', tone: 'ok' };
    case 'accepted':
      return { label: 'Sent; waiting for reply', tone: 'pending' };
    case 'retryable':
      return stage.needsFile
        ? { label: 'Choose the file again', tone: 'blocked' }
        : stage.expired
          ? { label: 'Upload expired', tone: 'blocked' }
          : { label: "Upload didn't finish", tone: 'blocked' };
    case 'cancelled':
      return { label: 'Upload stopped', tone: 'blocked' };
    case 'failed':
      if (stage.capacityFull)
        return { label: 'Upload limit reached', tone: 'blocked' };
      if (stage.callerUnresolved)
        return { label: "Couldn't confirm who you are", tone: 'blocked' };
      return stage.needsFile
        ? { label: 'Choose the file again', tone: 'blocked' }
        : { label: 'Upload failed', tone: 'blocked' };
  }
}

/**
 * What the composer will send, when that is not what the user handed it
 * (archive#3375). Both numbers are chip text, not a tooltip: a title attribute
 * reaches neither a touch user nor a screen reader, so a bare "Resized" there
 * would leave the size change unreadable to exactly the readers most likely to
 * be pasting a phone screenshot. The title adds only the pixel dimensions,
 * which are detail rather than the claim.
 */
function resizedLabel(
  resized: NonNullable<FileAttachment['resized']>,
  sentBytes: number,
): string {
  return `Resized ${formatBytes(resized.fromBytes)} → ${formatBytes(sentBytes)}`;
}

/**
 * The attached files, visible in the composer itself (archive#3344): the one
 * place that says what is attached, how its upload is going, and how to take
 * it back off. A thumbnail opens the transcript's own previewer, so an image
 * looks the same before and after it is sent.
 */
export function ComposerAttachmentStrip({
  attachments,
  disabledDescriptionId,
  stages = [],
  refusals = [],
  onDismissRefusal,
  onRemove,
  onRetry,
  onCancel,
  onReplaceFile,
  imagesRefused = false,
}: ComposerAttachmentStripProps) {
  // Optional: a strip rendered outside the app shell (an isolated test or
  // pane) still shows its thumbnails; they just do not open.
  const preview = useOptionalPreview();
  const visibleAttachments = [
    ...attachments,
    ...stages
      .filter(
        (stage) =>
          !attachments.some(
            (attachment) => attachment.id === stage.clientAttachmentId,
          ),
      )
      .map(
        (stage): FileAttachment => ({
          id: stage.clientAttachmentId,
          name: stage.name,
          type: stage.mimeType,
          size: stage.size,
          // Presentation-only descriptor reconstructed after reload. It is
          // never sent; dispatch uses a reconciled reference or blocks.
          data: '',
          ...(stage.transformation
            ? { transformation: stage.transformation }
            : {}),
        }),
      ),
  ];
  if (visibleAttachments.length === 0 && refusals.length === 0) return null;
  const openImage = (attachment: FileAttachment) => {
    if (!preview || !attachment.preview) return;
    // Prev/next walks this draft's images, as it walks a message's.
    const gallery = visibleAttachments
      .filter((entry) => entry.preview && entry.type.startsWith('image/'))
      .map((entry) => ({
        url: entry.preview!,
        mediaType: entry.type,
        name: entry.name,
      }));
    preview.openPreview(
      {
        url: attachment.preview,
        mediaType: attachment.type.startsWith('image/')
          ? attachment.type
          : 'image/png',
        name: attachment.name,
      },
      gallery,
    );
  };
  return (
    <ul
      className="composer-attachments"
      aria-label={
        refusals.length > 0 ? 'Attachment selections' : 'Attached files'
      }
    >
      {[...visibleAttachments, ...refusals].map((attachment) => {
        const file = 'reason' in attachment ? undefined : attachment;
        const stage = stages.find(
          (entry) => entry.clientAttachmentId === attachment.id,
        );
        const refused = !file || (imagesRefused && isImage(file, stage));
        const status = file
          ? chipStatus(stage, refused)
          : { label: 'Not attached', tone: 'blocked' };
        return (
          <li
            key={attachment.id}
            className={`composer-attachments__chip${
              status?.tone === 'blocked'
                ? ' composer-attachments__chip--blocked'
                : ''
            }`}
          >
            {file?.preview && preview ? (
              <button
                type="button"
                className="composer-attachments__thumb-button"
                onClick={() => openImage(file)}
                aria-label={`Preview ${attachment.name}`}
                title={`Preview ${attachment.name}`}
              >
                <img
                  src={file.preview}
                  alt=""
                  className="composer-attachments__thumb"
                />
              </button>
            ) : file?.preview ? (
              <img
                src={file.preview}
                alt={attachment.name}
                className="composer-attachments__thumb"
              />
            ) : (
              <span className="composer-attachments__glyph" aria-hidden="true">
                <DocumentGlyph />
              </span>
            )}
            <span className="composer-attachments__text">
              <span
                className="composer-attachments__name"
                title={attachment.name}
              >
                {attachment.name}
              </span>
              {status ? (
                <span
                  className="composer-attachments__stage"
                  role="status"
                  title={stage?.error}
                >
                  {status.label}
                  {stage?.state === 'uploading' && (
                    <progress
                      value={stage.progress}
                      max="1"
                      aria-label={`${attachment.name} upload progress`}
                    />
                  )}
                </span>
              ) : null}
              {file?.resized ? (
                <span
                  className="composer-attachments__resized"
                  title={`Resized to fit the 5 MB attachment limit — sent at ${file.resized.width}×${file.resized.height}`}
                >
                  {resizedLabel(file.resized, file.size)}
                </span>
              ) : null}
              {file?.transformation ? (
                <span className="composer-attachments__resized">
                  Converted HEIF to JPEG locally
                </span>
              ) : null}
            </span>
            {refused ? null : stage?.needsFile ? (
              <label className="composer-attachments__action composer-attachments__choose">
                Choose again
                <input
                  type="file"
                  onChange={(event) => {
                    const files = Array.from(event.currentTarget.files ?? []);
                    if (files.length > 0)
                      void onReplaceFile?.(attachment.id, files);
                    event.currentTarget.value = '';
                  }}
                  disabled={Boolean(disabledDescriptionId)}
                  aria-describedby={disabledDescriptionId}
                  aria-label={`Choose ${attachment.name} again`}
                />
              </label>
            ) : stage?.state === 'retryable' ? (
              <button
                type="button"
                className="composer-attachments__action"
                disabled={Boolean(disabledDescriptionId)}
                aria-describedby={disabledDescriptionId}
                onClick={() => void onRetry?.(attachment.id)}
                aria-label={`${stage.expired ? 'Upload again' : 'Retry'} ${attachment.name}`}
              >
                {stage.expired ? 'Upload again' : 'Retry'}
              </button>
            ) : stage?.state === 'queued' || stage?.state === 'uploading' ? (
              // Stops the transfer but keeps the chip; × below removes it.
              <button
                type="button"
                className="composer-attachments__action"
                disabled={Boolean(disabledDescriptionId)}
                aria-describedby={disabledDescriptionId}
                onClick={() => void onCancel?.(attachment.id)}
                aria-label={`Stop uploading ${attachment.name}`}
              >
                Stop
              </button>
            ) : null}
            <button
              type="button"
              className="composer-attachments__remove"
              disabled={Boolean(disabledDescriptionId)}
              aria-describedby={disabledDescriptionId}
              onClick={() =>
                file ? onRemove(file.id) : onDismissRefusal?.(attachment.id)
              }
              aria-label={`Remove ${attachment.name}`}
              title={`Remove ${attachment.name}`}
            >
              ×
            </button>
          </li>
        );
      })}
    </ul>
  );
}
