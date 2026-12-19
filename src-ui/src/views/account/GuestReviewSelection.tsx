import type { SharedAnswerReviewThread } from '@kontourai/station-contracts/task-review';
import {
  type SharedReviewSelectionItem,
  sharedReviewSelectionText,
  type TaskRoomContextSnapshot,
} from '@kontourai/station-contracts/task-room-work';
import { Textarea } from '@kontourai/ui/react';
import { useCallback, useId, useLayoutEffect, useRef, useState } from 'react';
import { Button } from '../../components/Button';
import { Checkbox } from '../../components/Checkbox';
import { Dialog } from '../../components/Dialog';
import { DocumentGlyph, SparkleGlyph } from '../../components/icons/Glyph';
import { StatusChip } from '../../components/StatusChip';
import { useUnsavedGuard } from '../../hooks/useUnsavedGuard';

type Choice = SharedReviewSelectionItem;
export type ReviewRequest = {
  prompt: string;
  review: readonly Choice[];
};
export type ReviewAgent = {
  key: string;
  agentId: string;
  modelId: string;
  brief: TaskRoomContextSnapshot;
  locked: boolean;
  threadClosed: boolean;
  recovery?: { request: ReviewRequest; clear(): void };
  send(request: ReviewRequest): Promise<boolean>;
};

function current(
  items: readonly Choice[],
  threads: readonly SharedAnswerReviewThread[],
) {
  return items.every(({ threadId, ordinal, body }) => {
    const thread = threads.find((row) => row.threadId === threadId);
    const event = thread?.events[ordinal - 1];
    return (
      thread?.state === 'open' &&
      event &&
      'body' in event &&
      event.body === body
    );
  });
}

export function GuestReviewSelection({
  agent,
  principalId,
  threads,
  text,
  refresh,
  close,
}: {
  agent: ReviewAgent;
  principalId: string;
  threads: readonly SharedAnswerReviewThread[];
  text: string;
  refresh(): Promise<readonly SharedAnswerReviewThread[] | undefined>;
  close(): void;
}) {
  const promptId = useId();
  const [items, setItems] = useState<Choice[]>(() => [
    ...(agent.recovery?.request.review ?? []),
  ]);
  const [previewed, setPreviewed] = useState<string>();
  const [prompt, setPrompt] = useState(agent.recovery?.request.prompt ?? '');
  const [message, setMessage] = useState('');
  const [pending, setPending] = useState(false);
  const sending = useRef(false);
  const mounted = useRef(false);
  const { guard, DiscardModal } = useUnsavedGuard(!!prompt.trim());
  const { brief } = agent;
  const previewKey = JSON.stringify([agent.key, brief.digest]);
  const preview = agent.threadClosed || previewed === previewKey;
  const selection = sharedReviewSelectionText(items);
  const valid = current(items, threads);
  const reset = useCallback(() => {
    setItems([]);
    setPreviewed(undefined);
    setMessage('Comments changed. Choose again.');
  }, []);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useLayoutEffect(() => {
    if (!valid) reset();
  }, [valid, reset]);
  function cancel() {
    if (!sending.current) guard(close);
  }
  function toggle(item: Choice, checked: boolean) {
    setMessage('');
    setItems(
      checked
        ? [...items, item]
        : items.filter(
            (row) =>
              row.threadId !== item.threadId || row.ordinal !== item.ordinal,
          ),
    );
  }
  const canSend =
    preview &&
    selection &&
    valid &&
    prompt.trim() &&
    !pending &&
    !agent.locked &&
    !agent.threadClosed;
  async function send() {
    if (!canSend || sending.current) return;
    sending.current = true;
    setPending(true);
    try {
      const latest = await refresh();
      if (!mounted.current) return;
      if (!latest || !current(items, latest)) {
        reset();
        return;
      }
      if (await agent.send({ prompt: prompt.trim(), review: items })) close();
      else setMessage('Check the Task brief and agent before sending.');
    } finally {
      sending.current = false;
      setPending(false);
    }
  }
  return (
    <>
      <Dialog
        title={preview ? 'Review request' : 'Select feedback'}
        subtitle={
          <span className="guest-review-selection__target">
            {agent.agentId} · {agent.modelId}
          </span>
        }
        closeLabel={pending ? undefined : 'Close comment selection'}
        onClose={cancel}
        dismissible={!pending}
        footer={
          agent.threadClosed ? (
            <Button onClick={cancel}>Close</Button>
          ) : preview ? (
            <>
              <Button
                variant="ghost"
                disabled={pending}
                onClick={() => setPreviewed(undefined)}
              >
                Back
              </Button>
              <Button
                variant="primary"
                pending={pending}
                disabled={!canSend}
                onClick={() => void send()}
              >
                Send feedback
              </Button>
            </>
          ) : (
            <>
              <Button variant="ghost" onClick={cancel}>
                Cancel
              </Button>
              <Button
                variant="primary"
                disabled={!selection || !valid}
                onClick={() => setPreviewed(previewKey)}
              >
                Preview
              </Button>
            </>
          )
        }
      >
        <div className="guest-review-selection">
          {agent.threadClosed ? (
            <p role="status">This answer can no longer be refined.</p>
          ) : (
            message && <p role="status">{message}</p>
          )}
          {preview ? (
            <>
              <details>
                <summary>Task brief and selected answer</summary>
                <figure>
                  <figcaption>
                    <DocumentGlyph /> Task brief
                  </figcaption>
                  <strong>{brief.title}</strong>
                  {brief.description && <p>{brief.description}</p>}
                  <pre>{brief.text}</pre>
                </figure>
                <figure>
                  <figcaption>
                    <SparkleGlyph /> Selected answer
                  </figcaption>
                  <pre>{text}</pre>
                </figure>
              </details>
              <pre>{selection}</pre>
              <label htmlFor={promptId}>
                Instructions for agent
                <Textarea
                  id={promptId}
                  rows={3}
                  maxLength={12000}
                  value={prompt}
                  readOnly={agent.threadClosed}
                  disabled={pending}
                  placeholder="What should change?"
                  onChange={(event) => setPrompt(event.target.value)}
                />
              </label>
              <span className="editor-hint">
                Contributors can see the answer.
              </span>
            </>
          ) : (
            <>
              <div className="guest-agent__row">
                <StatusChip>{items.length} of 8 selected</StatusChip>
                {!!items.length && !selection && (
                  <span role="status">Select fewer or shorter comments.</span>
                )}
              </div>
              {threads.map(
                ({ threadId, state, events, anchor }) =>
                  state === 'open' && (
                    <div
                      className="guest-review-selection__group"
                      key={threadId}
                    >
                      {anchor.kind === 'text-quote' && (
                        <blockquote>{anchor.exact}</blockquote>
                      )}
                      {events.map((event, index) => {
                        if (!('body' in event)) return null;
                        const ordinal = index + 1;
                        const checked = items.some(
                          (item) =>
                            item.threadId === threadId &&
                            item.ordinal === ordinal,
                        );
                        return (
                          <Checkbox
                            key={ordinal}
                            checked={checked}
                            disabled={!checked && items.length >= 8}
                            onChange={(next) =>
                              toggle(
                                { threadId, ordinal, body: event.body },
                                next,
                              )
                            }
                          >
                            <strong>
                              {event.actorId === principalId
                                ? 'You'
                                : 'Teammate'}
                            </strong>
                            <span>{event.body}</span>
                          </Checkbox>
                        );
                      })}
                    </div>
                  ),
              )}
            </>
          )}
        </div>
      </Dialog>
      <DiscardModal />
    </>
  );
}
