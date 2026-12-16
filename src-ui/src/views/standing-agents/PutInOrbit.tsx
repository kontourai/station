import {
  ORBIT_PATCHES,
  type OrbitPatchId,
  type StandingAgentRecord,
} from '@kontourai/station-contracts/standing-agents';
import type { ApiRequestScope } from '@kontourai/station-sdk/client';
import { randomCorrelationId } from '@kontourai/station-shared/random-id';
import { Field, Select } from '@kontourai/ui/react';
import { useId, useState } from 'react';
import { ActionRow } from '../../components/ActionRow';
import { Button } from '../../components/Button';
import { browserTimeZone } from '../../components/scheduler/scheduleValue';
import { ErrorState } from '../../components/state';
import type { OrbitChatHandoff } from '../../lib/put-in-orbit';
import type { AgentSummary } from '../../types';
import { describeStationFailure } from '../../utils/stationFailure';
import { OrbitPatch } from './OrbitPatch';
import { PatchChoice } from './OrbitSetup';
import {
  nextLocalOccurrence,
  orbitDraftFromChat,
  WEEKDAYS,
  weeklyCron,
  weeklyUtcSchedule,
} from './orbitChatDraft';
import {
  readStandingAgentRoutines,
  useStandingAgentMutation,
} from './useStandingAgents';
import './put-in-orbit.css';

const ROUTINE_NAME = 'Weekly run';
const ROUTINE_PROMPT = 'Do this week’s run of the job in your instructions.';

type Step = 'create' | 'notes' | 'start' | 'schedule';
type Saved = {
  agent?: StandingAgentRecord;
  notes?: true;
  started?: true;
  scheduled?: true;
};

const failureTitle: Record<Step, string> = {
  create: 'Could not put in Orbit',
  notes: 'Saved to Orbit without the notes',
  start: 'Saved to Orbit, but the chat did not start',
  schedule: 'The chat started, but the schedule was not saved',
};

/**
 * Review what a chat proposes for Orbit, then save it. The home chat is new:
 * only the brief and the notes on this form go into it. Each save step is kept
 * when a later one fails, so a retry continues instead of saving twice.
 */
