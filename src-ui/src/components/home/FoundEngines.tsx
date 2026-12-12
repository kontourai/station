import {
  useConnectAndMaterializeEngineMutation,
  useEngineConnectionsQuery,
} from '@kontourai/station-sdk';
import {
  useEngineAccountsQuery,
  useEngineAccountUsageQuery,
} from '@kontourai/station-sdk/engine-accounts';
import { Fragment, useRef, useState } from 'react';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { useDevicePresentation } from '../../hooks/useDevicePresentation';
import { useNewChatDefaultEngineId } from '../../hooks/useNewChatDefaultEngineId';
import {
  type EngineRecheck,
  useEngineRecheck,
  useSystemStatus,
} from '../../hooks/useSystemStatus';
import { describeEngineSetupFailure } from '../../utils/stationFailure';
import { Button } from '../Button';
import { hostLabel } from '../host-action/host-action-copy';
import { AgentIcon } from '../icons/AgentIcon';
import {
  NewChatDefaultChooser,
  NewChatDefaultWords,
  useNewChatDefaultChoices,
  useNewChatDefaultSentence,
} from '../NewChatDefaultChooser';
import { StatusChip } from '../StatusChip';
import { ErrorState, SkeletonList } from '../state';
import { Tag } from '../Tag';
import { installedButNoneSignedIn } from './first-run-sign-in';
import { useFirstRunStart } from './first-run-start';
import {
  buildFoundEngines,
  type FoundEngine,
  foundEnginesLede,
  weeklyAllowanceLeft,
} from './found-engines';
import './FoundEngines.css';
import './HomeSlotNarrow.css';

