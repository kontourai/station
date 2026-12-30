import type { AnchorHTMLAttributes, MouseEvent, ReactNode } from 'react';
import type { Options } from 'react-markdown';
import { langFromFilePath } from '../highlight/langFromFilePath';
import {
  hostOwnsExternalLinks,
  openNativeExternalLink,
} from '../platform/openExternalLink';
import { markdownCodeComponents } from './chat/HighlightedCodeBlock';
import { LazyMarkdown } from './chat/LazyMarkdown';
import { MarkdownImage } from './chat/markdown-images';
import { classifyMarkdownLink } from './chat/markdownLinkTarget';

/**
 * A link inside a Markdown file. The dialog has no conversation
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

/** A Markdown file as a reader wants it. */
export function FileMarkdown({ text }: { text: string }) {
  return (
    <LazyMarkdown softBreaks={false} components={previewMarkdownComponents}>
      {text}
    </LazyMarkdown>
  );
}

/** A text file by its name: Markdown rendered, code in its colours. */
export function FileText({ path, text }: { path: string; text: string }) {
  const language = langFromFilePath(path);
  if (language === 'markdown')
    return (
      <div className="file-preview__markdown">
        <FileMarkdown text={text} />
      </div>
    );
  if (language) {
    const Code = markdownCodeComponents.code;
    return <Code className={`language-${language}`}>{text}</Code>;
  }
  return (
    <pre className="file-preview__source">
      <code>{text}</code>
    </pre>
  );
}
