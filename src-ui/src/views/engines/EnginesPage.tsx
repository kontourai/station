import { currentDeviceNoun } from '@kontourai/station-connect/current-device';
import { ENGINE_SIGN_IN_REQUIRED_CODE } from '@kontourai/station-contracts/provider';
import {
  useEngineConnectionsQuery,
  useModelConnectionsQuery,
} from '@kontourai/station-sdk';
import {
  useEngineAccountsQuery,
  useEngineAccountUsageQuery,
} from '@kontourai/station-sdk/engine-accounts';
import { useId, useMemo } from 'react';
import { AllowanceMeter } from '../../components/AllowanceMeter';
import { Button } from '../../components/Button';
import { asksForSignIn } from '../../components/engine-sign-in/account-sign-in-engine';
import { EngineSignInButton } from '../../components/engine-sign-in/EngineSignInButton';
import { InlineLink } from '../../components/InlineLink';
import { BrandIcon } from '../../components/icons/BrandIcon';
import { RefreshGlyph } from '../../components/icons/Glyph';
import { LazyBoundary } from '../../components/LazyBoundary';
import { PageGroup, PageGroupList } from '../../components/PageGroup';
import { PageRow } from '../../components/PageRow';
import { StatusChip } from '../../components/StatusChip';
import {
  Empty,
  ErrorState,
  LastingState,
  Skeleton,
  SkeletonList,
} from '../../components/state';
import { Tag } from '../../components/Tag';
import { Toggle } from '../../components/Toggle';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { useNavigation } from '../../contexts/NavigationContext';
import {
  type ACPConnectionInfo,
  useACPConnectionRegistry,
  useACPConnections,
  useUnregisteredACPConnections,
} from '../../hooks/useACPConnections';
import { useAddFoundEngine } from '../../hooks/useAddFoundEngine';
import { useCoarseNow } from '../../hooks/useCoarseNow';
import { useDevicePresentation } from '../../hooks/useDevicePresentation';
import { useManagedEngineStateFor } from '../../hooks/useManagedEngines';
import { useNewChatDefaultEngineId } from '../../hooks/useNewChatDefaultEngineId';
import { useSetEngineEnabled } from '../../hooks/useSetEngineEnabled';
import { useSystemStatus } from '../../hooks/useSystemStatus';
import { allowancePercent } from '../../lib/accountAllowance';
import { computerName } from '../../utils/computerName';
import { connectionEngineId } from '../../utils/execution';
import { joinNames } from '../../utils/joinNames';
import { describeStationFailure } from '../../utils/stationFailure';
import { NewChatDefaultLine } from '../customize/NewChatDefaultLine';
import type { ProviderConnection } from '../provider-settings/types';
import {
  accountAllowance,
  resetWords,
  subscriptionName,
} from '../providers/provider-rows';
import { everyAddedEngineOff } from './added-engines';
import { CHECK_SENDS, REPAIR_LABEL } from './engine-repair';
import {
  buildEngineRows,
  ENGINE_GROUP_ORDER,
  type EngineGroupId,
  type EngineRowModel,
  engineRoute,
  nothingCanStartWords,
  type RunsThrough,
  rowsInGroup,
} from './engine-rows';
import { useEngineRepair } from './useEngineRepair';
import '../customize/customize.css';
import './EnginesPage.css';

/**
 * The Off group's sentence is true of every row in it: "until you turn them
 * on" is false for an engine this computer's policy refuses.
 */
function offWordsWithPolicy(): string {
  return `Station won't start these. Some aren't allowed ${currentDeviceNoun().onStationComputer}.`;
}

const GROUP_WORDS: Record<
  EngineGroupId,
  { label: string; description: string }
> = {
  running: {
    label: 'What can run now',
    description: 'Checked and ready for chats',
  },
  attention: { label: 'Needs attention', description: '' },
  unchecked: {
    label: 'Installed, sign-in not checked',
    description:
      "Station can start these but can't see whether they're signed in",
  },
  setup: {
    label: 'Not set up',
    description: 'Install or sign in to use these',
  },
  off: {
    label: 'Off',
    description: "Station won't start these until you turn them on",
  },
  found: {
    get label() {
      return `Found ${currentDeviceNoun().onStationComputer}`;
    },
    description: 'Not added yet',
  },
};

const loadStationTools = () =>
  import('./StationTools').then((module) => ({ default: module.StationTools }));

type ApiScope = NonNullable<ReturnType<typeof useHostRequestAuthorityScope>>;

/**
 * The active account's allowance, when the engine has accounts and Station can
 * read what is left. A read Station cannot make shows no bar: an empty bar
 * would say "nothing left".
 */
