import type {
  MemoryQueue,
  MemoryQueueItem,
} from '@kontourai/station-contracts/knowledge-memory';
import { skillCommandSlug } from '@kontourai/station-contracts/skill-command';
import { serializeSkillMarkdown } from '@kontourai/station-contracts/skill-markdown';
import type { PrivateMemoryClient } from '@kontourai/station-sdk';
import { Field, Input, Textarea } from '@kontourai/ui/react';
import { useId, useLayoutEffect, useRef, useState } from 'react';
import { Button } from '../../components/Button';
import { Dialog } from '../../components/Dialog';
import { ErrorState } from '../../components/state';
import { useUnsavedGuard } from '../../hooks/useUnsavedGuard';
import { useDecisionSurface } from '../../lib/custom-appearance/decision-surfaces';

export function MemorySkillDraft({
  item,
  client,
  isCurrent,
  onFailure,
  onStale,
  onClose,
}: {
  item: MemoryQueueItem;
  client: PrivateMemoryClient;
  isCurrent: () => boolean;
  onFailure: (error: unknown) => void;
  onStale: (queue: MemoryQueue) => void;
  onClose: () => void;
}) {
  useDecisionSurface('memory-review');
  const id = useId();
  const initialName =
    skillCommandSlug(item.proposed.value.slice(0, 60)) || 'my-routine';
  const [name, setName] = useState(initialName);
  const [body, setBody] = useState(item.proposed.value);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const { guard, DiscardModal } = useUnsavedGuard(
    name !== initialName || body !== item.proposed.value,
  );
  const dismiss = () => {
    if (!busy) guard(onClose);
  };
  const request = useRef<AbortController | null>(null);
  useLayoutEffect(() => () => request.current?.abort(), []);
  const slug = skillCommandSlug(name);
  const download = async () => {
    if (!isCurrent() || !slug || !body.trim() || busy) return;
    setBusy(true);
    setFailed(false);
    const controller = new AbortController();
    request.current = controller;
    try {
      const queue = await client.queue(controller.signal);
      if (controller.signal.aborted || !isCurrent()) return;
      if (
        !queue.items.some(
          (current) =>
            current.itemId === item.itemId &&
            current.canDraftSkill &&
            current.proposed.value === item.proposed.value,
        )
      ) {
        onStale(queue);
        return;
      }
      const markdown = serializeSkillMarkdown({
        name: slug,
        description: body.trim(),
        body: body.trim(),
      });
      const anchor = document.createElement('a');
      anchor.download = 'SKILL.md';
      anchor.href = URL.createObjectURL(
        new Blob([markdown], { type: 'text/markdown' }),
      );
      try {
        anchor.click();
      } finally {
        URL.revokeObjectURL(anchor.href);
      }
      onClose();
    } catch (error) {
      if (controller.signal.aborted || !isCurrent()) return;
      setFailed(true);
      onFailure(error);
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <Dialog
        title="Review skill"
        subtitle="Downloads a copy of this private routine. Nothing is installed."
        closeLabel="Close skill draft"
        onClose={dismiss}
        dismissible={!busy}
        footer={
          <>
            <Button disabled={busy} onClick={dismiss}>
              Cancel
            </Button>
            <Button
              variant="primary"
              disabled={busy || !slug || !body.trim()}
              pending={busy}
              pendingLabel="Checking…"
              onClick={() => void download()}
            >
              {failed ? 'Retry download' : 'Download SKILL.md'}
            </Button>
          </>
        }
      >
        <div className="content-stack">
          <Field htmlFor={id} label="Skill name">
            <Input
              id={id}
              value={name}
              maxLength={64}
              onChange={(event) => setName(event.target.value)}
              disabled={busy}
            />
          </Field>
          <Field htmlFor={`${id}-instruction`} label="Instructions">
            <Textarea
              id={`${id}-instruction`}
              rows={4}
              value={body}
              maxLength={1000}
              onChange={(event) => setBody(event.target.value)}
              disabled={busy}
            />
          </Field>
          {failed && (
            <ErrorState
              variant="compact"
              title="Couldn’t download this skill"
              action={<Button onClick={() => setFailed(false)}>Dismiss</Button>}
            />
          )}
        </div>
      </Dialog>
      <DiscardModal />
    </>
  );
}
