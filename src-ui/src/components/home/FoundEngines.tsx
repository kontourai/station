import {
  useConnectAndMaterializeEngineMutation,
  useEngineConnectionsQuery,
} from '@kontourai/station-sdk';
import {
  useEngineAccountsQuery,
  useEngineAccountUsageQuery,
} from '@kontourai/station-sdk/engine-accounts';
import { Fragment, useRef, useState } from 'react';
import { useAgents } from '../../contexts/AgentsContext';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { useConfig } from '../../contexts/ConfigContext';
import { useDevicePresentation } from '../../hooks/useDevicePresentation';
import { useSystemStatus } from '../../hooks/useSystemStatus';
import { describeStationFailure } from '../../utils/stationFailure';
import { Button } from '../Button';
import { Dialog } from '../Dialog';
import { EngineSignInPanel } from '../engine-sign-in/EngineSignInPanel';
import { AgentIcon } from '../icons/AgentIcon';
import {
  NewChatDefaultChooser,
  NewChatDefaultWords,
  useNewChatDefaultChoices,
  useNewChatDefaultSentence,
} from '../NewChatDefaultChooser';
import { StatusPill } from '../StatusPill';
import { ErrorState, SkeletonList } from '../state';
import {
  buildFoundEngines,
  type FoundEngine,
  foundEnginesLede,
  weeklyAllowanceLeft,
} from './found-engines';
import './FoundEngines.css';

/** What Station found, read once for the lede and the list beside it. */
export function useFoundEngines(enabled = true) {
  const connections = useEngineConnectionsQuery({ enabled });
  const { data: status } = useSystemStatus();
  const presentation = useDevicePresentation();
  const hostName = presentation?.hostName || 'this computer';
  const rows = connections.data
    ? buildFoundEngines({
        connections: connections.data,
        detected: status?.externalEngines ?? [],
      })
    : [];
  return {
    rows,
    hostName,
    loading: connections.isLoading,
    error: connections.isError,
    refetch: () => void connections.refetch(),
    lede: foundEnginesLede(rows, hostName),
  };
}

/**
 * The share of the week's allowance left, for the two engines that report one.
 * The provider-reported allowance needs credential-management access, so a
 * viewer without it, or a provider that reports no weekly window, shows no
 * number rather than a guess.
 */
function AllowanceLeft({
  row,
  scope,
}: {
  row: FoundEngine;
  scope: NonNullable<ReturnType<typeof useHostRequestAuthorityScope>>;
}) {
  const accounts = useEngineAccountsQuery(row.id, scope, true);
  const usage = useEngineAccountUsageQuery(
    row.id,
    accounts.data?.activeProfileRef ?? null,
    scope,
    accounts.isSuccess,
  );
  const left =
    usage.data?.status === 'ok'
      ? weeklyAllowanceLeft(usage.data.windows)
      : undefined;
  // The allowance is read with the subscription sign-in credential (an API
  // key cannot answer it), so a successful read is what names the subscription.
  return left === undefined ? null : (
    <p className="home-found__detail">
      Signed in with your {row.subscription} subscription · {left}% of this week
      left
    </p>
  );
}

function FoundEngineRow({
  row,
  hostName,
  isDefault,
  onSignIn,
  onAdd,
  adding,
}: {
  row: FoundEngine;
  hostName: string;
  isDefault: boolean;
  onSignIn: () => void;
  onAdd: () => void;
  adding: boolean;
}) {
  const scope = useHostRequestAuthorityScope();
  return (
    <li className="home-found__row" data-step={row.step}>
      <span className="home-found__icon" aria-hidden="true">
        <AgentIcon agent={{ name: row.name, slug: row.id }} size={24} />
      </span>
      <div className="home-found__main">
        <div className="home-found__title">
          <strong>{row.name}</strong>
          {isDefault && (
            <span className="home-found__tag">Default for new chats</span>
          )}
        </div>
        {row.step === 'signed-in' && row.allowanceEngine && scope ? (
          <AllowanceLeft row={row} scope={scope} />
        ) : row.detail ? (
          <p className="home-found__detail">{row.detail}</p>
        ) : null}
        {row.signInCommand && (
          <p className="home-found__detail">
            To sign in, run <code>{row.signInCommand}</code> on {hostName}.
          </p>
        )}
      </div>
      <div className="home-found__state">
        {row.step === 'signed-in' && (
          <StatusPill tone="positive">Signed in</StatusPill>
        )}
        {row.step === 'sign-in-not-checked' && (
          <StatusPill tone="neutral">Sign-in not checked</StatusPill>
        )}
        {row.step === 'off' && <StatusPill tone="neutral">Off</StatusPill>}
        {row.step === 'sign-in-needed' && row.signInSheet && (
          <Button
            size="sm"
            onClick={onSignIn}
            aria-label={`Sign in to ${row.name}`}
          >
            Sign in
          </Button>
        )}
        {row.step === 'add' && (
          <Button
            size="sm"
            onClick={onAdd}
            pending={adding}
            aria-label={`Add ${row.name}`}
          >
            Add
          </Button>
        )}
      </div>
    </li>
  );
}

