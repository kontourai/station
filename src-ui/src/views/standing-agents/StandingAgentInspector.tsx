import {
  ORBIT_PATCHES,
  type StandingAgentInventory,
  type StandingAgentPlacement,
  type StandingAgentRecord,
  type StandingAgentRoutineRun,
} from '@kontourai/station-contracts/standing-agents';
import type { ApiRequestScope } from '@kontourai/station-sdk/client';
import { randomCorrelationId } from '@kontourai/station-shared/random-id';
import { Field, Select } from '@kontourai/ui/react';
import { useId, useLayoutEffect, useRef, useState } from 'react';
import { ActionRow } from '../../components/ActionRow';
import { Button } from '../../components/Button';
import { TrashGlyph } from '../../components/icons/Glyph';
import { PageRow } from '../../components/PageRow';
import { PageSection } from '../../components/PageSection';
import { Empty, ErrorState, SkeletonList } from '../../components/state';
import { cronToHuman } from '../../lib/scheduleSentence';
import { describeStationFailure } from '../../utils/stationFailure';
import { patchVariant } from './OrbitPatch';
import { PatchChoice } from './OrbitSetup';
import { StandingAgentChannels } from './StandingAgentChannels';
import {
  useStandingAgentDetails,
  useStandingAgentMutation,
  useStandingAgentRoutines,
} from './useStandingAgents';

export function StandingAgentInspector({
  scope,
  agent,
  peers,
  supportsPatches,
  onDirty,
  onDelete,
}: {
  scope: ApiRequestScope;
  agent: StandingAgentRecord;
  supportsPatches?: boolean;
  peers: StandingAgentInventory['peers'];
  onDirty(dirty: boolean): void;
  onDelete(): void;
}) {
  const id = useId();
  const [edited, setEdited] =
    useState<
      Pick<StandingAgentRecord, 'name' | 'instructions' | 'memory' | 'patch'>
    >();
  const fields = edited ?? agent;
  const [draftRoutine, setDraftRoutine] = useState(false);
  const focusAfterEdit = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (focusAfterEdit.current) {
      document.getElementById(focusAfterEdit.current)?.focus();
      focusAfterEdit.current = null;
    }
  });
  const mutation = useStandingAgentMutation(scope);
  const hostId = agent.host.kind === 'peer' ? agent.host.stationId : null;
  const hostName = hostId
    ? (peers.find((peer) => peer.id === hostId)?.name ?? hostId)
    : 'This Station';

  const placement = useStandingAgentDetails(
    scope,
    agent.id,
    'placement',
    hostId !== null,
  );

  const edit = (next: Partial<typeof fields>) => {
    const { name, instructions, memory, patch } = fields;
    setEdited({ name, instructions, memory, patch, ...next });
    onDirty(true);
  };

  return (
    <aside
      aria-label="Orbit agent setup"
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
                onDirty(draftRoutine);
              },
            },
          );
        }}
      >
        <section className="content-stack">
          <h2>Instructions</h2>
          {supportsPatches ? (
            <PatchChoice
              patch={
                fields.patch ?? ORBIT_PATCHES[patchVariant(agent)] ?? 'orbit'
              }
              choose={(patch) => edit({ patch })}
            />
          ) : null}
          <Field label="Name" htmlFor={`${id}-name`}>
            <input
              className="editor-input"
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
              className="editor-textarea"
              id={`${id}-instructions`}
              rows={5}
              maxLength={12000}
              value={fields.instructions}
              onChange={(event) => edit({ instructions: event.target.value })}
            />
          </Field>
        </section>
        <section className="content-stack">
          <PageRow
            label="Runs on"
            status={
              <>
                <span>{hostName}</span> · <span>{agent.agentSlug}</span>
              </>
            }
            statusPlacement="label"
          />
          {hostId && placement.isPending ? <SkeletonList /> : null}
          {placement.data?.status === 'peer_authorized' ? (
            <p role="status">Connected to peer</p>
          ) : null}
          {placement.isError ? (
            <ErrorState
              title="Could not check peer Station"
              variant="compact"
              action={
                <Button onClick={() => void placement.refetch()}>Retry</Button>
              }
            />
          ) : null}
        </section>
        <PageSection
          title="Memory"
          className="page-section--embedded"
          description="Background for each routine in the home chat."
          actions={
            <Button
              id={`${id}-add`}
              disabled={fields.memory.length >= 16 || mutation.isPending}
              onClick={() => {
                const noteId = randomCorrelationId();
                focusAfterEdit.current = `${id}-note-${noteId}`;
                edit({ memory: [...fields.memory, { id: noteId, text: '' }] });
              }}
            >
              Add note
            </Button>
          }
        >
          {fields.memory.map((note, index) => (
            <PageRow
              key={note.id}
              className="page-row--control-inline"
              label={
                <label htmlFor={`${id}-note-${note.id}`}>
                  Memory note {index + 1}
                </label>
              }
              control={
                <Button
                  variant="ghost"
                  title="Remove note"
                  aria-label={`Remove memory note ${index + 1}`}
                  disabled={mutation.isPending}
                  onClick={() => {
                    const next =
                      fields.memory[index + 1] ?? fields.memory[index - 1];
                    focusAfterEdit.current = next
                      ? `${id}-note-${next.id}`
                      : `${id}-add`;
                    edit({
                      memory: fields.memory.filter((row) => row.id !== note.id),
                    });
                  }}
                >
                  <TrashGlyph />
                </Button>
              }
            >
              <textarea
                className="editor-textarea"
                id={`${id}-note-${note.id}`}
                required
                disabled={mutation.isPending}
                value={note.text}
                rows={2}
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
            </PageRow>
          ))}
        </PageSection>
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
      <div className="content-stack content-stack--sections">
        <StandingAgentRoutines
          scope={scope}
          agent={agent}
          placement={placement.data}
          onDraft={(value) => {
            setDraftRoutine(value);
            onDirty(value || !!edited);
          }}
        />
        <StandingAgentChannels scope={scope} agent={agent} />
        <Button onClick={onDelete}>Remove from Orbit</Button>
      </div>
    </aside>
  );
}

