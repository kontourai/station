import type {
  StandingAgentInventory,
  StandingAgentRecord,
  StandingAgentRoutineRun,
} from '@kontourai/station-contracts/standing-agents';
import type { ApiRequestScope } from '@kontourai/station-sdk/client';
import { randomCorrelationId } from '@kontourai/station-shared/random-id';
import { Field } from '@kontourai/ui/react';
import { useId, useState } from 'react';
import { ActionRow } from '../../components/ActionRow';
import { Button } from '../../components/Button';
import { Empty, ErrorState, SkeletonList } from '../../components/state';
import { describeStationFailure } from '../../utils/stationFailure';
import {
  useStandingAgentMutation,
  useStandingAgentRoutines,
} from './useStandingAgents';

export function StandingAgentInspector({
  scope,
  agent,
  peers,
  onDirty,
  onDelete,
}: {
  scope: ApiRequestScope;
  agent: StandingAgentRecord;
  peers: StandingAgentInventory['peers'];
  onDirty(dirty: boolean): void;
  onDelete(): void;
}) {
  const id = useId();
  const [edited, setEdited] =
    useState<
      Pick<StandingAgentRecord, 'name' | 'instructions' | 'memory' | 'channels'>
    >();
  const fields = edited ?? agent;
  const mutation = useStandingAgentMutation(scope);
  const hostId = agent.host.kind === 'peer' ? agent.host.stationId : null;
  const hostName = hostId
    ? (peers.find((peer) => peer.id === hostId)?.name ?? hostId)
    : 'This Station';

  const edit = (next: Partial<typeof fields>) => {
    const { name, instructions, memory, channels } = fields;
    setEdited({ name, instructions, memory, channels, ...next });
    onDirty(true);
  };

  return (
    <aside
      aria-label="Standing Agent inspector"
      className="standing-agent-inspector standing-agent-panel content-stack"
    >
      <form
        className="content-stack"
        onSubmit={(event) => {
          event.preventDefault();
          if (!edited) return;
          mutation.mutate(
            { method: 'PATCH', path: `/${agent.id}`, body: edited },
            {
              onSuccess: () => {
                setEdited(undefined);
                onDirty(false);
              },
            },
          );
        }}
      >
        <section className="content-stack">
          <h2>Instructions</h2>
          <Field label="Name" htmlFor={`${id}-name`}>
            <input
              id={`${id}-name`}
              required
              maxLength={100}
              value={fields.name}
              onChange={(event) => edit({ name: event.target.value })}
            />
          </Field>
          <Field
            label="What this agent should do"
            htmlFor={`${id}-instructions`}
          >
            <textarea
              id={`${id}-instructions`}
              rows={5}
              maxLength={12000}
              value={fields.instructions}
              onChange={(event) => edit({ instructions: event.target.value })}
            />
          </Field>
        </section>
        <section className="content-stack">
          <h2>Runs on</h2>
          <p>{hostName}</p>
          <p>{agent.agentSlug}</p>
        </section>
        <section className="content-stack">
          <h2>Memory</h2>
          {fields.memory.map((note, index) => (
            <div className="content-stack" key={note.id}>
              <Field
                label={`Memory note ${index + 1}`}
                htmlFor={`${id}-note-${note.id}`}
              >
                <textarea
                  id={`${id}-note-${note.id}`}
                  required
                  value={note.text}
                  rows={3}
                  maxLength={8000}
                  onChange={(event) =>
                    edit({
                      memory: fields.memory.map((row) =>
                        row.id === note.id
                          ? { ...row, text: event.target.value }
                          : row,
                      ),
                    })
                  }
                />
              </Field>
              <Button
                aria-label={`Remove memory note ${index + 1}`}
                onClick={() =>
                  edit({
                    memory: fields.memory.filter((row) => row.id !== note.id),
                  })
                }
              >
                Remove note
              </Button>
            </div>
          ))}
          <Button
            disabled={fields.memory.length >= 16}
            onClick={() =>
              edit({
                memory: [
                  ...fields.memory,
                  { id: randomCorrelationId(), text: '' },
                ],
              })
            }
          >
            Add memory note
          </Button>
        </section>
        <section className="content-stack">
          <h2>Reach from</h2>
          <p>Saved channel references</p>
          {fields.channels.map((channel, index) => (
            <div className="content-stack" key={index}>
              <Field
                label={`Channel ${index + 1} type`}
                htmlFor={`${id}-channel-kind-${index}`}
              >
                <input
                  id={`${id}-channel-kind-${index}`}
                  required
                  maxLength={100}
                  value={channel.kind}
                  onChange={(event) =>
                    edit({
                      channels: fields.channels.map((row, i) =>
                        i === index
                          ? { ...row, kind: event.target.value }
                          : row,
                      ),
                    })
                  }
                />
              </Field>
              <Field
                label={`Channel ${index + 1} reference`}
                htmlFor={`${id}-channel-ref-${index}`}
              >
                <input
                  id={`${id}-channel-ref-${index}`}
                  required
                  maxLength={512}
                  value={channel.id}
                  onChange={(event) =>
                    edit({
                      channels: fields.channels.map((row, i) =>
                        i === index ? { ...row, id: event.target.value } : row,
                      ),
                    })
                  }
                />
              </Field>
              <Button
                aria-label={`Remove channel reference ${index + 1}`}
                onClick={() =>
                  edit({
                    channels: fields.channels.filter((_, i) => i !== index),
                  })
                }
              >
                Remove channel
              </Button>
            </div>
          ))}
          <Button
            disabled={fields.channels.length >= 16}
            onClick={() =>
              edit({ channels: [...fields.channels, { kind: '', id: '' }] })
            }
          >
            Add channel reference
          </Button>
        </section>
        {mutation.error ? (
          <ErrorState
            title="Could not save changes"
            description={describeStationFailure(mutation.error).body}
            variant="compact"
          />
        ) : null}
        <Button
          type="submit"
          disabled={!edited || mutation.isPending}
          variant="primary"
        >
          Save changes
        </Button>
      </form>
      <StandingAgentRoutines scope={scope} agent={agent} />
      <Button onClick={onDelete}>Remove standing agent</Button>
    </aside>
  );
}

