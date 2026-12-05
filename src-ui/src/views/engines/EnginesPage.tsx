import {
  useConnectAndMaterializeEngineMutation,
  useEngineConnectionsQuery,
  useModelConnectionsQuery,
  useReconnectACPConnectionMutation,
  useTestAgentConnectionMutation,
} from '@kontourai/station-sdk';
import {
  useEngineAccountsQuery,
  useEngineAccountUsageQuery,
} from '@kontourai/station-sdk/engine-accounts';
import { useMemo, useState } from 'react';
import { AllowanceMeter } from '../../components/AllowanceMeter';
import { Button } from '../../components/Button';
import { InlineLink } from '../../components/InlineLink';
import { BrandIcon } from '../../components/icons/BrandIcon';
import { PageGroup, PageGroupList } from '../../components/PageGroup';
import { PageRow } from '../../components/PageRow';
import { StatusPill } from '../../components/StatusPill';
import {
  Empty,
  ErrorState,
  Skeleton,
  SkeletonList,
} from '../../components/state';
import { Tag } from '../../components/Tag';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import {
  useACPConnectionRegistry,
  useACPConnections,
  useUnregisteredACPConnections,
} from '../../hooks/useACPConnections';
import { useCoarseNow } from '../../hooks/useCoarseNow';
import { useDevicePresentation } from '../../hooks/useDevicePresentation';
import { useManagedEngineStateFor } from '../../hooks/useManagedEngines';
import { useNewChatDefaultEngineId } from '../../hooks/useNewChatDefaultEngineId';
import { useSystemStatus } from '../../hooks/useSystemStatus';
import { connectionEngineId } from '../../utils/execution';
import { joinNames } from '../../utils/joinNames';
import { describeEngineSetupFailure } from '../../utils/stationFailure';
import { NewChatDefaultLine } from '../customize/NewChatDefaultLine';
import type { ProviderConnection } from '../provider-settings/types';
import {
  accountAllowance,
  resetWords,
  subscriptionName,
} from '../providers/provider-rows';
import { everyAddedEngineOff } from './added-engines';
import {
  buildEngineRows,
  ENGINE_GROUP_ORDER,
  type EngineGroupId,
  type EngineRowModel,
  type RunsThrough,
  rowsInGroup,
} from './engine-rows';
import '../customize/customize.css';
import './EnginesPage.css';

/**
 * The Off group's sentence is true of every row in it: "until you turn them
 * on" is false for an engine this computer's policy refuses.
 */
const OFF_WORDS_WITH_POLICY =
  "Station won't start these. Some aren't allowed on this computer.";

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
  off: {
    label: 'Off',
    description: "Station won't start these until you turn them on",
  },
  found: { label: 'Found on this computer', description: 'Not added yet' },
};

type ApiScope = NonNullable<ReturnType<typeof useHostRequestAuthorityScope>>;

