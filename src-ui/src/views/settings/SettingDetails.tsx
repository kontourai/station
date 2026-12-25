import { type ReactNode, useState } from 'react';
import { Button } from '../../components/Button';
import { copyToClipboard } from '../../lib/clipboard';
import './SettingDetails.css';

/** A path, command or number to hand on, with its Copy beside it. */
export function CopyValue({ label, value }: { label: string; value: string }) {
  const [state, setState] = useState<'copied' | 'failed'>();
  return (
    <span className="settings__copy-value">
      <code>{value}</code>
      <Button
        size="sm"
        aria-label={`Copy ${label}`}
        onClick={async () =>
          setState((await copyToClipboard(value)) ? 'copied' : 'failed')
        }
      >
        {state === 'copied' ? 'Copied' : 'Copy'}
      </Button>
      <span role="status" className={state === 'failed' ? '' : 'sr-only'}>
        {state === 'copied' && `Copied ${label}`}
        {state === 'failed' && 'Select it and copy it by hand.'}
      </span>
    </span>
  );
}

/**
 * What a row's first line leaves out: paths, commands and the reasons for
 * experts. The first line says in plain words what the row means.
 */
export function SettingDetails({
  summary = 'Details',
  children,
}: {
  summary?: string;
  children: ReactNode;
}) {
  return (
    <details className="settings__help-details">
      <summary>{summary}</summary>
      {children}
    </details>
  );
}
