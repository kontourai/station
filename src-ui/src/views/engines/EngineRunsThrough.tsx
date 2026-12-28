import { isConnectionUsable } from '@kontourai/station-contracts/connection-usability';
import type { AgentConnectionView } from '@kontourai/station-contracts/tool';
import { useModelConnectionsQuery } from '@kontourai/station-sdk';
import { Select } from '@kontourai/ui/react';
import { type ReactNode, useId, useState } from 'react';
import { Button } from '../../components/Button';
import { InlineLink } from '../../components/InlineLink';
import { PlugGlyph } from '../../components/icons/Glyph';
import { ConfirmModal } from '../../components/modals/ConfirmModal';
import { PageSection } from '../../components/PageSection';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { useEngineAccountSwitch } from '../../hooks/useEngineAccountSwitch';
import { accountSwitchWarning } from '../../hooks/useEngineRecovery';
import {
  deriveConnectionHealth,
  modelHealthInput,
} from '../connections-hub/connection-health';
import type { ProviderConnection } from '../provider-settings/types';
import { addressLabel, subscriptionName } from '../providers/provider-rows';
import { EngineEnvironment } from './EngineEnvironment';
import {
  FORMAT_CHECK_FAILURE_WORDS,
  isProxyEngine,
  needsFormatAsk,
  proxyRouteFor,
  routeImpactWords,
  useFormatCheck,
  useMayCheckFormats,
} from './engine-proxy-format';
import './EngineRunsThrough.css';

type AccountEngine = 'claude' | 'codex' | 'muse';

/**
 * "Runs through": the provider and the account an engine's chats use, as one
 * pair. Choosing another provider asks first, because it changes every chat on
 * the engine and clears settings that belong to the old one; an account switch
 * asks before checking the account with an engine turn.
 */
