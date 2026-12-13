import { PROJECT_ROOM_COORDINATOR_LIMITS } from '@kontourai/station-contracts/project-room-coordinator';
import { useProposeProjectRoomAnswer } from '@kontourai/station-sdk/project-room-coordinator';
import { Field } from '@kontourai/ui/react';
import { useId, useState } from 'react';
import { Button } from '../../components/Button';
import { Dialog } from '../../components/Dialog';
import { ErrorState } from '../../components/state';
import { useUnsavedGuard } from '../../hooks/useUnsavedGuard';
import type { RoomCoordinatorPorts } from './ProjectRoomCoordinator';

interface AnswerProps {
  ports: RoomCoordinatorPorts;
  requestId?: string;
  messageId: string;
  text: string;
  agentName: string;
}

export function RoomAnswerProposal(props: AnswerProps) {
  // A lost stream can drop the recent request list while the person is editing.
  // Keep the draft tied to the original request until they close or save it.
  const [opened, setOpened] = useState<string>();
  return (
    <>
      {props.requestId && (
        <Button
          size="sm"
          variant="ghost"
          onClick={() => setOpened(props.requestId)}
        >
          Propose Task
        </Button>
      )}
      {opened && (
        <ProposalDialog
          {...props}
          requestId={opened}
          close={() => setOpened(undefined)}
        />
      )}
    </>
  );
}

function ProposalDialog({
  ports,
  requestId,
  messageId,
  text,
  agentName,
  close,
}: AnswerProps & { requestId: string; close(): void }) {
  const id = useId();
  const [title, setTitle] = useState('');
  const [prompt, setPrompt] = useState(text);
  const { guard, DiscardModal } = useUnsavedGuard(!!title || prompt !== text);
  const save = useProposeProjectRoomAnswer(
    ports.requestScope,
    ports.slug,
    ports.guards,
  );
  const { titleChars, promptChars } = PROJECT_ROOM_COORDINATOR_LIMITS;
  const over = prompt.length - promptChars;
  return (
    <>
      <Dialog
        title="Propose Task"
        closeLabel="Close Task proposal"
        onClose={() => {
          if (!save.isPending) guard(close);
        }}
        footer={
          <Button
            variant="primary"
            disabled={
              save.isPending || !title.trim() || !prompt.trim() || over > 0
            }
            pending={save.isPending}
            onClick={() =>
              save.mutate(
                {
                  requestId,
                  messageId,
                  title: title.trim(),
                  prompt: prompt.trim(),
                },
                { onSuccess: close },
              )
            }
          >
            Save proposal
          </Button>
        }
      >
        <div className="content-stack">
          <p>
            Save a card in #general. {agentName} gets the message when you start
            the Task.
          </p>
          <Field label="Task title" htmlFor={id}>
            <input
              id={id}
              className="control control--input"
              value={title}
              disabled={save.isPending}
              maxLength={titleChars}
              onChange={(event) => setTitle(event.target.value)}
            />
          </Field>
          <Field
            label="First message"
            htmlFor={`${id}-prompt`}
            hint="Keep only the parts of the answer the Agent needs."
            error={
              over > 0
                ? `Shorten the message by ${over} characters.`
                : undefined
            }
          >
            <textarea
              id={`${id}-prompt`}
              rows={7}
              className="control control--textarea"
              value={prompt}
              aria-invalid={over > 0}
              disabled={save.isPending}
              onChange={(event) => setPrompt(event.target.value)}
            />
          </Field>
          {save.isError && (
            <ErrorState
              variant="compact"
              title="Proposal unconfirmed"
              description="Check the answer for an existing card before trying again."
            />
          )}
        </div>
      </Dialog>
      <DiscardModal />
    </>
  );
}
