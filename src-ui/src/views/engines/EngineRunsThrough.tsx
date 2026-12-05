import type { AgentConnectionView } from '@kontourai/station-contracts/tool';
import {
  useApplyCredentialProfileMutation,
  useCheckProviderFormatsMutation,
  useCredentialRecoveryQuery,
  useModelConnectionsQuery,
} from '@kontourai/station-sdk';
import { useEngineAccountsQuery } from '@kontourai/station-sdk/engine-accounts';
import { Select } from '@kontourai/ui/react';
import { useEffect, useId, useRef, useState } from 'react';
import { Button } from '../../components/Button';
import { InlineLink } from '../../components/InlineLink';
import { ConfirmModal } from '../../components/modals/ConfirmModal';
import { PageSection } from '../../components/PageSection';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import {
  deriveConnectionHealth,
  modelHealthInput,
} from '../connections-hub/connection-health';
import type { ProviderConnection } from '../provider-settings/types';
import { subscriptionName } from '../providers/provider-rows';
import { formatsOf, isProxyEngine, proxyRouteFor } from './engine-proxy-format';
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
  const custom =
    !selected && Boolean(connection.config.env || connection.config.configHome);
  const candidates = (providers as ProviderConnection[]).filter(
    (item) =>
      item.enabled && (item.type === 'openai-compat' || item.type === 'ollama'),
  );
  const proxy = candidates.find((item) => item.id === selected);
  const needsFormat = engine && isProxyEngine(engine) ? engine : undefined;

  // Station does no translation, so a proxy is offered only when it answers the
  // engine's own format. The server asks each one once, here, and remembers.
  const checkFormats = useCheckProviderFormatsMutation();
  const ask = useRef(checkFormats.mutateAsync);
  ask.current = checkFormats.mutateAsync;
  const asked = useRef(new Set<string>());
  const [unasked, setUnasked] = useState<ReadonlySet<string>>(new Set());
  const healthOf = (item: ProviderConnection) =>
    deriveConnectionHealth(modelHealthInput(item)).verdict;
  useEffect(() => {
    if (!needsFormat || managedLocked) return;
    for (const item of providers as ProviderConnection[]) {
      if (
        !item.enabled ||
        item.type !== 'openai-compat' ||
        item.config.apiKeyConfigured !== true ||
        formatsOf(item) ||
        asked.current.has(item.id) ||
        deriveConnectionHealth(modelHealthInput(item)).verdict === 'failing'
      )
        continue;
      asked.current.add(item.id);
      ask.current(item.id).catch(() => {
        setUnasked((previous) => new Set(previous).add(item.id));
      });
    }
  }, [providers, needsFormat, managedLocked]);

  // Each provider is a route this engine can take, still being asked, or one it
  // cannot take, with the reason in a short phrase.
  const routes = candidates.map((item) => {
    if (!needsFormat) {
      const failing = healthOf(item) === 'failing';
      return {
        item,
        route: failing
          ? ({ state: 'blocked', reason: 'its last check failed' } as const)
          : ({ state: 'usable', note: '' } as const),
        checking: false,
      };
    }
    const route = proxyRouteFor(item, needsFormat, engineName, {
      failing: healthOf(item) === 'failing',
    });
    const checking =
      route.state === 'blocked' &&
      item.type === 'openai-compat' &&
      !formatsOf(item) &&
      !unasked.has(item.id) &&
      healthOf(item) !== 'failing' &&
      item.config.apiKeyConfigured === true;
    return { item, route, checking };
  });
  const usable = routes.filter(
    (entry) => entry.route.state === 'usable' || entry.checking,
  );
  const unusable = routes.filter((entry) => !usable.includes(entry));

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
    const config = { ...connection.config };
    delete config.env;
    delete config.configHome;
    delete config.proxyConnectionId;
    delete config.defaultModel;
    if (value) config.proxyConnectionId = value;
    onChange(config);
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
                {usable.map(({ item, route, checking }) => (
                  <option key={item.id} value={item.id} disabled={checking}>
                    {item.name}
                    {checking
                      ? ' · checking its format…'
                      : route.state === 'usable' && route.note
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