export function EngineRunsThrough({
  connection,
  engineName,
  engine,
  onChange,
  onConfigChange,
  showEnvironment = false,
  saving,
  feedback,
  managedLocked = false,
}: {
  connection: AgentConnectionView;
  /** "Claude Code", for the warning. */
  engineName: string;
  /** The engine's own sign-in, when it has accounts. */
  engine: AccountEngine | undefined;
  /** #4520: the managed policy owns the launch environment; not applied. */
  managedLocked?: boolean;
  /** Route the engine through a provider, or back to its own sign-in (''). */
  onChange: (proxyId: string) => void;
  /** Save a config change, such as the environment editor's; true when it saved. */
  onConfigChange: (config: Record<string, unknown>) => Promise<boolean>;
  /**
   * Offer the write-only environment editor (the `engine-launch-settings`
   * Feature Preview). Off, the card is what it was before the editor.
   */
  showEnvironment?: boolean;
  saving: boolean;
  feedback: ReactNode;
}) {
  const id = useId();
  const { data: providers = [] } = useModelConnectionsQuery();
  const {
    known,
    active,
    canSwitch,
    apply,
    selected: account,
    choose,
    confirm,
  } = useEngineAccountSwitch(connection.id);

  const selected =
    typeof connection.config.proxyConnectionId === 'string'
      ? connection.config.proxyConnectionId
      : '';
  const envNames = connection.config.envConfigured ?? [];
  const hasSavedEnv = envNames.length > 0;
  const custom =
    !selected && Boolean(hasSavedEnv || connection.config.configHome);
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
  const activeAccount = known.find((entry) => entry.ref === active);
  const showAccount = !selected && !custom && known.length > 0;

  // What the select shows as saved: custom settings are not the own sign-in.
  const current = selected || (custom ? 'custom' : '');
  // The provider that was picked and not confirmed yet; '' is the own sign-in.
  // The question belongs to this Station, access and engine, and to a provider
  // the engine can still use: when one of them changes, it closes unanswered.
  const scope = useHostRequestAuthorityScope();
  const owner = JSON.stringify([
    scope?.apiBase,
    scope?.authorityKey,
    connection.id,
  ]);
  const [question, setQuestion] = useState<{
    owner: string;
    from: string;
    to: string;
    address: unknown;
    formatsCheckedAt?: string;
  } | null>(null);
  const picked =
    question?.owner === owner &&
    question.from === current &&
    !managedLocked &&
    mayCheck &&
    !saving &&
    connection.enabled &&
    (question.to === '' ||
      usable.some(
        ({ item }) =>
          item.id === question.to &&
          item.config.baseUrl === question.address &&
          item.readinessEvidence?.check?.formatsCheckedAt ===
            question.formatsCheckedAt,
      ))
      ? question.to
      : null;
  if (question && picked === null) setQuestion(null);
  const pickedName =
    picked === ''
      ? own
      : (candidates.find((item) => item.id === picked)?.name ?? 'this proxy');
  function chooseProvider(value: string) {
    if (value === 'custom' || value === current) return;
    const destination = candidates.find((item) => item.id === value);
    setQuestion({
      owner,
      from: current,
      to: value,
      address: destination?.config.baseUrl,
      formatsCheckedAt: destination?.readinessEvidence?.check?.formatsCheckedAt,
    });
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
            value={picked ?? current}
            disabled={
              !mayCheck ||
              !connection.enabled ||
              managedLocked ||
              saving ||
              apply.isPending
            }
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
              value={account?.ref ?? activeAccount?.ref ?? ''}
              disabled={!canSwitch || saving || apply.isPending}
              onChange={(event) => choose(event.target.value || null)}
            >
              {!activeAccount && (
                <option value="" disabled>
                  Current account unavailable
                </option>
              )}
              {known
                .filter(
                  (entry) => entry.ref !== null || entry === activeAccount,
                )
                .map((entry) => (
                  <option
                    key={entry.ref ?? 'default'}
                    value={entry.ref ?? ''}
                    disabled={
                      entry.ref !== active &&
                      entry.authState !== 'authenticated'
                    }
                  >
                    {entry.label}
                    {entry.ref === active ? ' · in use' : ''}
                  </option>
                ))}
            </Select>
          </div>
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
      {feedback}
      {apply.isSuccess && (
        <p className="editor-help" role="status">
          Account switched
        </p>
      )}
      {showAccount && !canSwitch && known.length > 1 && (
        <p className="engine-runs-through__note">
          {engineName} can't switch accounts from here.
        </p>
      )}
      {(proxy || custom) && (
        <p className="engine-runs-through__note">
          {proxy
            ? `Uses the address and key saved for ${proxy.name}${addressLabel(proxy) ? ` (${addressLabel(proxy)})` : ''}. Tools still run on this Station.`
            : 'Custom CLI settings are active. Choosing your account or a saved proxy replaces those connection settings.'}
        </p>
      )}
      {showEnvironment &&
        !selected &&
        (engine === 'claude' || engine === 'codex') && (
          <EngineEnvironment
            key={connection.id}
            names={envNames}
            disabled={saving || apply.isPending}
            managed={managedLocked}
            onSave={onConfigChange}
          />
        )}
      {hasSavedEnv && (
        <p className="engine-runs-through__note">
          Changing providers clears this engine's saved environment variables.
        </p>
      )}
      <p className="engine-runs-through__note">
        Changing providers affects every {engineName} chat on this Station,
        including ones already open.
      </p>
      <div className="engine-runs-through__links">
        {/* Only the operator can have a provider checked and saved, and a route
            the policy holds is not changed from here. */}
        {needsFormat && mayCheck && connection.enabled && !managedLocked && (
          <InlineLink
            to={`/customize/providers/new?service=proxy&engine=${encodeURIComponent(connection.id)}`}
            className="engine-runs-through__link"
          >
            <PlugGlyph /> Add a hub or proxy
          </InlineLink>
        )}
        <InlineLink
          to="/customize/providers"
          className="engine-runs-through__link"
        >
          Manage proxies in Providers
        </InlineLink>
      </div>
      {apply.isError && (
        <p className="engine-runs-through__note" role="alert">
          Station couldn't confirm the switch. Check the current account before
          retrying.
        </p>
      )}
      <ConfirmModal
        isOpen={picked !== null}
        title={
          picked
            ? `Route ${engineName} through ${pickedName}?`
            : `Use ${pickedName} for ${engineName}?`
        }
        message={routeImpactWords(
          connection.config,
          engineName,
          picked ? 'hub' : 'own',
        )}
        confirmLabel={picked ? `Route ${engineName}` : `Use ${pickedName}`}
        cancelLabel="Cancel"
        variant="warning"
        onCancel={() => setQuestion(null)}
        onConfirm={() => {
          setQuestion(null);
          if (picked !== null && scope?.isCurrent()) onChange(picked);
        }}
      />
      <ConfirmModal
        isOpen={!!account && showAccount}
        title={`Use ${account?.label ?? 'this account'} for ${engineName}?`}
        message={accountSwitchWarning}
        confirmLabel="Check and switch"
        cancelLabel="Cancel"
        variant="warning"
        onCancel={() => choose(null)}
        onConfirm={confirm}
      />
    </PageSection>
  );
}
