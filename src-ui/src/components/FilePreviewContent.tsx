import { parseChatAttachmentDataUrl } from '@kontourai/station-contracts/chat-attachment';
import {
  type AnchorHTMLAttributes,
  type MouseEvent,
  type ReactNode,
  useEffect,
  useMemo,
  useState,
} from 'react';
import type { Options } from 'react-markdown';
import {
  hostOwnsExternalLinks,
  openNativeExternalLink,
} from '../platform/openExternalLink';
import { Button } from './Button';
import {
  attachmentBlobForObjectUrl,
  useRetainedAttachmentObjectUrls,
} from './chat/attachment-object-urls';
import { markdownCodeComponents } from './chat/HighlightedCodeBlock';
import { LazyMarkdown } from './chat/LazyMarkdown';
import { MarkdownImage } from './chat/markdown-images';
import { classifyMarkdownLink } from './chat/markdownLinkTarget';
import type { PreviewItem } from './ImagePreviewContent';
import { LazyBoundary } from './LazyBoundary';
import { PreviewDownloadLink } from './PreviewDownloadLink';
import { Empty, SkeletonBlock } from './state';

/**
 * Characters of a text attachment rendered inline. Attachments are capped at
 * 5 MB, which is well past what a dialog can lay out without stalling a phone;
 * the remainder stays reachable through Download.
 */
export const TEXT_PREVIEW_CHAR_LIMIT = 200_000;

type FilePreviewKind = 'pdf' | 'markdown' | 'json' | 'text' | 'none';

function filePreviewKind(mediaType: string): FilePreviewKind {
  const type = mediaType.toLowerCase().split(';')[0].trim();
  if (type === 'application/pdf') return 'pdf';
  if (type === 'text/markdown') return 'markdown';
  if (type === 'application/json') return 'json';
  if (type.startsWith('text/')) return 'text';
  return 'none';
}

function decodeBase64(base64: string): Uint8Array<ArrayBuffer> {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/**
 * The bytes behind a preview URL, without fetching it.
 *
 * `fetch('blob:…')` and `fetch('data:…')` are both refused by the desktop and
 * mobile CSP (`connect-src`), so re-reading the URL would work in a browser
 * and fail inside the app. Inline parts decode their data URL; fetched parts
 * hand back the Blob the attachment cache minted the URL from.
 */
function previewBlob(item: PreviewItem): Blob | undefined {
  if (item.url.startsWith('data:')) {
    const parsed = parseChatAttachmentDataUrl(item.url);
    if (!parsed) return undefined;
    return new Blob([decodeBase64(parsed.base64)], { type: item.mediaType });
  }
  return attachmentBlobForObjectUrl(item.url);
}

type TextState =
  | { status: 'loading' }
  | { status: 'ready'; text: string; truncated: boolean }
  | { status: 'unavailable' };

function useItemText(item: PreviewItem, enabled: boolean): TextState {
  const [state, setState] = useState<TextState>({ status: 'loading' });
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    setState({ status: 'loading' });
    const blob = previewBlob(item);
    if (!blob) {
      setState({ status: 'unavailable' });
      return;
    }
    blob.text().then(
      (text) => {
        if (!active) return;
        setState({
          status: 'ready',
          text: text.slice(0, TEXT_PREVIEW_CHAR_LIMIT),
          truncated: text.length > TEXT_PREVIEW_CHAR_LIMIT,
        });
      },
      () => {
        if (active) setState({ status: 'unavailable' });
      },
    );
    return () => {
      active = false;
    };
  }, [item, enabled]);
  return state;
}

/**
 * A URL an `<iframe>` can load for a PDF. Blob URLs pass through; an inline
 * data URL is re-minted as a blob URL, because browsers refuse to navigate
 * frames to `data:` documents.
 */
