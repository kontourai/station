import { type ReactNode, useState } from 'react';
import { copyToClipboard } from '../lib/clipboard';
import { ActionRow } from './ActionRow';
import { Button } from './Button';
import { CopyGlyph } from './icons/Glyph';
import './TerminalCommandAction.css';

export function TerminalCommandCard({
  label,
  command,
  action,
  children,
}: {
  label: ReactNode;
  command: string;
  action?: ReactNode;
  children?: ReactNode;
}) {
  const [copyStatus, setCopyStatus] = useState<'copied' | 'failed'>();
  return (
    <section className="terminal-command" aria-label="Terminal command">
      <div className="terminal-command__header">
        <span>{label}</span>
        <ActionRow
          overflowLabel="More command actions"
          secondary={
            <Button
              variant="ghost"
              aria-label="Copy command"
              title="Copy command"
              onClick={async () =>
                setCopyStatus(
                  (await copyToClipboard(command)) ? 'copied' : 'failed',
                )
              }
            >
              <CopyGlyph />
            </Button>
          }
          primary={action}
        />
      </div>
      <pre>
        <code>{command}</code>
      </pre>
      {copyStatus && (
        <p role="status">
          {copyStatus === 'copied'
            ? 'Copied.'
            : 'Select and copy the command above.'}
        </p>
      )}
      {children}
    </section>
  );
}
