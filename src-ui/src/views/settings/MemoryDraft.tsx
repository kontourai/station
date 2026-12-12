import type {
  MemoryDraftRequest,
  MemoryRecallEntry,
} from '@kontourai/station-contracts/knowledge-memory';
import {
  type PrivateMemoryClient,
  PrivateMemoryRequestError,
  useApiMutation,
} from '@kontourai/station-sdk';
import { randomCorrelationId } from '@kontourai/station-shared/random-id';
import { Field, Input, Textarea } from '@kontourai/ui/react';
import { useId, useRef, useState } from 'react';
import { Button } from '../../components/Button';
import { Dialog } from '../../components/Dialog';
import { ErrorState } from '../../components/state';
import { useUnsavedGuard } from '../../hooks/useUnsavedGuard';
import { useDecisionSurface } from '../../lib/custom-appearance/decision-surfaces';

function problem(error: unknown) {
  if (error instanceof PrivateMemoryRequestError) {
    if (error.status === 409)
      return 'Check the latest memory for this topic before editing.';
    if (error.failure === 'not-available')
      return 'Add memories directly on your Station.';
    if (error.failure === 'invalid')
      return 'Check your wording or update Station to add memories.';
  }
  return 'Couldn’t send this memory for review.';
}

export function MemoryDraft({
  entry,
  client,
  onFailure,
  onClose,
  onProposed,
}: {
  entry: MemoryRecallEntry | null;
  client: PrivateMemoryClient;
  onFailure: (error: unknown) => void;
  onClose: () => void;
  onProposed: () => void;
}) {
  useDecisionSurface('memory-review');
  const id = useId();
  const [topic, setTopic] = useState('');
  const [value, setValue] = useState(entry?.value ?? '');
  const key = useRef<string | null>(null);
  const dirty = Boolean(topic || value !== (entry?.value ?? ''));
  const { guard, DiscardModal } = useUnsavedGuard(dirty);
  const propose = useApiMutation(
    (request: MemoryDraftRequest) => client.propose(request),
    {
      invalidateKeys: [['memory']],
      evictSettledVariables: true,
      onError: onFailure,
      onSuccess: onProposed,
    },
  );
  const busy = propose.isPending;
  const ready = Boolean(
    value.trim() && (entry ? value.trim() !== entry.value : topic.trim()),
  );
  const dismiss = () => {
    if (!busy) guard(onClose);
  };
  const changed = () => {
    if (propose.isError) propose.reset();
    key.current = null;
  };
  return (
    <>
      <Dialog
        title={entry ? 'Correct memory' : 'Add memory'}
        closeLabel="Close memory editor"
        onClose={dismiss}
        dismissible={!busy}
        subtitle={
          entry
            ? `${entry.subject} · ${entry.property}`
            : 'Only you can review this for new chats.'
        }
        footer={
          <>
            <Button onClick={dismiss} disabled={busy}>
              Cancel
            </Button>
            <Button
              type="submit"
              form={id}
              variant="primary"
              disabled={!ready || busy}
              pending={busy}
              pendingLabel="Sending…"
            >
              {propose.isError ? 'Retry' : 'Send for review'}
            </Button>
          </>
        }
      >
        <form
          id={id}
          className="content-stack"
          onSubmit={(event) => {
            event.preventDefault();
            if (!ready || busy) return;
            key.current ??= randomCorrelationId();
            propose.mutate({
              requestKey: key.current,
              draft: entry
                ? { replaces: entry.claimId, value: value.trim() }
                : { topic: topic.trim(), value: value.trim() },
            });
          }}
        >
          {!entry && (
            <Field htmlFor={`${id}-topic`} label="Topic">
              <Input
                id={`${id}-topic`}
                disabled={busy}
                value={topic}
                maxLength={80}
                placeholder="Writing style"
                onChange={(event) => {
                  changed();
                  setTopic(event.target.value);
                }}
              />
            </Field>
          )}
          <Field
            htmlFor={`${id}-value`}
            label={entry ? 'What’s changed?' : 'What should Station remember?'}
          >
            <Textarea
              id={`${id}-value`}
              rows={3}
              maxLength={2000}
              disabled={busy}
              value={value}
              placeholder="I prefer short answers with examples."
              onChange={(event) => {
                changed();
                setValue(event.target.value);
              }}
            />
          </Field>
          {propose.isError && (
            <ErrorState
              variant="compact"
              title={problem(propose.error)}
              action={
                <Button variant="ghost" onClick={() => propose.reset()}>
                  Dismiss
                </Button>
              }
            />
          )}
        </form>
      </Dialog>
      <DiscardModal />
    </>
  );
}