function usePdfFrameUrl(item: PreviewItem, enabled: boolean) {
  const [url, setUrl] = useState<string | undefined>(undefined);
  useEffect(() => {
    if (!enabled) return;
    if (item.url.startsWith('blob:')) {
      // Framed only when the attachment cache minted it for these bytes.
      setUrl(attachmentBlobForObjectUrl(item.url) ? item.url : undefined);
      return;
    }
    // Only bytes Station holds are framed: a blob URL it minted, or inline
    // data re-minted below. A part URL pointing anywhere else would put an
    // arbitrary page in an unsandboxed frame under a "PDF" label.
    if (!item.url.startsWith('data:')) {
      setUrl(undefined);
      return;
    }
    const blob = previewBlob(item);
    if (!blob) {
      setUrl(undefined);
      return;
    }
    const minted = URL.createObjectURL(blob);
    setUrl(minted);
    return () => URL.revokeObjectURL(minted);
  }, [item, enabled]);
  return url;
}

/**
 * Whether the engine's own PDF viewer draws the file (in a frame) rather than
 * pdf.js (on canvas). Only an explicit `pdfViewerEnabled === true` earns the
 * frame: the native viewer has text selection and search, which the canvas
 * does not. `false` is Android WebView, which has no viewer. An engine
 * without the property at all predates it (Android WebView before 94, WebKit
 * before 16.4) and may frame a PDF as a blank box with no fallback, while
 * pdf.js draws on every one of them — so an unknown engine gets the canvas.
 *
 * iOS and iPadOS answer `true` and then draw a framed PDF as an empty white
 * box (observed on iOS 26.5 Safari), so they get the canvas too. iPadOS
 * reports a desktop Mac user agent; touch points are what tell it apart.
 */
function engineShowsPdfs(): boolean {
  if (typeof navigator === 'undefined') return false;
  if (isAppleMobileWebKit(navigator)) return false;
  return (
    (navigator as Navigator & { pdfViewerEnabled?: boolean })
      .pdfViewerEnabled === true
  );
}

function isAppleMobileWebKit(nav: Navigator): boolean {
  const agent = nav.userAgent;
  if (/\b(iPhone|iPad|iPod)\b/.test(agent)) return true;
  return /\bMacintosh\b/.test(agent) && nav.maxTouchPoints > 1;
}

const loadPdfCanvasViewer = () => import('./PdfCanvasViewer');

/**
 * A link inside an attached markdown file. The dialog has no conversation
 * behind it, so repo paths and relative links have nowhere honest to go and
 * render as text: followed, they would resolve against Station's own origin
 * and replace the app. External links leave through the native host where
 * there is one (a plain anchor navigates a Tauri webview away from Station).
 */
function PreviewMarkdownAnchor({
  href,
  children,
  node: _node,
  ...props
}: AnchorHTMLAttributes<HTMLAnchorElement> & {
  children?: ReactNode;
  node?: unknown;
}) {
  const target = classifyMarkdownLink(href);
  // Pull requests and forge files are ordinary web pages here: there is no
  // conversation or project to open them as a pane beside. Every absolute
  // target carries its web `url`; relative paths carry none.
  if (!target || !('url' in target)) return <span>{children}</span>;
  const handleClick = (event: MouseEvent<HTMLAnchorElement>) => {
    if (!hostOwnsExternalLinks()) return;
    event.preventDefault();
    void openNativeExternalLink(target.url);
  };
  return (
    <a
      {...props}
      href={target.url}
      target="_blank"
      rel="noopener noreferrer"
      onClick={handleClick}
    >
      {children}
    </a>
  );
}

// An explicit map REPLACES the renderer's default, so code highlighting and
// images are carried over here (see MarkdownRenderer).
const previewMarkdownComponents: NonNullable<Options['components']> = {
  ...markdownCodeComponents,
  a: PreviewMarkdownAnchor,
  img: MarkdownImage,
};

function fileKindLabel(kind: FilePreviewKind, mediaType: string): string {
  if (kind === 'pdf') return 'PDF';
  if (kind === 'markdown') return 'Markdown';
  if (kind === 'json') return 'JSON';
  const type = mediaType.toLowerCase().split(';')[0].trim();
  if (type === 'text/csv') return 'CSV';
  if (kind === 'text') return 'Text';
  return type;
}

function prettyJson(text: string): string {
  try {
    return JSON.stringify(JSON.parse(text), null, 2);
  } catch {
    // Truncated or malformed JSON still reads better as-is than as nothing.
    return text;
  }
}

