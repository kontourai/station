import type {
  AgentStewardshipAction,
  AgentStewardshipEvent,
  AgentStewardshipResult,
  AgentStewardshipView,
} from '@kontourai/station-contracts/agent-stewardship';
import {
  changeAgentStewardship,
  type ToolLibraryClient,
} from '@kontourai/station-sdk/tool-library';
import { Field, Select } from '@kontourai/ui/react';
import { useId, useState } from 'react';
import { describeStationFailure } from '../../utils/stationFailure';
import { ActionRow } from '../ActionRow';
import { Button } from '../Button';
import { ConfirmModal } from '../modals/ConfirmModal';

const eventText: Record<
  AgentStewardshipEvent['kind'],
  (event: AgentStewardshipEvent) => string
> = {
  claim: ({ by }) => `${by} became maintainer`,
  offer: ({ by, to }) => `${by} offered it to ${to}`,
  accept: ({ by }) => `${by} accepted and became maintainer`,
  decline: ({ by }) => `${by} declined`,
  cancel: ({ by }) => `${by} withdrew the offer`,
  suspend: ({ by }) => `${by} suspended it`,
  resume: ({ by }) => `${by} resumed it`,
  'maintainer-left': () => 'The maintainer lost Project access',
};

function stopText(stop: AgentStewardshipResult['stop']): string {
  if (!stop?.interrupted) return 'Suspended. Nothing was running.';
  return stop.stillRunning
    ? `Suspended. ${stop.stillRunning} still stopping.`
    : `Suspended. Stopped ${stop.interrupted} running ${stop.interrupted === 1 ? 'chat' : 'chats'}.`;
}

/** Shows only what the Station says this person may do, and nothing else. */
export function AgentStewardshipControls({
  client,
  projectSlug,
  identity,
  name,
  view,
  refresh,
}: {
  client: ToolLibraryClient;
  projectSlug: string;
  identity: { principalId: string; projectId: string };
  name: string;
  view: AgentStewardshipView;
  refresh(): Promise<unknown>;
}) {
  const id = useId();
  const [to, setTo] = useState('');
  const [busy, setBusy] = useState<AgentStewardshipAction>();
  const [notice, setNotice] = useState('');
  const [confirming, setConfirming] = useState(false);
  const may = new Set(view.may);

  async function run(action: AgentStewardshipAction) {
    setBusy(action);
    setNotice('');
    try {
      const result = await changeAgentStewardship(
        client,
        projectSlug,
        view.agentId,
        {
          action,
          projectId: identity.projectId,
          expectedActor: identity.principalId,
          expectedRevision: view.revision,
          ...(action === 'offer' ? { to } : {}),
        },
      );
      if (action === 'suspend') setNotice(stopText(result?.stop));
      if (action === 'offer') setTo('');
    } catch (error) {
      setNotice(describeStationFailure(error).body);
    } finally {
      // A refusal usually means someone else changed it. Show what is true.
      await refresh();
      setBusy(undefined);
      setConfirming(false);
    }
  }
  const button = (
    action: AgentStewardshipAction,
    label: string,
    primary = false,
  ) => (
    <Button
      variant={primary ? 'primary' : 'secondary'}
      pending={busy === action}
      disabled={!!busy}
      onClick={() => void run(action)}
    >
      {label}
    </Button>
  );

  return (
    <div className="content-stack agent-stewardship">
      {notice && <p role="status">{notice}</p>}
      {may.has('accept') || may.has('decline') ? (
        <>
          <p>{view.offer?.by.display} asked you to maintain this agent.</p>
          <ActionRow
            overflowLabel="More answers"
            primary={may.has('accept') && button('accept', 'Accept', true)}
            secondary={button('decline', 'Decline')}
          />
        </>
      ) : view.offer ? (
        <>
          <p>Waiting for {view.offer.to.display} to accept.</p>
          {may.has('cancel') && button('cancel', 'Withdraw offer')}
        </>
      ) : null}
      {may.has('claim') &&
        !may.has('accept') &&
        button('claim', 'Maintain it myself')}
      {may.has('offer') && !view.offer && !!view.candidates?.length && (
        <Field label="Hand over to" htmlFor={`${id}-to`}>
          <div className="agent-stewardship__offer">
            <Select
              id={`${id}-to`}
              value={to}
              disabled={!!busy}
              onChange={(event) => setTo(event.target.value)}
            >
              <option value="">Choose a person</option>
              {view.candidates.map((person) => (
                <option key={person.principalId} value={person.principalId}>
                  {person.display}
                </option>
              ))}
            </Select>
            <Button
              pending={busy === 'offer'}
              disabled={!!busy || !to}
              onClick={() => void run('offer')}
            >
              Offer
            </Button>
          </div>
        </Field>
      )}
      {may.has('resume') && button('resume', 'Resume agent', true)}
      {may.has('suspend') && (
        <Button
          variant="danger"
          disabled={!!busy}
          onClick={() => setConfirming(true)}
        >
          Suspend…
        </Button>
      )}
      {view.history.length > 0 && (
        <details>
          <summary>History</summary>
          <ol className="agent-stewardship__history">
            {[...view.history].reverse().map((event, index) => (
              <li key={`${event.at}:${view.history.length - index}`}>
                {eventText[event.kind](event)}
                <time dateTime={event.at}>
                  {new Date(event.at).toLocaleString([], {
                    dateStyle: 'medium',
                    timeStyle: 'short',
                  })}
                </time>
              </li>
            ))}
          </ol>
        </details>
      )}
      <ConfirmModal
        isOpen={confirming}
        title={`Suspend ${name}?`}
        message="Stops its running chats and refuses new work until someone resumes it."
        confirmLabel="Suspend"
        variant="danger"
        pending={busy === 'suspend'}
        onConfirm={() => void run('suspend')}
        onCancel={() => setConfirming(false)}
      />
    </div>
  );
}
