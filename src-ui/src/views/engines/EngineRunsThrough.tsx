import { isConnectionUsable } from '@kontourai/station-contracts/connection-usability';
import type { AgentConnectionView } from '@kontourai/station-contracts/tool';
import {
  useApplyCredentialProfileMutation,
  useCredentialRecoveryQuery,
  useModelConnectionsQuery,
} from '@kontourai/station-sdk';
import { useEngineAccountsQuery } from '@kontourai/station-sdk/engine-accounts';
import { Select } from '@kontourai/ui/react';
import { useId, useState } from 'react';
import { Button } from '../../components/Button';
import { InlineLink } from '../../components/InlineLink';
import { ConfirmModal } from '../../components/modals/ConfirmModal';
import { PageSection } from '../../components/PageSection';
import { StatusChip } from '../../components/StatusChip';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import {
  deriveConnectionHealth,
  modelHealthInput,
} from '../connections-hub/connection-health';
import type { ProviderConnection } from '../provider-settings/types';
import { subscriptionName } from '../providers/provider-rows';
import {
  FORMAT_CHECK_FAILURE_WORDS,
  isProxyEngine,
  needsFormatAsk,
  proxyRouteFor,
  routeConfig,
  useFormatCheck,
  useMayCheckFormats,
} from './engine-proxy-format';
import './EngineRunsThrough.css';

type AccountEngine = 'claude' | 'codex' | 'muse';

/**
 * "Runs through": the provider and the account an engine's chats use, as one
 * pair. It merges the old "Connect through" list and the view-only account
 * select. A provider choice is a change to the engine's saved settings, saved
 * with the page's own Save; an account choice is the existing apply action,
 * which checks the account with one engine turn first, so it asks to confirm.
 */