/** Non-image preview body: an inline view where one is honest, and always the bytes. */
export default function FilePreviewContent({
  current,
}: {
  current: PreviewItem;
}) {
  // The dialog holds what it shows: the opening chip's hold ends when it
  // unmounts, and eviction would then revoke the bytes under an open preview.
  useRetainedAttachmentObjectUrls([current.url]);
  const kind = filePreviewKind(current.mediaType);
  const isText = kind === 'markdown' || kind === 'json' || kind === 'text';
  const pdfInline = kind === 'pdf' && engineShowsPdfs();
  const text = useItemText(current, isText);
  const pdfUrl = usePdfFrameUrl(current, pdfInline);
  // One Blob per item: the canvas viewer re-parses whenever it changes.
  const pdfBlob = useMemo(
    () => (kind === 'pdf' && !pdfInline ? previewBlob(current) : undefined),
    [current, kind, pdfInline],
  );
  const name = current.name || 'Attachment';
  const download = <PreviewDownloadLink href={current.url} name={name} />;
  // The canvas viewer carries Download at the end of its own zoom toolbar;
  // every other body gets one slim row naming the file type.
  const viewerOwnsToolbar = kind === 'pdf' && !pdfInline && Boolean(pdfBlob);

  let body: ReactNode;
  if (kind === 'pdf') {
    body = pdfInline ? (
      pdfUrl ? (
        <iframe className="file-preview__frame" src={pdfUrl} title={name} />
      ) : (
        <Empty
          label="Preview unavailable"
          description="Station could not read this PDF. Download it to open it."
        />
      )
    ) : pdfBlob ? (
      <LazyBoundary
        load={loadPdfCanvasViewer}
        componentProps={{ blob: pdfBlob, actions: download }}
        // Until the viewer's own toolbar exists, and if its code never
        // arrives, Download keeps a row here: it is the way out of both.
        pending={
          <>
            <div className="file-preview__toolbar file-preview__toolbar--end">
              {download}
            </div>
            <SkeletonBlock count={3} label="Loading PDF preview" />
          </>
        }
        unavailable={(action) => (
          <>
            <div className="file-preview__toolbar file-preview__toolbar--end">
              {download}
            </div>
            <Empty
              label="Preview unavailable"
              description="Couldn't load the PDF viewer. Download the file, or try again."
              action={<Button onClick={action.onClick}>{action.label}</Button>}
            />
          </>
        )}
      />
    ) : (
      <Empty
        label="Preview unavailable"
        description="Station could not read this PDF. Download it to open it."
      />
    );
  } else if (isText) {
    if (text.status === 'loading') {
      body = <SkeletonBlock count={3} label="Loading file preview" />;
    } else if (text.status === 'unavailable') {
      body = (
        <Empty
          label="Preview unavailable"
          description="Station could not read this file. Download it to open it."
        />
      );
    } else {
      body = (
        <div className="file-preview__text">
          {kind === 'markdown' ? (
            <div className="file-preview__markdown">
              <LazyMarkdown
                softBreaks={false}
                components={previewMarkdownComponents}
              >
                {text.text}
              </LazyMarkdown>
            </div>
          ) : (
            <pre className="file-preview__source">
              <code>{kind === 'json' ? prettyJson(text.text) : text.text}</code>
            </pre>
          )}
          {text.truncated && (
            <p className="file-preview__notice">
              Showing the first {TEXT_PREVIEW_CHAR_LIMIT.toLocaleString()}{' '}
              characters. Download the file to see all of it.
            </p>
          )}
        </div>
      );
    }
  } else {
    body = (
      <Empty
        label="This file type can't be shown here"
        description={`Download the ${current.mediaType} file to open it in another app.`}
      />
    );
  }

  return (
    <>
      {!viewerOwnsToolbar && (
        <div className="file-preview__toolbar">
          <span className="file-preview__kind">
            {fileKindLabel(kind, current.mediaType)}
          </span>
          {download}
        </div>
      )}
      <div
        className={`file-preview__body${isText ? ' file-preview__body--fit' : ''}`}
      >
        {body}
      </div>
    </>
  );
}