function StandingAgentRoutines({
  scope,
  agent,
  placement,
  onDraft,
}: {
  onDraft: (value: boolean) => void;
  scope: ApiRequestScope;
  agent: StandingAgentRecord;
  placement?: StandingAgentPlacement;
}) {
  const id = useId();
  const [showForm, setShowForm] = useState(false);
  const [name, setName] = useState('');
  const [cron, setCron] = useState('');
  const [trigger, setTrigger] = useState('schedule');
  const [tokenId, setTokenId] = useState('');
  const [prompt, setPrompt] = useState('');
  const [feedback, setFeedback] =
    useState<StandingAgentRoutineRun['outcome']>();
  const available = agent.home.started && agent.host.kind === 'local';
  const unavailableReason =
    agent.host.kind === 'peer'
      ? placement?.reason
      : 'Start the home chat to add routines.';
  const query = useStandingAgentRoutines(scope, agent.id, available);
  const eventSources = useStandingAgentDetails(
    scope,
    agent.id,
    'event-sources',
    available && showForm,
  );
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
              data-row-menu=""
            >
              <strong>{routine.name}</strong>
              {routine.cron ? (
                <p>
                  {cronToHuman(routine.cron, { timezone: routine.timezone }) ??
                    `${routine.cron} ${routine.timezone ?? 'UTC'}`}
                </p>
              ) : null}
              {routine.eventTrigger ? (
                <dl>
                  <dt>Webhook credential</dt>
                  <dd>{routine.eventTrigger.tokenId}</dd>
                  <dt>Routine ID</dt>
                  <dd>{routine.id}</dd>
                </dl>
              ) : null}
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
                  <label className="orbit-toggle">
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
                    {routine.eventTrigger ? 'Enabled' : 'Scheduled'}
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
              onChange={() => onDraft(true)}
              onSubmit={(event) => {
                event.preventDefault();
                setFeedback(undefined);
                mutation.mutate(
                  {
                    method: 'POST',
                    path,
                    body:
                      trigger === 'webhook'
                        ? {
                            name,
                            prompt,
                            eventTrigger: { kind: 'inbound-webhook', tokenId },
                          }
                        : { name, cron, prompt },
                  },
                  {
                    onSuccess: () => {
                      setShowForm(false);
                      onDraft(false);
                      setName('');
                      setCron('');
                      setTokenId('');
                      setTrigger('schedule');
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
              {eventSources.isError ? (
                <ErrorState
                  title="Webhook sources unavailable"
                  variant="compact"
                  action={
                    <Button onClick={() => void eventSources.refetch()}>
                      Retry
                    </Button>
                  }
                />
              ) : null}
              {eventSources.data?.length ? (
                <Field label="Trigger" htmlFor={`${id}-trigger`}>
                  <Select
                    id={`${id}-trigger`}
                    value={trigger}
                    onChange={(event) => setTrigger(event.target.value)}
                  >
                    <option value="schedule">Schedule</option>
                    <option value="webhook">Signed webhook</option>
                  </Select>
                </Field>
              ) : null}
              {trigger === 'webhook' ? (
                <Field label="Webhook credential" htmlFor={`${id}-token`}>
                  <Select
                    id={`${id}-token`}
                    value={tokenId}
                    required
                    onChange={(event) => setTokenId(event.target.value)}
                  >
                    <option value="">Choose a credential</option>
                    {eventSources.data?.map(({ id, name }) => (
                      <option key={id} value={id}>
                        {name}
                      </option>
                    ))}
                  </Select>
                </Field>
              ) : (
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
              )}

              <Field
                label="What should this routine do?"
                htmlFor={`${id}-prompt`}
              >
                <textarea
                  className="editor-textarea"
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
                    onClick={() => {
                      setShowForm(false);
                      onDraft(false);
                    }}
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
            <Button
              onClick={() => {
                setShowForm(true);
              }}
            >
              Add routine
            </Button>
          )}
        </>
      ) : unavailableReason ? (
        <p>{unavailableReason}</p>
      ) : null}
    </section>
  );
}