/** What Station found, read once for the lede and the list beside it. */
export function useFoundEngines(enabled = true, canStart = false) {
  const connections = useEngineConnectionsQuery({ enabled });
  const systemStatus = useSystemStatus();
  const recheckEngines = useEngineRecheck();
  const status = systemStatus.data;
  const checkingAvailability =
    connections.isLoading ||
    (systemStatus.isFetching && !systemStatus.isFetchedAfterMount);
  const presentation = useDevicePresentation();
  const hostName = hostLabel(presentation);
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
    checkingAvailability,
    error: connections.isError,
    // Nothing is installed only when both reads answered: the connections are
    // what Station already added, and the status is where an engine that is
    // installed but not yet added shows up. Either one missing would read an
    // engine that is there as an engine that is not.
    nothingInstalled:
      enabled &&
      !checkingAvailability &&
      connections.isSuccess &&
      systemStatus.isSuccess &&
      rows.length === 0,
    refetch: () => void connections.refetch(),
    /**
     * Look for the programs again, then read the connections once more. What
     * the look saw comes back from the look itself, and is what the status shows
     * from then on: the host keeps its own last look for up to a minute, so
     * reading the status again right after an install could still say the
     * engine is missing. A look that saw nothing says so (`observed: false`),
     * and the caller does not take that for an engine that is not there.
     */
    recheck: async (): Promise<EngineRecheck> => {
      const seen = await recheckEngines();
      await connections.refetch();
      return seen;
    },
    lede: foundEnginesLede(rows, hostName, canStart),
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
  isDefault,
  onSignIn,
  onUse,
  onAdd,
  adding,
}: {
  row: FoundEngine;
  isDefault: boolean;
  onSignIn: () => void;
  /** Start with this engine though Station cannot check its sign-in; absent when something verified runs. */
  onUse?: () => void;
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
          {isDefault && <Tag>Default for new chats</Tag>}
        </div>
        {row.step === 'signed-in' && row.allowanceEngine && scope ? (
          <AllowanceLeft row={row} scope={scope} />
        ) : row.detail ? (
          <p className="home-found__detail">{row.detail}</p>
        ) : null}
      </div>
      <div className="home-found__state">
        {row.step === 'signed-in' && (
          <StatusChip tone="positive">Signed in</StatusChip>
        )}
        {row.step === 'sign-in-not-checked' &&
          (onUse ? (
            <Button
              size="sm"
              variant="ghost"
              onClick={onUse}
              aria-label={`Use ${row.name}`}
            >
              Use {row.name}
            </Button>
          ) : (
            <StatusChip tone="neutral">Sign-in not checked</StatusChip>
          ))}
        {row.step === 'off' && <StatusChip tone="neutral">Off</StatusChip>}
        {row.step === 'sign-in-needed' && row.signIn && (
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
  onSetUpEngine,
  nothingInstalled,
}: {
  found: ReturnType<typeof useFoundEngines>;
  onAddProject: () => void;
  onConnectElse: () => void;
  /** Open the engine page's Add flow for a built-in engine Station found but has not added. */
  onSetUpEngine: (connectionId: string) => void;
  /**
   * Nothing is installed and the engine cards above ask for a choice: the links
   * are the two ways out of that choice, not the usual three.
   */
  nothingInstalled?: {
    onCheckAgain: () => void;
    checking: boolean;
    /** The last look could not be made: it says so, and the link tries again. */
    failed: boolean;
  };
}) {
  const add = useConnectAndMaterializeEngineMutation();
  const firstRun = useFirstRunStart();
  const [addingId, setAddingId] = useState<string | null>(null);
  const [addError, setAddError] = useState<string | null>(null);
  const choice = useNewChatDefaultChoices();
  const [changingDefault, setChangingDefault] = useState(false);
  const sentence = useNewChatDefaultSentence();
  const changeDefault = useRef<HTMLButtonElement>(null);
  const defaultConnectionId = useNewChatDefaultEngineId();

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
    !nothingInstalled &&
    !found.loading &&
    !found.error &&
    !defaultHasRow &&
    sentence !== null;
  // The plain ways on, in order. "Change default" is offered by the same rule
  // as Customize's "Change": a default is stored and something can be chosen.
  const links = nothingInstalled
    ? [
        {
          label: nothingInstalled.checking
            ? 'Checking…'
            : 'Already installed one? Check again',
          onSelect: nothingInstalled.onCheckAgain,
          disabled: nothingInstalled.checking,
        },
        { label: 'See every engine Station supports', onSelect: onConnectElse },
      ]
    : [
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
          title="Station couldn't look for engines"
          description="Try again, or open Customize."
          action={<Button onClick={found.refetch}>Retry</Button>}
        />
      ) : listShown ? (
        <ul className="home-found__list">
          {rows.map((row) => (
            <FoundEngineRow
              key={`${row.step === 'add' ? 'add' : 'connection'}:${row.id}`}
              row={row}
              isDefault={row.step !== 'add' && row.id === defaultConnectionId}
              onSignIn={() => firstRun?.signIn(row)}
              // With nothing verified signed in, an engine Station cannot check
              // is offered as a way to start; otherwise the pill says so.
              onUse={
                firstRun && installedButNoneSignedIn(rows)
                  ? () => firstRun.chooseEngine(row)
                  : undefined
              }
              adding={addingId === row.id}
              onAdd={() => {
                if (row.addOnEnginePage) return onSetUpEngine(row.id);
                if (!row.registryEntryId || addingId) return;
                setAddingId(row.id);
                setAddError(null);
                add.mutate(row.registryEntryId, {
                  onSuccess: () => found.refetch(),
                  onError: (error) =>
                    setAddError(
                      `${row.name} couldn't be added. ${describeEngineSetupFailure(error, found.hostName)}`,
                    ),
                  onSettled: () => setAddingId(null),
                });
              }}
            />
          ))}
        </ul>
      ) : null}
      {addError && <ErrorState variant="compact" title={addError} />}
      {nothingInstalled?.failed && !nothingInstalled.checking ? (
        <p className="home-found__detail home-found__note" role="status">
          Station couldn’t check for engines on {found.hostName}.
        </p>
      ) : null}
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
              disabled={'disabled' in link ? link.disabled : undefined}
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
            onClose={() => setChangingDefault(false)}
            restoreFocusTo={changeDefault}
          />
        </div>
      )}
    </section>
  );
}
