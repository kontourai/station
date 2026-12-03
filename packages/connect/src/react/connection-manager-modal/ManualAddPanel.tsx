import { useEffect, useRef } from 'react';
import {
  HttpConnectionConsent,
  useHttpConnectionConsent,
} from '../HttpConnectionConsent';

interface ManualAddPanelProps {
  name: string;
  url: string;
  onNameChange: (value: string) => void;
  onUrlChange: (value: string) => void;
  onAdd: () => void;
  onCancel: () => void;
  /** True while the host's compatibility is being checked before it is saved. */
  checking?: boolean;
  /** Focus the name field on mount. A form on a page must not take focus. */
  autoFocus?: boolean;
  /** The submit button's words; "Add" in the dialog. */
  addLabel?: string;
  /** Names the two fields for the person; the dialog has no visible labels. */
  visibleLabels?: boolean;
}

export function ManualAddPanel({
  name,
  url,
  onNameChange,
  onUrlChange,
  onAdd,
  onCancel,
  checking = false,
  autoFocus = true,
  addLabel = 'Add',
  visibleLabels = false,
}: ManualAddPanelProps) {
  const httpConsent = useHttpConnectionConsent(url);
  const nameInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (autoFocus) nameInputRef.current?.focus();
  }, [autoFocus]);

  return (
    <div className="station-connect-form">
      {visibleLabels ? (
        <>
          <label className="station-connect-field">
            <span className="station-connect-field__label">Address</span>
            <input
              type="text"
              value={url}
              onChange={(event) => onUrlChange(event.target.value)}
              placeholder="https://station.example.ts.net"
              className="station-connect-input"
              onKeyDown={(event) => {
                if (event.key === 'Enter' && httpConsent.allowed && !checking)
                  onAdd();
              }}
            />
          </label>
          <label className="station-connect-field">
            <span className="station-connect-field__label">
              Name on this device
            </span>
            <input
              ref={nameInputRef}
              type="text"
              value={name}
              onChange={(event) => onNameChange(event.target.value)}
              placeholder="Optional"
              className="station-connect-input"
            />
          </label>
        </>
      ) : (
        <>
          <input
            ref={nameInputRef}
            type="text"
            value={name}
            onChange={(event) => onNameChange(event.target.value)}
            placeholder="Name (optional)"
            aria-label="Name (optional)"
            className="station-connect-input"
          />
          <input
            type="text"
            value={url}
            onChange={(event) => onUrlChange(event.target.value)}
            placeholder="https://station.example.ts.net"
            aria-label="Station address"
            className="station-connect-input"
            onKeyDown={(event) => {
              if (event.key === 'Enter' && httpConsent.allowed && !checking)
                onAdd();
              if (event.key === 'Escape') onCancel();
            }}
          />
        </>
      )}
      <HttpConnectionConsent consent={httpConsent} />
      <div className="station-connect-btn-row">
        <button
          type="button"
          onClick={onAdd}
          disabled={!url.trim() || checking || !httpConsent.allowed}
          className="station-connect-btn station-connect-btn--primary"
        >
          {checking ? 'Checking…' : addLabel}
        </button>
        {!visibleLabels && (
          <button
            type="button"
            onClick={onCancel}
            className="station-connect-btn station-connect-btn--secondary"
          >
            Cancel
          </button>
        )}
      </div>
    </div>
  );
}