function engineRoute(id: string): string {
  return `/customize/engines/${encodeURIComponent(id)}`;
}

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
  const activeRef = accounts.data?.activeProfileRef ?? null;
  const active =
    accounts.data?.accounts.find((account) => account.ref === activeRef) ??
    accounts.data?.accounts[0];
  const usage = useEngineAccountUsageQuery(
    engineId,
    active?.ref ?? null,
    scope,
    accounts.isSuccess && engine !== 'muse',
  );
  const allowance = accountAllowance(usage.data);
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
            {allowance.left}% left{reset ? ` · ${reset}` : ''}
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
  isDefault,
  scope,
  addingId,
  onAdd,
}: {
  row: EngineRowModel;
  isDefault: boolean;
  scope: ApiScope | undefined;
  addingId: string | null;
  onAdd: (row: EngineRowModel) => void;
}) {
  const reconnect = useReconnectACPConnectionMutation();
  const recheck = useTestAgentConnectionMutation();
  const found = row.group === 'found';
  const pending = reconnect.isPending || recheck.isPending;
  const tried = triedAt(row.lastTriedAt);
  const retryFailed = reconnect.isError || recheck.isError;
  const facts =
    row.group === 'attention'
      ? [row.reason, tried ? `Last tried ${tried}.` : null]
          .filter(Boolean)
          .join(' ')
      : row.policy
        ? row.reason
        : engineFacts(row);
  const retry = row.attention?.retry;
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
      description={facts || undefined}
      status={
        row.group === 'attention' || found ? undefined : (
          <StatusPill tone={row.status.tone}>{row.status.label}</StatusPill>
        )
      }
      control={
        found ? (
          <Button
            size="sm"
            pending={addingId === row.id}
            aria-label={`Add ${row.name}`}
            onClick={() => onAdd(row)}
          >
            Add
          </Button>
        ) : row.group === 'attention' ? (
          <span className="engines-page__fixes">
            {row.attention?.fix && (
              <InlineLink
                to={row.attention.fix.to}
                className="engines-page__why"
                label={`${row.attention.fix.label}, ${row.name}`}
              >
                {row.attention.fix.label}
              </InlineLink>
            )}
            {retry && (
              <Button
                size="sm"
                disabled={pending}
                aria-label={`Retry check, ${row.name}`}
                onClick={() =>
                  retry === 'acp'
                    ? reconnect.mutate(row.id)
                    : row.connection && recheck.mutate(row.connection.id)
                }
              >
                {pending ? 'Checking…' : 'Retry check'}
              </Button>
            )}
            <InlineLink
              to={engineRoute(row.id)}
              className="engines-page__why"
              label={`See why, ${row.name}`}
            >
              See why
            </InlineLink>
          </span>
        ) : undefined
      }
    >
      {row.runsThrough && row.group !== 'attention' && (
        <p className="page-row__facts">
          <RunsThroughFacts row={row} through={row.runsThrough} scope={scope} />
        </p>
      )}
      {retryFailed && (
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
  const scope = useHostRequestAuthorityScope();
  const connections = useEngineConnectionsQuery();
  const providers = useModelConnectionsQuery();
  const status = useSystemStatus();
  const { data: acp = [] } = useACPConnections();
  const { data: registry = [] } = useACPConnectionRegistry();
  const { data: unregistered = [] } = useUnregisteredACPConnections();
  const managedStateFor = useManagedEngineStateFor();
  const defaultEngineId = useNewChatDefaultEngineId();
  const hostName = useDevicePresentation()?.hostName;
  const add = useConnectAndMaterializeEngineMutation();
  const [addingId, setAddingId] = useState<string | null>(null);
  const [addError, setAddError] = useState<string | null>(null);

  const rows = useMemo(
    () =>
      buildEngineRows({
        connections: connections.data ?? [],
        detected: status.data?.externalEngines ?? [],
        notConnected: unregistered.map((connection) => ({
          id: connection.id,
          name: connection.name,
          slow: connection.status === 'slow',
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
    if (!row.registryEntryId || addingId) return;
    const entry = registry.find((item) => item.id === row.registryEntryId);
    setAddingId(row.id);
    setAddError(null);
    add.mutate(row.registryEntryId, {
      onSuccess: () => {
        void connections.refetch();
        void status.refetch();
      },
      onError: (error) =>
        setAddError(
          `${entry?.name ?? row.name} couldn't be added. ${describeEngineSetupFailure(error, hostName)}`,
        ),
      onSettled: () => setAddingId(null),
    });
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
  if (rows.length === 0)
    return (
      <div className="engines-page">
        <Empty
          variant="compact"
          label="Add an engine to get started"
          description="Engines Station finds or you add show here."
        />
      </div>
    );

  const everyOff = everyAddedEngineOff(
    connections.data ?? [],
    (connection) => managedStateFor(connection)?.disallowed === true,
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
            ? OFF_WORDS_WITH_POLICY
            : words.description;
        return (
          <div key={group} className="engines-page__group">
            <PageGroup
              label={words.label}
              description={description || undefined}
            >
              {inGroup.length === 0 ? (
                <Empty
                  variant="compact"
                  label={
                    everyOff ? 'Every engine is off' : 'Nothing can run yet'
                  }
                  description={
                    everyOff
                      ? "Turn an engine on, or add a provider so Station's own engine can run."
                      : "Sign in to an engine, or add a provider so Station's own engine can run."
                  }
                />
              ) : (
                <PageGroupList>
                  {inGroup.map((row) => (
                    <EngineRow
                      key={`${row.group}:${row.id}`}
                      row={row}
                      isDefault={row.id === defaultEngineId}
                      scope={scope}
                      addingId={addingId}
                      onAdd={addFound}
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
    </div>
  );
}
