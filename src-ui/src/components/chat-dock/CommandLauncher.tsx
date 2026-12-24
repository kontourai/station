import { useCallback, useMemo, useRef, useState } from 'react';
import { isComposingKeyEvent } from '../../lib/isComposingKeyEvent';
import { Button } from '../Button';
import { Dialog } from '../Dialog';
import {
  buildCommandLauncherPreview,
  COMMAND_LAUNCHER_SUGGESTIONS,
  type CommandLauncherContext,
} from './command-launcher-model';
import './CommandLauncher.css';

interface CommandLauncherProps {
  context: CommandLauncherContext;
  returnFocusTarget?: HTMLElement | null;
  onClose: () => void;
  onConfirm: (intent: string) => void;
}

export function CommandLauncher({
  context,
  returnFocusTarget,
  onClose,
  onConfirm,
}: CommandLauncherProps) {
  const [intent, setIntent] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const preview = useMemo(
    () => buildCommandLauncherPreview(intent, context),
    [context, intent],
  );

  const submitIntent = useCallback(() => {
    if (!preview.intent || isSubmitting) return;
    setIsSubmitting(true);
    onConfirm(preview.intent);
    onClose();
  }, [isSubmitting, onClose, onConfirm, preview.intent]);

  return (
    <Dialog
      title="Command launcher"
      closeLabel="Close command launcher"
      onClose={onClose}
      returnFocusTarget={returnFocusTarget}
      initialFocusRef={inputRef}
      initialFocusPolicy="always"
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button
            variant="primary"
            disabled={!preview.intent || isSubmitting}
            onClick={submitIntent}
          >
            {isSubmitting ? 'Sending…' : 'Confirm and send'}
          </Button>
        </>
      }
    >
      <div className="command-launcher__body">
        <label htmlFor="command-launcher-intent">
          What should the agent do?
        </label>
        <input
          id="command-launcher-intent"
          ref={inputRef}
          value={intent}
          placeholder="Describe the next action"
          onChange={(event) => setIntent(event.target.value)}
          onKeyDown={(event) => {
            if (
              event.key === 'Enter' &&
              !isComposingKeyEvent(event) &&
              preview.intent
            ) {
              event.preventDefault();
              submitIntent();
            }
          }}
        />

        <section
          className="command-launcher__suggestions"
          aria-label="Suggestions"
        >
          {COMMAND_LAUNCHER_SUGGESTIONS.map((suggestion) => (
            <Button
              key={suggestion.id}
              size="sm"
              onClick={() => setIntent(suggestion.intent)}
            >
              {suggestion.label}
            </Button>
          ))}
        </section>

        <section
          className="command-launcher__preview"
          aria-label="Command preview"
        >
          <h3>Preview</h3>
          <dl>
            <div>
              <dt>Request</dt>
              <dd>{preview.intent || 'Describe what to do'}</dd>
            </div>
            <div>
              <dt>Project</dt>
              <dd>{preview.project}</dd>
            </div>
            <div>
              <dt>Agent</dt>
              <dd>{preview.agent}</dd>
            </div>
            <div>
              <dt>Model</dt>
              <dd>{preview.model}</dd>
            </div>
            <div>
              <dt>Placement</dt>
              <dd>{preview.mode}</dd>
            </div>
            <div>
              <dt>Attachments</dt>
              <dd>{preview.attachmentSummary}</dd>
            </div>
          </dl>
        </section>
      </div>
    </Dialog>
  );
}
