import { useAskToAddPluginMutation } from '@kontourai/station-sdk';
import { useId, useRef, useState } from 'react';
import { Button } from '../../components/Button';
import { Dialog } from '../../components/Dialog';
import { AttachedNotice } from '../../components/state/AttachedNotice';
import {
  describeFailedAction,
  describeStationFailure,
} from '../../utils/stationFailure';
import '../../components/modals/PromptModal.css';

/**
 * "Ask to add" for a person who is not this Station's operator. Installing
 * changes the code everyone's windows run, so only the operator does it; a
 * person asks instead. The request is the existing plugin proposal, which the
 * operator sees in Needs attention and reviews like any install.
 */
export function AskToAddPluginModal({
  onClose,
  onSent,
}: {
  onClose: () => void;
  onSent: (text: string) => void;
}) {
  const sourceId = useId();
  const reasonId = useId();
  const sourceRef = useRef<HTMLInputElement>(null);
  const [source, setSource] = useState('');
  const [reason, setReason] = useState('');
  const [tries, setTries] = useState(0);
  const ask = useAskToAddPluginMutation();
  const ready = source.trim() !== '' && reason.trim() !== '';
  const send = () => {
    if (!ready || ask.isPending) return;
    setTries((count) => (ask.error ? count + 1 : 1));
    ask.mutate(
      { source: source.trim(), rationale: reason.trim() },
      {
        onSuccess: () => {
          onSent("Sent to this Station's operator.");
          onClose();
        },
      },
    );
  };
  return (
    <Dialog
      title="Ask to add an app"
      subtitle="This Station's operator adds apps. They'll see your request and can review it."
      closeLabel="Close ask to add"
      onClose={onClose}
      size="sm"
      initialFocusRef={sourceRef}
      initialFocusPolicy="always"
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="primary"
            onClick={send}
            disabled={!ready}
            pending={ask.isPending}
            pendingLabel="Sending…"
          >
            Send request
          </Button>
        </>
      }
    >
      <label className="dialog-prompt__label" htmlFor={sourceId}>
        App's git URL
      </label>
      <input
        id={sourceId}
        ref={sourceRef}
        className="dialog-prompt__input"
        type="url"
        value={source}
        placeholder="https://github.com/org/app.git"
        onChange={(event) => setSource(event.target.value)}
      />
      <label className="dialog-prompt__label" htmlFor={reasonId}>
        Why you'd like it
      </label>
      <input
        id={reasonId}
        className="dialog-prompt__input"
        type="text"
        value={reason}
        maxLength={2000}
        onChange={(event) => setReason(event.target.value)}
      />
      <AttachedNotice
        place="line"
        notice={
          ask.error
            ? {
                tone: 'warning',
                text: describeFailedAction(
                  'The request wasn’t sent.',
                  describeStationFailure(ask.error),
                ),
                attempt: tries,
              }
            : null
        }
      />
    </Dialog>
  );
}

export default AskToAddPluginModal;
