import {
  MAX_TASK_DESCRIPTION_LENGTH,
  MAX_TASK_TITLE_LENGTH,
} from '@kontourai/station-contracts/task-graph';
import { Field, Input, Textarea } from '@kontourai/ui/react';
import { useId, useLayoutEffect, useRef, useState } from 'react';
import { ActionRow } from '../../components/ActionRow';
import { Button } from '../../components/Button';
import { ChoiceMenu } from '../../components/ChoiceMenu';
import { requestTaskShaping } from '../../lib/task-shaping';

export interface TaskDraft {
  title: string;
  plan: string;
  agentId?: string;
}

export function NewTaskForm({
  slug,
  agents,
  draft,
  onChange,
  onCreate,
  pending,
  starter,
}: {
  slug: string;
  agents: { slug: string; name: string }[];
  draft: TaskDraft;
  onChange: (draft: TaskDraft) => void;
  onCreate: () => void;
  pending: boolean;
  starter: boolean;
}) {
  const id = useId();
  const form = useRef<HTMLFormElement>(null);
  const [more, setMore] = useState(false);
  useLayoutEffect(() => {
    if (!starter && !pending) form.current?.querySelector('input')?.focus();
  }, [starter, pending]);

  return (
    <form
      ref={form}
      className="project-page__task-form"
      data-expanded={more || undefined}
      aria-label="New Task"
      onSubmit={(event) => {
        event.preventDefault();
        if (draft.title.trim() && !pending) onCreate();
      }}
    >
      <Input
        value={draft.title}
        onChange={(event) => onChange({ ...draft, title: event.target.value })}
        maxLength={MAX_TASK_TITLE_LENGTH}
        placeholder="Task title"
        aria-label="Task title"
        disabled={pending}
      />
      <div className="project-page__task-options" id={id} hidden={!more}>
        <div className="content-stack">
          <Field label="Plan" htmlFor={`${id}-plan`}>
            <Textarea
              id={`${id}-plan`}
              rows={3}
              maxLength={MAX_TASK_DESCRIPTION_LENGTH}
              value={draft.plan}
              disabled={pending}
              onChange={(event) =>
                onChange({ ...draft, plan: event.target.value })
              }
            />
          </Field>
          {agents.length > 0 && (
            <Field label="Agent" htmlFor={`${id}-agent`}>
              <ChoiceMenu
                fieldId={`${id}-agent`}
                label="Agent"
                value={draft.agentId ?? agents[0].slug}
                options={agents.map(({ slug, name }) => ({
                  id: slug,
                  label: name,
                }))}
                disabled={pending}
                onChange={(agentId) => onChange({ ...draft, agentId })}
              />
            </Field>
          )}
        </div>
      </div>
      <ActionRow
        align="end"
        overflowLabel="Task options"
        secondary={
          <Button
            type="button"
            variant="secondary"
            aria-expanded={more}
            aria-controls={id}
            onClick={() => setMore(!more)}
          >
            {more ? 'Less' : 'More'}
          </Button>
        }
        primary={
          <Button
            type="submit"
            variant="primary"
            disabled={!draft.title.trim() || pending}
          >
            Create
          </Button>
        }
        overflow={
          more
            ? [
                {
                  key: 'plan-in-chat',
                  label: 'Plan in chat',
                  disabled: pending,
                  onSelect: () =>
                    requestTaskShaping({
                      projectSlug: slug,
                      initialPrompt:
                        [draft.title.trim(), draft.plan.trim()]
                          .filter(Boolean)
                          .join('\n\n') || undefined,
                    }),
                },
              ]
            : []
        }
      />
    </form>
  );
}
