import {
  useConnectAndMaterializeEngineMutation,
  useEngineConnectionsQuery,
} from '@kontourai/station-sdk';
import {
  useEngineAccountsQuery,
  useEngineAccountUsageQuery,
} from '@kontourai/station-sdk/engine-accounts';
import { useRef, useState } from 'react';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { useDevicePresentation } from '../../hooks/useDevicePresentation';
import { useNewChatDefaultEngineId } from '../../hooks/useNewChatDefaultEngineId';
import {
  type EngineRecheck,
  useEngineRecheck,
  useSystemStatus,
} from '../../hooks/useSystemStatus';
import { useLocale } from '../../i18n/LocaleContext';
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
  const locale = useLocale();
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
    lede: foundEnginesLede(rows, hostName, canStart, locale),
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
  const locale = useLocale();
  const scope = useHostRequestAuthorityScope();
  return (
    <li className="home-found__row" data-step={row.step}>
      <span className="home-found__icon" aria-hidden="true">
        <AgentIcon
          agent={{ name: row.name, slug: row.id }}
          size={24}
          markAfterHomePaint
        />
      </span>
      <div className="home-found__main">
        <div className="home-found__title">
          <strong dir="auto">{row.name}</strong>
          {isDefault && <Tag>{locale.ui('Default for new chats')}</Tag>}
        </div>
        {row.step === 'signed-in' && row.allowanceEngine && scope ? (
          <AllowanceLeft row={row} scope={scope} />
        ) : row.detail ? (
          <p className="home-found__detail" dir="auto">
            {row.step === 'add' ||
            row.step === 'ready' ||
            row.step === 'sign-in-needed'
              ? locale.builtIn(row.detail)
              : row.detail}
          </p>
        ) : null}
      </div>
      <div className="home-found__state">
        {row.step === 'signed-in' && (
          <StatusChip tone="positive">{locale.ui('Signed in')}</StatusChip>
        )}
        {row.step === 'sign-in-not-checked' &&
          (onUse ? (
            <Button
              size="sm"
              variant="ghost"
              onClick={onUse}
              aria-label={locale.message('engine.use', { name: row.name })}
            >
              {locale.message('engine.use', { name: row.name })}
            </Button>
          ) : (
            <StatusChip tone="neutral">
              {locale.ui('Sign-in not checked')}
            </StatusChip>
          ))}
        {row.step === 'off' && (
          <StatusChip tone="neutral">{locale.ui('Off')}</StatusChip>
        )}
        {row.step === 'sign-in-needed' && row.signIn && (
          <Button
            {...locale.textProps}
            size="sm"
            onClick={onSignIn}
            aria-label={locale.message('engine.signIn', { name: row.name })}
          >
            {locale.ui('Sign in')}
          </Button>
        )}
        {row.step === 'add' && (
          <Button
            {...locale.textProps}
            size="sm"
            onClick={onAdd}
            pending={adding}
            aria-label={locale.message('engine.add', { name: row.name })}
          >
            {locale.ui('Add')}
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
  const locale = useLocale();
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
  const isDefault = (row: FoundEngine) =>
    row.step !== 'add' && row.id === defaultConnectionId;
  const offerUse = firstRun && installedButNoneSignedIn(rows);
  // Explain a default without a row only after discovery succeeds. A failed
  // refresh hides cached rows and cannot confirm the default is available.
  const sayDefault =
    !nothingInstalled &&
    !found.loading &&
    !found.error &&
    sentence !== null &&
    !rows.some(isDefault);
  const canChange = !nothingInstalled && choice.canChange;
  return (
    <section
      {...locale.textProps}
      className="home-found"
      aria-label={locale.ui('What Station found')}
      data-testid="home-found-engines"
    >
      {found.loading ? (
        <div className="home-found__list">
          <SkeletonList
            count={2}
            label={locale.ui('Looking for coding engines')}
          />
        </div>
      ) : found.error ? (
        <ErrorState
          variant="compact"
          title={locale.ui("Station couldn't look for engines")}
          description={locale.ui('Try again, or open Customize.')}
          action={
            <Button {...locale.textProps} onClick={found.refetch}>
              {locale.ui('Retry')}
            </Button>
          }
        />
      ) : rows.length ? (
        <ul className="home-found__list">
          {rows.map((row) => (
            <FoundEngineRow
              key={`${row.step === 'add' ? 'add' : 'connection'}:${row.id}`}
              row={row}
              isDefault={isDefault(row)}
              onSignIn={() => firstRun?.signIn(row)}
              // With nothing verified signed in, an engine Station cannot check
              // is offered as a way to start; otherwise the pill says so.
              onUse={offerUse ? () => firstRun.chooseEngine(row) : undefined}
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
      <nav
        {...locale.textProps}
        className="home-found__links"
        aria-label={locale.ui('Next steps')}
      >
        {nothingInstalled ? (
          <Button
            variant="ghost"
            tone="link"
            onClick={nothingInstalled.onCheckAgain}
            disabled={nothingInstalled.checking}
          >
            {locale.ui(
              nothingInstalled.checking
                ? 'Checking…'
                : 'Already installed one? Check again',
            )}
          </Button>
        ) : (
          <Button
            {...locale.textProps}
            variant="ghost"
            tone="link"
            onClick={onAddProject}
          >
            {locale.ui('Add a project')}
          </Button>
        )}
        <span className="home-found__dot" aria-hidden="true">
          ·
        </span>
        <Button variant="ghost" tone="link" onClick={onConnectElse}>
          {nothingInstalled
            ? locale.ui('See every engine Station supports')
            : locale.ui('Connect something else')}
        </Button>
      </nav>
      {(sayDefault || canChange) && (
        <div className="home-found__default">
          {sayDefault && (
            <span data-testid="home-found-default">
              <NewChatDefaultWords segments={sentence} />
            </span>
          )}
          {canChange && (
            <Button
              {...locale.textProps}
              variant="ghost"
              tone="link"
              ref={changeDefault}
              aria-expanded={changingDefault}
              onClick={() => setChangingDefault((open) => !open)}
            >
              {locale.ui('Change default')}
            </Button>
          )}
        </div>
      )}
      {changingDefault && canChange && (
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