function StandingAgentRoutines({
  scope,
  agent,
}: {
  scope: ApiRequestScope;
  agent: StandingAgentRecord;
}) {
  const id = useId();
  const [showForm, setShowForm] = useState(false);
  const [name, setName] = useState('');
  const [cron, setCron] = useState('');
  const [prompt, setPrompt] = useState('');
  const [feedback, setFeedback] =
    useState<StandingAgentRoutineRun['outcome']>();
  const available = agent.home.started && agent.host.kind === 'local';
  const query = useStandingAgentRoutines(scope, agent.id, available);
  const mutation = useStandingAgentMutation<StandingAgentRoutineRun | null>(
    scope,
  );
  const path = `/${agent.id}/routines`;
  return (
    <section className="content-stack">
      <h2>Routines</h2>
      {available ? (
        <>
          {query.isPending ? <SkeletonList /> : null}
          {query.isError ? (
            <ErrorState
              title="Routines unavailable"
              variant="compact"
              action={
                <Button onClick={() => void query.refetch()}>Retry</Button>
              }
            />
          ) : null}
          {query.data?.length === 0 ? <Empty label="Add a routine" /> : null}
          {query.data?.map((routine) => (
            <div
              key={routine.id}
              className="standing-agent-routine content-stack"
            >
              <strong>{routine.name}</strong>
              {routine.cron ? <p>{routine.cron} UTC</p> : null}
              <ActionRow
                overflowLabel={`Routine actions for ${routine.name}`}
                overflow={[
                  {
                    key: 'remove',
                    label: 'Remove',
                    tone: 'danger',
                    disabled: mutation.isPending,
                    onSelect: () => {
                      setFeedback(undefined);
                      mutation.mutate({
                        method: 'POST',
                        path: `${path}/${encodeURIComponent(routine.id)}/delete`,
                      });
                    },
                  },
                ]}
                secondary={
                  <label>
                    <input
                      type="checkbox"
                      checked={routine.enabled}
                      disabled={mutation.isPending}
                      onChange={(event) => {
                        setFeedback(undefined);
                        mutation.mutate({
                          method: 'POST',
                          path: `${path}/${routine.id}/${event.target.checked ? 'enable' : 'disable'}`,
                        });
                      }}
                    />
                    Scheduled
                  </label>
                }
                primary={
                  <Button
                    aria-label={`Run ${routine.name} now`}
                    disabled={mutation.isPending}
                    onClick={() => {
                      setFeedback(undefined);
                      mutation.mutate(
                        { method: 'POST', path: `${path}/${routine.id}/run` },
                        {
                          onSuccess: (receipt) => setFeedback(receipt?.outcome),
                        },
                      );
                    }}
                  >
                    Run now
                  </Button>
                }
              />
            </div>
          ))}
          {feedback === 'completed' ? (
            <p role="status">Routine completed.</p>
          ) : null}
          {feedback === 'indeterminate' ? (
            <p role="status">Check the home chat for the run status.</p>
          ) : null}
          {feedback &&
          feedback !== 'completed' &&
          feedback !== 'indeterminate' ? (
            <ErrorState
              title="Routine did not complete"
              description="Open Automations for the run details."
              variant="compact"
            />
          ) : null}
          {mutation.error ? (
            <ErrorState
              title="Routine request failed"
              description={describeStationFailure(mutation.error).body}
              variant="compact"
            />
          ) : null}
          {showForm ? (
            <form
              className="content-stack"
              onSubmit={(event) => {
                event.preventDefault();
                setFeedback(undefined);
                mutation.mutate(
                  { method: 'POST', path, body: { name, cron, prompt } },
                  {
                    onSuccess: () => {
                      setShowForm(false);
                      setName('');
                      setCron('');
                      setPrompt('');
                    },
                  },
                );
              }}
            >
              <Field label="Routine name" htmlFor={`${id}-name`}>
                <input
                  id={`${id}-name`}
                  required
                  maxLength={100}
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                />
              </Field>
              <Field label="Cron schedule (UTC)" htmlFor={`${id}-cron`}>
                <input
                  id={`${id}-cron`}
                  required
                  maxLength={200}
                  placeholder="0 9 * * 1-5"
                  value={cron}
                  onChange={(event) => setCron(event.target.value)}
                />
              </Field>
              <Field
                label="What should this routine do?"
                htmlFor={`${id}-prompt`}
              >
                <textarea
                  id={`${id}-prompt`}
                  required
                  rows={3}
                  maxLength={12000}
                  value={prompt}
                  onChange={(event) => setPrompt(event.target.value)}
                />
              </Field>
              <ActionRow
                overflowLabel="Routine setup actions"
                secondary={
                  <Button
                    onClick={() => setShowForm(false)}
                    disabled={mutation.isPending}
                  >
                    Cancel
                  </Button>
                }
                primary={
                  <Button
                    type="submit"
                    variant="primary"
                    disabled={mutation.isPending}
                  >
                    Create paused routine
                  </Button>
                }
              />
            </form>
          ) : (
            <Button onClick={() => setShowForm(true)}>Add routine</Button>
          )}
        </>
      ) : (
        <p>
          {agent.host.kind === 'peer'
            ? 'Manage routines on the Station that owns this chat.'
            : 'Start the home chat to add routines.'}
        </p>
      )}
    </section>
  );
}
