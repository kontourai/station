import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import './TaskMarkdown.css';

// Tracker text can come from anyone. Never resolve workspace paths, fetch
// embedded media, or turn a task list into editable Station controls.
const components: Components = {
  img: ({ alt }) => <span>{alt || 'Image'}</span>,
  a: ({ href, children }) => {
    const url = href && URL.canParse(href) ? new URL(href) : null;
    return url?.protocol === 'https:' && !url.username && !url.password ? (
      <a href={url.href} rel="noreferrer" target="_blank" title={url.href}>
        {children}
      </a>
    ) : (
      children
    );
  },
  table: ({ children }) => (
    // biome-ignore lint/a11y/noNoninteractiveTabindex: keyboard users need to scroll wide tables.
    <section aria-label="Table" tabIndex={0}>
      <table>{children}</table>
    </section>
  ),
};

export default function TaskMarkdown({ children }: { children: string }) {
  return (
    <div className="task-markdown">
      <ReactMarkdown
        skipHtml
        remarkPlugins={[remarkGfm]}
        components={components}
      >
        {children}
      </ReactMarkdown>
    </div>
  );
}