function AccountLeft({
  engineId,
  scope,
  engine,
}: {
  engineId: string;
  scope: ApiScope;
  engine: 'claude' | 'codex' | 'muse';
}) {
  const now = useCoarseNow(undefined, { intervalMs: 60_000, enabled: true });
  const accounts = useEngineAccountsQuery(engineId, scope, true);
  const active = accounts.isSuccess
    ? accounts.data.accounts.find(
        (account) => account.ref === accounts.data.activeProfileRef,
      )
    : undefined;
  const enabled = engine !== 'muse' && active?.authState === 'authenticated';
  const usage = useEngineAccountUsageQuery(
    engineId,
    active?.ref ?? null,
    scope,
    enabled,
  );
  const allowance =
    enabled && !usage.isError ? accountAllowance(usage.data) : undefined;
  const reset = resetWords(allowance?.resetsAt, now);
  return (
    <>
      <span>
        {subscriptionName(engine)}
        {active?.label && active.label !== 'Default'
          ? ` · ${active.label}`
          : ''}
      </span>
      {engine === 'muse' ? null : usage.isLoading || accounts.isLoading ? (
        <Skeleton variant="line" className="engines-page__skeleton" />
      ) : allowance ? (
        <span className="engines-page__left">
          <AllowanceMeter left={allowance.left} label={allowance.windowLabel} />
          <span>
            {allowancePercent(allowance.left)} left{reset ? ` · ${reset}` : ''}
          </span>
        </span>
      ) : null}
    </>
  );
}

function RunsThroughFacts({
  row,
  through,
  scope,
}: {
  row: EngineRowModel;
  through: RunsThrough;
  scope: ApiScope | undefined;
}) {
  if (through.kind === 'subscription')
    return scope ? (
      <AccountLeft engineId={row.id} scope={scope} engine={through.engine} />
    ) : (
      <span>{subscriptionName(through.engine)}</span>
    );
  if (through.kind === 'proxy') return <span>Through {through.name}</span>;
  if (through.kind === 'own') return <span>Its own setup</span>;
  const failing = joinNames(through.failing);
  return (
    <span>
      {through.ready.length > 0
        ? joinNames(through.ready)
        : 'No provider ready'}
      {failing ? ` · ${failing} failing` : ''}
    </span>
  );
}