export function EngineRunsThrough({
  connection,
  engineName,
  engine,
  onChange,
  onSave,
  saving,
  savedProxyId,
  managedLocked = false,
}: {
  connection: AgentConnectionView;
  /** "Claude Code", for the warning. */
  engineName: string;
  /** The engine's own sign-in, when it has accounts. */
  engine: AccountEngine | undefined;
  /** #4520: the managed policy owns the launch environment; not applied. */
  managedLocked?: boolean;
  onChange: (config: Record<string, unknown>) => void;
  onSave: () => void;
  saving: boolean;
  /** The provider the engine is saved with ('' for its own sign-in). */
  savedProxyId: string;
}) {
  const id = useId();
  const scope = useHostRequestAuthorityScope();
  const { data: providers = [] } = useModelConnectionsQuery();
  // Without a scope the query is off, and the scope it would read is unused.
  const accounts = useEngineAccountsQuery(
    connection.id,
    scope as NonNullable<typeof scope>,
    !!scope,
  );
  const recovery = useCredentialRecoveryQuery(connection.id);
  const apply = useApplyCredentialProfileMutation();
  const [account, setAccount] = useState<string | null | undefined>();
  const [confirming, setConfirming] = useState(false);

  const selected =
    typeof connection.config.proxyConnectionId === 'string'
      ? connection.config.proxyConnectionId
      : '';
  const envNames = connection.config.envConfigured ?? [];
  const custom =
    !selected &&
    Boolean(
      envNames.length || connection.config.env || connection.config.configHome,
    );
  const candidates = (providers as ProviderConnection[]).filter(
    (item) =>
      item.enabled && (item.type === 'openai-compat' || item.type === 'ollama'),
  );
  const proxy = candidates.find((item) => item.id === selected);
  const needsFormat = engine && isProxyEngine(engine) ? engine : undefined;

  // Station does no translation, so a proxy is offered only when it answers the
  // engine's own format. The answers are the ones the server stored with each
  // provider; nothing is asked on its own. Where there are none, the operator
  // can ask, and everyone else is told it has not been checked.
  const mayCheck = useMayCheckFormats();
  const { ask, pendingId, failures } = useFormatCheck();
  const healthOf = (item: ProviderConnection) =>
    deriveConnectionHealth(modelHealthInput(item)).verdict;
  // A host-level 404 on the formats route is an older Station: it cannot check
  // formats for anyone, so what was offered before formats were checked stays
  // offered, with the page saying it cannot check.
  const formatsUnsupported = [...failures.values()].includes('unsupported');

  // Each provider is a route this engine can take, or one it cannot take, with
  // the reason in a short phrase. One that has not been checked is the second
  // kind, and says so.
  const routes = candidates.map((item) => {
    // A provider saved without a setting it cannot run without (an address)
    // is never a route: launch would refuse it.
    if (!isConnectionUsable(item)) {
      return {
        item,
        route: {
          state: 'blocked',
          reason: 'it has no server address',
        } as const,
      };
    }
    const failing = healthOf(item) === 'failing';
    if (!needsFormat) {
      return {
        item,
        route: failing
          ? ({ state: 'blocked', reason: 'its last check failed' } as const)
          : ({ state: 'usable', note: '' } as const),
      };
    }
    return {
      item,
      route: proxyRouteFor(item, needsFormat, engineName, {
        failing,
        formatsUnsupported,
      }),
    };
  });
  const usable = routes.filter((entry) => entry.route.state === 'usable');
  const unusable = routes.filter((entry) => !usable.includes(entry));
  // A provider with no stored answer, which the operator may ask about.
  const unchecked = needsFormat
    ? candidates.filter(
        (item) =>
          isConnectionUsable(item) &&
          needsFormatAsk(item, healthOf(item) === 'failing'),
      )
    : [];

  const own = engine ? subscriptionName(engine) : 'Your account';
  const known = accounts.data?.accounts ?? [];
  const active = accounts.data?.activeProfileRef ?? null;
  const picked = account === undefined ? active : account;
  const canSwitch = recovery.data?.application?.capability === 'restart_resume';
  const showAccount = !selected && !custom && known.length > 0;
  const accountChanged = showAccount && picked !== active;
  // Save shows only for a change made here; the page's own Save saves the rest.
  const providerChanged = selected !== savedProxyId;

  function chooseProvider(value: string) {
    if (value === 'custom') return;
    onChange(routeConfig(connection.config, value));
  }

  return (
    <PageSection
      title="Runs through"
      description={`Which provider and account ${engineName} uses on this Station`}
      headingAs="h2"
      className="engine-runs-through"
    >
      <div className="engine-runs-through__controls">
        <div>
          <label className="editor-label" htmlFor={`${id}-provider`}>
            Provider
          </label>
          <Select
            id={`${id}-provider`}
            value={selected || (custom ? 'custom' : '')}
            disabled={managedLocked}
            onChange={(event) => chooseProvider(event.target.value)}
          >
            <option value="">{own}</option>
            {custom && (
              <option value="custom">Custom connection settings</option>
            )}
            {selected && !proxy && (
              <option value={selected}>Saved proxy unavailable</option>
            )}
            {usable.length > 0 && (
              <optgroup label="Through a proxy">
                {usable.map(({ item, route }) => (
                  <option key={item.id} value={item.id}>
                    {item.name}
                    {route.state === 'usable' && route.note
                      ? ` · ${route.note}`
                      : ''}
                  </option>
                ))}
              </optgroup>
            )}
            {unusable.length > 0 && (
              <optgroup label={`Can't be used by ${engineName}`}>
                {unusable.map(({ item, route }) => (
                  <option key={item.id} value={item.id} disabled>
                    {item.name}
                    {route.state === 'blocked' ? ` · ${route.reason}` : ''}
                  </option>
                ))}
              </optgroup>
            )}
          </Select>
        </div>
        {showAccount && (
          <div>
            <label className="editor-label" htmlFor={`${id}-account`}>
              Account
            </label>
            <Select
              id={`${id}-account`}
              value={picked ?? ''}
              disabled={!canSwitch || apply.isPending}
              onChange={(event) => setAccount(event.target.value || null)}
            >
              {known.map((entry) => (
                <option
                  key={entry.ref ?? 'default'}
                  value={entry.ref ?? ''}
                  // The default account is the engine's own sign-in: there is
                  // nothing to apply, so it is only ever the one in use.
                  disabled={entry.ref === null && active !== null}
                >
                  {entry.label}
                  {entry.ref === active ? ' · in use' : ''}
                </option>
              ))}
            </Select>
          </div>
        )}
        {(providerChanged || accountChanged) && (
          <Button
            variant="secondary"
            disabled={saving || apply.isPending}
            pending={saving || apply.isPending}
            onClick={() => {
              if (accountChanged) setConfirming(true);
              else onSave();
            }}
          >
            Save
          </Button>
        )}
      </div>
      {mayCheck && unchecked.length > 0 && (
        <ul className="engine-runs-through__unchecked">
          {unchecked.map((item) => (
            <li key={item.id}>
              <span>{`${item.name} · not checked yet`}</span>
              <Button
                size="sm"
                pending={pendingId === item.id}
                onClick={() => ask(item.id)}
              >
                Check
              </Button>
              {failures.has(item.id) && (
                <span className="field__error" role="alert">
                  {
                    FORMAT_CHECK_FAILURE_WORDS[
                      failures.get(item.id) ?? 'failed'
                    ]
                  }
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
      {showAccount && !canSwitch && known.length > 1 && (
        <p className="engine-runs-through__note">
          {engineName} can't switch accounts from here.
        </p>
      )}
      {(proxy || custom) && (
        <p className="engine-runs-through__note">
          {proxy
            ? `Uses the address and key saved for ${proxy.name}. Tools still run on this Station.`
            : 'Custom CLI settings are active. Choosing your account or a saved proxy replaces those connection settings.'}
        </p>
      )}
      {envNames.length > 0 && (
        <ul
          aria-label="Engine environment variables"
          className="engine-runs-through__note"
        >
          {envNames.map((name) => (
            <li key={name}>
              <code>{name}</code> <StatusChip>Set</StatusChip>
            </li>
          ))}
        </ul>
      )}
      {/* Whatever Provider and Account are set to, a change here reaches every
          chat on the engine, so the warning is always in view before one. */}
      <p className="engine-runs-through__note">
        Changing this affects every {engineName} chat on this Station, including
        ones already open.
      </p>
      <InlineLink
        to="/customize/providers"
        className="engine-runs-through__link"
      >
        Manage proxies in Providers
      </InlineLink>
      {apply.isError && (
        <p className="engine-runs-through__note" role="alert">
          Station couldn't switch the account. {engineName} is still on the
          account that was in use.
        </p>
      )}
      <ConfirmModal
        isOpen={confirming}
        title="Switch to this account"
        message="One engine turn checks this account first and may be billed. If the check fails, the current account stays active."
        confirmLabel="Check and switch"
        cancelLabel="Cancel"
        variant="warning"
        onCancel={() => setConfirming(false)}
        onConfirm={() => {
          setConfirming(false);
          if (picked === null || picked === undefined) return;
          apply.mutate(
            { id: connection.id, ref: picked, confirmed: true },
            {
              onSuccess: () => {
                setAccount(undefined);
                void accounts.refetch();
              },
            },
          );
        }}
      />
    </PageSection>
  );
}