/**
 * What Station found on the computer, with the one step each row needs, and
 * three plain ways on. It replaces the setup wizard, the launcher card and the
 * tour: nothing found is configured until the person adds it.
 */
export function FoundEngines({
  found,
  onAddProject,
  onConnectElse,
}: {
  found: ReturnType<typeof useFoundEngines>;
  onAddProject: () => void;
  onConnectElse: () => void;
}) {
  const config = useConfig();
  const agents = useAgents();
  const add = useConnectAndMaterializeEngineMutation();
  const [signingIn, setSigningIn] = useState<FoundEngine | null>(null);
  const [addingId, setAddingId] = useState<string | null>(null);
  const [addError, setAddError] = useState<string | null>(null);
  const choice = useNewChatDefaultChoices();
  const [changingDefault, setChangingDefault] = useState(false);
  const sentence = useNewChatDefaultSentence();
  const changeDefault = useRef<HTMLButtonElement>(null);
  const defaultConnectionId = agents.find(
    (agent) => agent.slug === config?.newChatDefault?.agent,
  )?.execution?.agentConnectionId;

  const { rows } = found;
  // The tag marks the default on its found-engine row. A default with no such
  // row (Station's own engine, or an Agent on a connection Station did not
  // find) has nowhere to carry it, so Home says it under the links instead.
  // The list is on screen only when it is neither loading nor failed (a failed
  // refresh hides cached rows too), so only then can a row carry the tag.
  const listShown = !found.loading && !found.error && rows.length > 0;
  const defaultHasRow =
    listShown &&
    rows.some((row) => row.step !== 'add' && row.id === defaultConnectionId);
  // The sentence waits for the list to settle: while it loads, the row is not
  // there to carry the tag yet, and when it fails Station does not know
  // whether the default can start, so it says nothing it cannot back.
  const sayDefault =
    !found.loading && !found.error && !defaultHasRow && sentence !== null;
  // The plain ways on, in order. "Change default" is offered by the same rule
  // as Customize's "Change": a default is stored and something can be chosen.
  const links = [
    ...(choice.canChange
      ? [
          {
            label: 'Change default',
            onSelect: () => setChangingDefault((open) => !open),
            expanded: changingDefault,
          },
        ]
      : []),
    { label: 'Add a project', onSelect: onAddProject },
    { label: 'Connect something else', onSelect: onConnectElse },
  ];
  return (
    <section
      className="home-found"
      aria-label="What Station found"
      data-testid="home-found-engines"
    >
      {found.loading ? (
        <div className="home-found__list">
          <SkeletonList count={2} label="Looking for coding engines" />
        </div>
      ) : found.error ? (
        <ErrorState
          variant="compact"
          title="Station could not look for engines"
          description="Try again, or open Customize."
          action={<Button onClick={found.refetch}>Retry</Button>}
        />
      ) : listShown ? (
        <ul className="home-found__list">
          {rows.map((row) => (
            <FoundEngineRow
              key={`${row.step === 'add' ? 'add' : 'connection'}:${row.id}`}
              row={row}
              hostName={found.hostName}
              isDefault={row.step !== 'add' && row.id === defaultConnectionId}
              onSignIn={() => setSigningIn(row)}
              adding={addingId === row.id}
              onAdd={() => {
                if (!row.registryEntryId || addingId) return;
                setAddingId(row.id);
                setAddError(null);
                add.mutate(row.registryEntryId, {
                  onSuccess: () => found.refetch(),
                  onError: (error) =>
                    setAddError(
                      `${row.name} could not be added. ${describeStationFailure(error).body}`,
                    ),
                  onSettled: () => setAddingId(null),
                });
              }}
            />
          ))}
        </ul>
      ) : null}
      {addError && <ErrorState variant="compact" title={addError} />}
      <nav className="home-found__links" aria-label="Next steps">
        {links.map((link, index) => (
          <Fragment key={link.label}>
            {index > 0 && (
              <span className="home-found__dot" aria-hidden="true">
                ·
              </span>
            )}
            <Button
              variant="link"
              onClick={link.onSelect}
              {...('expanded' in link
                ? { 'aria-expanded': link.expanded, ref: changeDefault }
                : {})}
            >
              {link.label}
            </Button>
          </Fragment>
        ))}
      </nav>
      {sayDefault && (
        <p className="home-found__default" data-testid="home-found-default">
          <NewChatDefaultWords segments={sentence} />
        </p>
      )}
      {changingDefault && choice.canChange && (
        <div className="home-found__chooser">
          <NewChatDefaultChooser
            onClose={() => {
              setChangingDefault(false);
              // Closing must not drop focus to the page: it goes back to the link.
              changeDefault.current?.focus();
            }}
          />
        </div>
      )}
      {signingIn && (
        <Dialog
          title={`Sign in to ${signingIn.name}`}
          closeLabel={`Close sign in to ${signingIn.name}`}
          onClose={() => setSigningIn(null)}
        >
          <EngineSignInPanel
            connectionId={signingIn.id}
            onSignedIn={() => {
              found.refetch();
              setSigningIn(null);
            }}
          />
        </Dialog>
      )}
    </section>
  );
}