function countWords(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? '' : 's'}`;
}

/** "3 models · 5 of 6 features": what is true of the engine, never its status. */
function engineFacts(row: EngineRowModel): string {
  if (row.builtIn)
    return [
      'Uses your Station providers',
      row.models ? countWords(row.models, 'model') : null,
    ]
      .filter(Boolean)
      .join(' · ');
  return [
    row.models ? countWords(row.models, 'model') : null,
    row.features
      ? `${row.features.have} of ${row.features.total} features`
      : null,
  ]
    .filter(Boolean)
    .join(' · ');
}

function triedAt(iso: string | undefined): string | undefined {
  if (!iso) return undefined;
  const at = new Date(iso);
  return Number.isNaN(at.getTime())
    ? undefined
    : at.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
}

function EngineRow({
  row,
  failure,
  isDefault,
  scope,
  addingId,
  onAdd,
  policyLocked,
}: {
  row: EngineRowModel;
  failure?: ACPConnectionInfo['lastChatStartFailure'];
  isDefault: boolean;
  scope: ApiScope | undefined;
  addingId: string | null;
  onAdd: (row: EngineRowModel) => void;
  policyLocked: boolean;
}) {
  const repairing = useEngineRepair(scope);
  const { setEnabled, pendingId, error } = useSetEngineEnabled();
  const policyReasonId = useId();
  const sendsId = useId();
  const policyReason = row.policy
    ? row.reason
    : policyLocked
      ? 'Managed by your organization.'
      : undefined;
  const found = row.group === 'found';
  const { pending } = repairing;
  const tried = triedAt(row.lastTriedAt);
  const facts =
    row.group === 'attention'
      ? [row.reason, tried ? `Last tried ${tried}.` : null]
          .filter(Boolean)
          .join(' ')
      : row.policy
        ? row.reason
        : engineFacts(row);
  const retry = row.attention?.retry;
  const repair = retry === 'check' ? 'check' : 'connect';
  const signIn = row.connection
    ? asksForSignIn(row.connection)
    : row.signInNeeded === true;
  return (
    <PageRow
      {...(found ? {} : { to: engineRoute(row.id) })}
      icon={
        <BrandIcon
          name={row.name}
          id={row.id}
          engineId={
            row.connection ? connectionEngineId(row.connection) : undefined
          }
          icon={
            typeof row.connection?.config.icon === 'string'
              ? row.connection.config.icon
              : undefined
          }
          identiconSeed={`engine:${row.id}`}
          size={24}
        />
      }
      title={row.name}
      tag={
        isDefault ? (
          <Tag>Default for new chats</Tag>
        ) : row.builtIn ? (
          <Tag>Built in</Tag>
        ) : undefined
      }
      description={
        row.policy ? (
          <span id={policyReasonId}>{facts}</span>
        ) : (
          facts || undefined
        )
      }
      status={
        row.group === 'attention' || found ? undefined : (
          <StatusChip tone={row.status.tone}>{row.status.label}</StatusChip>
        )
      }
      control={
        found ? (
          <Button
            size="sm"
            pending={addingId === row.registryEntryId}
            aria-label={`Add ${row.name}`}
            onClick={() => onAdd(row)}
          >
            Add
          </Button>
        ) : (
          <span className="engines-page__fixes">
            {signIn && (
              <EngineSignInButton
                size="sm"
                engineId={row.id}
                engineName={row.name}
              />
            )}
            {!signIn && row.attention?.fix && (
              <InlineLink
                to={row.attention.fix.to}
                className="engines-page__why"
                label={`${row.attention.fix.label}, ${row.name}`}
              >
                {row.attention.fix.label}
              </InlineLink>
            )}
            {!signIn && retry && (
              <Button
                size="sm"
                disabled={pending || !scope}
                aria-label={`${REPAIR_LABEL[repair]}, ${row.name}`}
                aria-describedby={repair === 'check' ? sendsId : undefined}
                onClick={() =>
                  repairing.run(repair, { id: row.id, acp: retry === 'acp' })
                }
              >
                <RefreshGlyph /> {pending ? 'Checking…' : REPAIR_LABEL[repair]}
              </Button>
            )}
            {row.group === 'attention' && (
              <InlineLink
                to={engineRoute(row.id)}
                className="engines-page__why"
                label={`See why, ${row.name}`}
              >
                See why
              </InlineLink>
            )}
            <Toggle
              size="sm"
              checked={!row.off}
              label={`${row.name} on`}
              showStateLabel
              describedBy={policyReason ? policyReasonId : undefined}
              disabled={pendingId !== null || row.policy || policyLocked}
              onChange={(enabled) =>
                void setEnabled(
                  row.connection ?? { id: row.id, unregistered: true },
                  enabled,
                )
              }
            />
          </span>
        )
      }
    >
      {failure && (
        <LastingState>
          <div className="engines-page__launch">
            Last chat start failed{' '}
            <time dateTime={failure.at}>{triedAt(failure.at)}</time>
            {failure.detail && (
              <details>
                <summary>Details</summary>
                {failure.detail}
              </details>
            )}
          </div>
        </LastingState>
      )}
      {row.runsThrough && row.group !== 'attention' && (
        <p className="page-row__facts">
          <RunsThroughFacts row={row} through={row.runsThrough} scope={scope} />
        </p>
      )}
      {!signIn && retry === 'check' && (
        <p id={sendsId} className="page-row__facts">
          {CHECK_SENDS}
        </p>
      )}
      {policyLocked && !row.policy && policyReason && (
        <span id={policyReasonId} className="sr-only">
          {policyReason}
        </span>
      )}
      {error && (
        <p className="editor-error" role="alert">
          {describeStationFailure(error.cause).body}
        </p>
      )}
      {repairing.failed && (
        <p className="page-row__facts">Station couldn't run the check.</p>
      )}
    </PageRow>
  );
}

/**
 * Engines: what Station can run, grouped by what can run now. An engine is in
 * "What can run now" only once Station checked it (a verified sign-in, or a
 * passed provider check for its own engine), so READY no longer means only that
 * a program was found. Engines Station found on the computer sit last, one
 * click from Add.
 */
export function EnginesPage() {
  const { navigate } = useNavigation();
  const scope = useHostRequestAuthorityScope();
  const connections = useEngineConnectionsQuery();
  const providers = useModelConnectionsQuery();
  const status = useSystemStatus();
  const { data: acp = [] } = useACPConnections();
  const { data: registry = [] } = useACPConnectionRegistry();
  const { data: unregistered = [] } = useUnregisteredACPConnections();
  const managedStateFor = useManagedEngineStateFor();
  const defaultEngineId = useNewChatDefaultEngineId();
  const hostName = computerName(useDevicePresentation());
  const { add, addingId, addError } = useAddFoundEngine(hostName, () => {
    void connections.refetch();
    void status.refetch();
  });

  const rows = useMemo(
    () =>
      buildEngineRows({
        connections: connections.data ?? [],
        detected: status.data?.externalEngines ?? [],
        notConnected: unregistered.map((connection) => ({
          id: connection.id,
          name: connection.name,
          slow: connection.status === 'slow',
          signInNeeded:
            connection.lastError?.code === ENGINE_SIGN_IN_REQUIRED_CODE,
          enabled: connection.enabled,
          ...(connection.registryId
            ? { registryId: connection.registryId }
            : {}),
        })),
        providers: (providers.data ?? []) as ProviderConnection[],
        isDisallowed: (connection) =>
          managedStateFor(connection)?.disallowed === true,
        isAcp: (connection) => acp.some((entry) => entry.id === connection.id),
      }),
    [
      connections.data,
      status.data?.externalEngines,
      unregistered,
      providers.data,
      managedStateFor,
      acp,
    ],
  );

  function addFound(row: EngineRowModel) {
    if (addingId) return;
    if (!row.registryEntryId) {
      navigate(`/customize/engines/new/${encodeURIComponent(row.id)}`);
      return;
    }
    const entry = registry.find((item) => item.id === row.registryEntryId);
    add(row.registryEntryId, entry?.name ?? row.name);
  }

  if (connections.isLoading)
    return (
      <div className="engines-page">
        <SkeletonList count={3} label="Loading engines" />
      </div>
    );
  if (connections.isError)
    return (
      <div className="engines-page">
        <ErrorState
          variant="compact"
          title="Couldn't read your engines"
          description="Station couldn't ask its engines how they are."
          action={
            <Button size="sm" onClick={() => void connections.refetch()}>
              Retry
            </Button>
          }
        />
      </div>
    );
  // Always last: what stands beside the engines never comes before them.
  const tools = scope ? (
    <LazyBoundary
      key={`${scope.apiBase}:${scope.authorityKey}`}
      load={loadStationTools}
      componentProps={{
        scope,
        stationName: hostName ?? currentDeviceNoun().stationComputer,
      }}
      surface={{ id: 'station-tools', label: 'the tools on this Station' }}
      pending={null}
    />
  ) : null;

  const everyOff = everyAddedEngineOff(
    connections.data ?? [],
    (connection) => managedStateFor(connection)?.disallowed === true,
  );
  const { sentence, providerLink } = nothingCanStartWords({
    everyEngineOff: everyOff,
    providersAdded: (providers.data?.length ?? 0) > 0,
  });
  const providerAction = providers.data && (
    <InlineLink className="engines-page__why" to={providerLink.to}>
      {providerLink.label}
    </InlineLink>
  );
  if (rows.length === 0)
    return (
      <div className="engines-page">
        <Empty
          variant="compact"
          label="Add an engine to get started"
          description="Engines Station finds or you add show here."
          action={providerAction}
        />
        {tools}
      </div>
    );

  return (
    <div className="engines-page">
      {ENGINE_GROUP_ORDER.map((group) => {
        const inGroup = rowsInGroup(rows, group);
        // Nothing that can run still keeps its heading, with the empty state
        // in place of the list.
        if (inGroup.length === 0 && group !== 'running') return null;
        const words = GROUP_WORDS[group];
        const description =
          group === 'off' && inGroup.some((row) => row.policy)
            ? offWordsWithPolicy()
            : words.description;
        return (
          <div key={group} className="engines-page__group">
            <PageGroup
              label={words.label}
              description={
                inGroup.length ? description || undefined : undefined
              }
            >
              {inGroup.length === 0 ? (
                <Empty
                  variant="compact"
                  label={
                    everyOff ? 'Every engine is off' : 'Nothing can run yet'
                  }
                  description={sentence}
                  action={providerAction}
                />
              ) : (
                <PageGroupList>
                  {inGroup.map((row) => (
                    <EngineRow
                      key={`${row.group}:${row.id}`}
                      row={row}
                      failure={
                        acp.find((item) => item.id === row.id)
                          ?.lastChatStartFailure
                      }
                      isDefault={row.id === defaultEngineId}
                      scope={scope}
                      addingId={addingId}
                      onAdd={addFound}
                      policyLocked={Boolean(
                        row.connection &&
                          managedStateFor(row.connection)?.pin?.locked,
                      )}
                    />
                  ))}
                </PageGroupList>
              )}
            </PageGroup>
            {group === 'running' && inGroup.length > 0 && (
              <NewChatDefaultLine />
            )}
          </div>
        );
      })}
      {addError && <ErrorState variant="compact" title={addError} />}
      {tools}
    </div>
  );
}