export function PutInOrbit({
  scope,
  handoff,
  templates,
  supportsPatches,
  supportsRoutineTimezone,
  supportsCreateRequestId,
  onDirty,
  onBack,
  onDone,
}: {
  scope: ApiRequestScope;
  handoff: OrbitChatHandoff;
  templates: AgentSummary[];
  supportsPatches?: boolean;
  /** The Station keeps a routine's time zone; older ones run on UTC only. */
  supportsRoutineTimezone?: boolean;
  supportsCreateRequestId?: boolean;
  onDirty(dirty: boolean): void;
  onBack(): void;
  onDone(agent: StandingAgentRecord): void;
}) {
  const id = useId();
  const [noteId] = useState(randomCorrelationId);
  const [createRequestId] = useState(randomCorrelationId);
  const [draft] = useState(() => orbitDraftFromChat(handoff));
  const localTemplates = templates.filter((agent) => !agent.project);
  const chatAgent = localTemplates.find(
    (agent) => agent.slug === handoff.agentSlug,
  );
  const [name, setName] = useState(draft.name);
  const [brief, setBrief] = useState(draft.brief);
  const [includeNotes, setIncludeNotes] = useState(Boolean(draft.notes));
  const [notes, setNotes] = useState(draft.notes);
  const [agentSlug, setAgentSlug] = useState<string>(
    chatAgent?.slug ??
      localTemplates.find((agent) => agent.slug === 'station')?.slug ??
      localTemplates[0]?.slug ??
      'station',
  );
  const [patch, setPatch] = useState<OrbitPatchId>('orbit');
  const [weekly, setWeekly] = useState(false);
  const [day, setDay] = useState(1);
  const [time, setTime] = useState('09:00');
  const [saved, setSaved] = useState<Saved>({});
  const [failure, setFailure] = useState<{ step: Step; message: string }>();
  const [pending, setPending] = useState(false);
  const mutation = useStandingAgentMutation<StandingAgentRecord | null>(scope);

  const agentName =
    localTemplates.find((agent) => agent.slug === agentSlug)?.name ?? agentSlug;
  const zone = supportsRoutineTimezone ? browserTimeZone() : undefined;
  const localCron = weeklyCron(day, time);
  const next = nextLocalOccurrence(day, time);
  const utc = next
    ? weeklyUtcSchedule(day, time, next.getTimezoneOffset())
    : undefined;
  const schedule = !weekly
    ? undefined
    : zone && localCron
      ? { cron: localCron, timezone: zone }
      : utc
        ? { cron: utc.cron }
        : undefined;
  const willStart = weekly && !saved.started;

  const save = async () => {
    setPending(true);
    setFailure(undefined);
    let step: Step = 'create';
    let done = saved;
    const keep = (part: Saved) => {
      done = { ...done, ...part };
      setSaved(done);
    };
    try {
      let agent = done.agent;
      if (!agent) {
        const created = await mutation.mutateAsync({
          method: 'POST',
          body: {
            ...(supportsCreateRequestId ? { createRequestId } : {}),
            name: name.trim(),
            instructions: brief.trim(),
            agentSlug,
            host: { kind: 'local' },
            ...(supportsPatches ? { patch } : {}),
          },
        });
        if (!created) throw new Error('The Station did not return the agent.');
        agent = created;
        keep({ agent });
      }
      const path = `/${encodeURIComponent(agent.id)}`;
      step = 'notes';
      if (includeNotes && notes.trim() && !done.notes) {
        await mutation.mutateAsync({
          method: 'PATCH',
          path,
          body: { memory: [{ id: noteId, text: notes.trim() }] },
        });
        keep({ notes: true });
      }
      if (schedule) {
        step = 'start';
        if (!done.started) {
          agent =
            (await mutation.mutateAsync({
              method: 'POST',
              path: `${path}/start`,
            })) ?? agent;
          keep({ agent, started: true });
        }
        step = 'schedule';
        if (!done.scheduled) {
          // A lost response must not leave two weekly routines behind.
          const existing = await readStandingAgentRoutines(scope, agent.id);
          if (
            !existing.some(
              (routine) =>
                routine.name === ROUTINE_NAME &&
                routine.cron === schedule.cron &&
                (routine.timezone ?? 'UTC') === (zone ?? 'UTC'),
            )
          )
            await mutation.mutateAsync({
              method: 'POST',
              path: `${path}/routines`,
              body: {
                name: ROUTINE_NAME,
                prompt: ROUTINE_PROMPT,
                ...schedule,
              },
            });
          keep({ scheduled: true });
        }
      }
      onDone(agent);
    } catch (error) {
      setFailure({ step, message: describeStationFailure(error).body });
    } finally {
      setPending(false);
    }
  };

  return (
    <section
      className="standing-agent-panel standing-agent-setup"
      aria-label="Put in Orbit"
    >
      <form
        className="orbit-form content-stack"
        aria-label="Review setup"
        onChange={() => onDirty(true)}
        onSubmit={(event) => {
          event.preventDefault();
          if (!pending && name.trim() && brief.trim() && (!weekly || schedule))
            void save();
        }}
      >
        <div className="orbit-identity content-stack">
          <div className="orbit-preview">
            {supportsPatches ? (
              <OrbitPatch
                name={name || 'Orbit'}
                variant={ORBIT_PATCHES.indexOf(patch)}
              />
            ) : null}
            <div className="content-stack">
              <h2>Put in Orbit</h2>
              <p>Review the brief and notes copied from your messages.</p>
            </div>
          </div>
          {supportsPatches && !saved.agent ? (
            <PatchChoice
              patch={patch}
              choose={(choice) => {
                onDirty(true);
                setPatch(choice);
              }}
            />
          ) : null}
        </div>
        <div className="content-stack">
          <Field label="Name" htmlFor={`${id}-name`}>
            <input
              id={`${id}-name`}
              required
              maxLength={100}
              disabled={pending || Boolean(saved.agent)}
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
          </Field>
          <Field label="What to do each time" htmlFor={`${id}-brief`}>
            <textarea
              id={`${id}-brief`}
              required
              rows={4}
              maxLength={12000}
              disabled={pending || Boolean(saved.agent)}
              value={brief}
              onChange={(event) => setBrief(event.target.value)}
            />
          </Field>
          <Field label="Agent" htmlFor={`${id}-agent`}>
            <Select
              id={`${id}-agent`}
              value={agentSlug}
              disabled={pending || Boolean(saved.agent)}
              onChange={(event) => setAgentSlug(event.target.value)}
            >
              {localTemplates.length === 0 ? (
                <option value="station">Station</option>
              ) : null}
              {localTemplates.map((agent) => (
                <option key={agent.slug} value={agent.slug}>
                  {agent.name}
                </option>
              ))}
            </Select>
          </Field>
          <p>
            <strong>{agentName}</strong> provides the tools and model.{' '}
            <strong>Orbit</strong> keeps this job’s instructions, notes and chat
            together.
          </p>
          {handoff.agentSlug && !chatAgent && !saved.agent ? (
            <p role="status">
              This chat’s Agent can’t be used here. Pick another.
            </p>
          ) : null}
          <label className="orbit-toggle">
            <input
              type="checkbox"
              checked={includeNotes}
              disabled={pending || Boolean(saved.notes)}
              onChange={(event) => setIncludeNotes(event.target.checked)}
            />
            Include notes from the chat
          </label>
          {includeNotes ? (
            <Field label="Notes you can change" htmlFor={`${id}-notes`}>
              <textarea
                id={`${id}-notes`}
                rows={3}
                maxLength={8000}
                disabled={pending || Boolean(saved.notes)}
                value={notes}
                onChange={(event) => setNotes(event.target.value)}
              />
            </Field>
          ) : null}
          <p>
            Messages, files and approvals stay in the original chat. The new
            chat starts with Ask first.
          </p>
          <label className="orbit-toggle">
            <input
              type="checkbox"
              checked={weekly}
              disabled={pending || Boolean(saved.scheduled)}
              onChange={(event) => setWeekly(event.target.checked)}
            />
            Repeat weekly
          </label>
          {weekly ? (
            <>
              <div className="orbit-pair">
                <Field label="Day" htmlFor={`${id}-day`}>
                  <Select
                    id={`${id}-day`}
                    value={String(day)}
                    disabled={pending || Boolean(saved.scheduled)}
                    onChange={(event) => setDay(Number(event.target.value))}
                  >
                    {WEEKDAYS.map((label, index) => (
                      <option key={label} value={index}>
                        {label}
                      </option>
                    ))}
                  </Select>
                </Field>
                <Field label="Time on this device" htmlFor={`${id}-time`}>
                  <input
                    id={`${id}-time`}
                    type="time"
                    required
                    disabled={pending || Boolean(saved.scheduled)}
                    value={time}
                    onChange={(event) => setTime(event.target.value)}
                  />
                </Field>
              </div>
              {zone ? (
                <p>Runs in {zone} time.</p>
              ) : utc ? (
                <p>
                  Saved as {WEEKDAYS[utc.day]} {utc.time} UTC. Your local time
                  shifts when clocks change.
                </p>
              ) : null}
              <p role="status">
                {willStart
                  ? 'Starting the home chat can use model credits. The schedule stays paused.'
                  : 'The home chat has started. The schedule stays paused.'}
              </p>
            </>
          ) : null}
          {failure ? (
            <ErrorState
              title={failureTitle[failure.step]}
              description={failure.message}
              variant="compact"
            />
          ) : null}
          <ActionRow
            overflowLabel="Setup actions"
            secondary={
              saved.agent ? (
                <Button
                  disabled={pending}
                  onClick={() => saved.agent && onDone(saved.agent)}
                >
                  Open in Orbit
                </Button>
              ) : (
                <Button disabled={pending} onClick={onBack}>
                  Back to chat
                </Button>
              )
            }
            primary={
              <Button
                type="submit"
                variant="primary"
                disabled={
                  pending ||
                  !name.trim() ||
                  !brief.trim() ||
                  (weekly && !schedule)
                }
              >
                {saved.agent
                  ? 'Try again'
                  : willStart
                    ? 'Start chat and save paused'
                    : weekly
                      ? 'Save paused'
                      : 'Save to Orbit'}
              </Button>
            }
          />
          {!weekly && !saved.agent ? <p>Nothing runs yet.</p> : null}
        </div>
      </form>
    </section>
  );
}
