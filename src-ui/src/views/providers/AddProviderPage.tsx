import type { ConnectionPreSaveCheck } from '@kontourai/station-contracts/tool';
import {
  useCheckModelConnectionMutation,
  useEngineConnectionsQuery,
  useSaveModelConnectionMutation,
  useTestModelConnectionMutation,
} from '@kontourai/station-sdk';
import { useEngineAccountsQuery } from '@kontourai/station-sdk/engine-accounts';
import { randomCorrelationId } from '@kontourai/station-shared/random-id';
import { type FormEvent, useId, useMemo, useRef, useState } from 'react';
import { Button } from '../../components/Button';
import { DisclosureToggle } from '../../components/DisclosureToggle';
import { InlineLink } from '../../components/InlineLink';
import { BrandIcon } from '../../components/icons/BrandIcon';
import { PageGroup, PageGroupList } from '../../components/PageGroup';
import { PageRow } from '../../components/PageRow';
import { StatusPill } from '../../components/StatusPill';
import { Empty } from '../../components/state';
import { Tag } from '../../components/Tag';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { useNavigation } from '../../contexts/NavigationContext';
import { useIsMobile } from '../../hooks/useIsMobile';
import {
  hostOwnsExternalLinks,
  openExternalLink,
} from '../../platform/openExternalLink';
import { useCustomizeDetailHeader } from '../CustomizeSectionFrame';
import { filterProviderChoices } from '../provider-settings/providerChoiceSearch';
import type { ProviderConnection } from '../provider-settings/types';
import { capabilitiesForType } from '../provider-settings/utils';
import {
  type CatalogueWay,
  CUSTOM_ENDPOINT,
  everyWay,
  PROVIDER_CATALOGUE,
  savedProviderFor,
} from './provider-catalogue';
import { useSubscriptionProviders } from './useSubscriptionProviders';
import './AddProviderPage.css';

type Step =
  | { name: 'choose' }
  | { name: 'key'; way: CatalogueWay }
  | {
      name: 'verified';
      way: CatalogueWay;
      saved: ProviderConnection;
      check: ConnectionPreSaveCheck;
    };

const STEPS = ['Choose', 'Add key', 'Check and use'] as const;

/** The three steps, in plain words; the current one is named, the rest are dots on a narrow page. */
function Steps({ at }: { at: 0 | 1 | 2 }) {
  const phone = useIsMobile();
  return (
    <ol className="add-provider__steps" aria-label="Add a provider">
      {STEPS.map((label, index) => (
        <li
          key={label}
          className="add-provider__step"
          aria-label={`${index + 1}. ${label}`}
          aria-current={index === at ? 'step' : undefined}
          data-done={index < at ? 'true' : undefined}
        >
          <span className="add-provider__dot" aria-hidden="true">
            {index + 1}
          </span>
          {(!phone || index === at) && (
            <span className="add-provider__step-label">{label}</span>
          )}
        </li>
      ))}
    </ol>
  );
}

function SubscriptionStatus({ engineId }: { engineId: string }) {
  const scope = useHostRequestAuthorityScope();
  const accounts = useEngineAccountsQuery(
    engineId,
    scope ?? { apiBase: '', authorityKey: '' },
    Boolean(scope),
  );
  const signedIn =
    accounts.data?.accounts.filter(
      (account) => account.authState === 'authenticated',
    ).length ?? 0;
  return (
    <StatusPill tone="positive">
      {signedIn > 1 ? `Added · ${signedIn} accounts` : 'Added'}
    </StatusPill>
  );
}

function ChooseStep({
  saved,
  detected,
  signedInEngines,
  onPick,
}: {
  saved: readonly ProviderConnection[];
  detected: { ollama?: boolean; bedrock?: boolean };
  /** The engines whose sign-in is already a subscription provider. */
  signedInEngines: ReadonlySet<string>;
  onPick: (way: CatalogueWay, existing?: { id: string }) => void;
}) {
  const [query, setQuery] = useState('');
  const [showMore, setShowMore] = useState(false);
  const matches = useMemo(() => {
    if (!query.trim()) return null;
    const hits = filterProviderChoices(query, everyWay(), ({ group, way }) => [
      way.name,
      way.desc,
      group.service,
    ]);
    return hits;
  }, [query]);

  const row = (way: CatalogueWay) => {
    const existing = savedProviderFor(way, saved);
    const engineId =
      way.setup.kind === 'engine' ? way.setup.engineId : undefined;
    return (
      <PageRow
        key={way.id}
        icon={
          <BrandIcon
            name={way.name}
            id={way.id}
            identiconSeed={`catalogue:${way.id}`}
            size={24}
          />
        }
        title={way.name}
        tag={way.tag ? <Tag>{way.tag}</Tag> : undefined}
        description={
          way.id === 'ollama' && detected.ollama && !existing
            ? 'Found running on this computer · no key needed'
            : way.desc
        }
        status={
          existing ? (
            <StatusPill tone="positive">Added</StatusPill>
          ) : engineId && signedInEngines.has(engineId) ? (
            <SubscriptionStatus engineId={engineId} />
          ) : undefined
        }
        onSelect={() => onPick(way, existing)}
      />
    );
  };

  return (
    <div className="add-provider__choose">
      <input
        type="search"
        className="list-filter-input add-provider__search"
        placeholder='Search, e.g. "Claude", "GLM", "Bedrock"'
        aria-label="Search providers"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
      />
      {matches ? (
        matches.length === 0 ? (
          <Empty
            variant="compact"
            label="Nothing matches your search"
            description="Try a shorter search, or add a custom endpoint."
            action={
              <Button size="sm" onClick={() => onPick(CUSTOM_ENDPOINT)}>
                Add a custom endpoint
              </Button>
            }
          />
        ) : (
          <PageGroupList>{matches.map(({ way }) => row(way))}</PageGroupList>
        )
      ) : (
        PROVIDER_CATALOGUE.map((group) => (
          <PageGroup key={group.id} label={group.service}>
            <PageGroupList>
              {group.ways.map((way) => row(way))}
              {group.more &&
                (showMore ? (
                  group.more.map((way) => row(way))
                ) : (
                  <div className="add-provider__more">
                    <Button
                      size="sm"
                      variant="link"
                      onClick={() => setShowMore(true)}
                    >
                      {`${group.more.length} more`}
                    </Button>
                    <span className="provider-page__quiet">
                      {group.more
                        .slice(0, 4)
                        .map((way) => way.name)
                        .join(', ')}
                      {group.more.length > 4 ? '…' : ''}
                    </span>
                  </div>
                ))}
            </PageGroupList>
          </PageGroup>
        ))
      )}
      {!matches && (
        <p className="provider-page__quiet">
          Something else?{' '}
          <Button
            size="sm"
            variant="link"
            onClick={() => onPick(CUSTOM_ENDPOINT)}
          >
            Add a custom endpoint
          </Button>
        </p>
      )}
      <p className="provider-page__quiet">
        Engines are added on the{' '}
        <InlineLink to="/customize/engines">Engines</InlineLink> page.
      </p>
    </div>
  );
}

/** Why a check did not pass, in words, and what to try. Always ends with the save that did not happen. */
function refusalWords(
  check: ConnectionPreSaveCheck,
  way: CatalogueWay,
  address: string,
): string {
  if (check.status === 'unreachable')
    return `Station could not reach ${address || 'the address'}. Nothing was saved.`;
  if (check.status === 'catalog-unavailable')
    return 'It lists no models, so add a default model under Advanced. Nothing was saved.';
  const hint =
    way.setup.kind === 'connection' ? (way.setup.refusalHint ?? '') : '';
  return `${way.name} refused the key. ${hint} Nothing was saved.`
    .replace('  ', ' ')
    .trim();
}

function KeyStep({
  way,
  onBack,
  onVerified,
}: {
  way: CatalogueWay;
  onBack: () => void;
  onVerified: (
    saved: ProviderConnection,
    check: ConnectionPreSaveCheck,
  ) => void;
}) {
  const setup = way.setup.kind === 'connection' ? way.setup : null;
  const id = useRef(randomCorrelationId()).current;
  const keyId = useId();
  const addressId = useId();
  const modelId = useId();
  const nameId = useId();
  const regionId = useId();
  const errorId = useId();
  const [key, setKey] = useState('');
  const [address, setAddress] = useState(setup?.baseUrl ?? '');
  const [model, setModel] = useState('');
  const [region, setRegion] = useState('');
  const [name, setName] = useState(
    way.id === 'proxy'
      ? 'Proxy'
      : way.id === 'custom'
        ? 'Custom endpoint'
        : way.name,
  );
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  const check = useCheckModelConnectionMutation();
  const save = useSaveModelConnectionMutation();
  const test = useTestModelConnectionMutation();
  const busy = check.isPending || save.isPending || test.isPending;
  const keyless = setup?.needs !== 'key';
  const askAddress = Boolean(setup?.askAddress) || setup?.needs === 'address';

  useCustomizeDetailHeader(
    useMemo(() => ({ title: way.name, subtitle: way.desc }), [way]),
  );

  // Each thing still missing, said once, beside the disabled button.
  const missing =
    setup?.type === 'openai-compat' && !address.trim()
      ? 'Enter the address first.'
      : setup?.needs === 'key' && !key.trim()
        ? 'Paste the key first.'
        : setup?.needs === 'region' && !region.trim()
          ? 'Enter a region first.'
          : null;

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!setup || missing || busy) return;
    setRefusal(null);
    const config: Record<string, unknown> = {
      ...(address.trim() ? { baseUrl: address.trim() } : {}),
      ...(key.trim() ? { apiKey: key.trim() } : {}),
      ...(model.trim() ? { defaultModel: model.trim() } : {}),
      ...(region.trim() ? { region: region.trim() } : {}),
      ...(setup.proxy ? { isProxy: true } : {}),
    };
    const candidate: ProviderConnection = {
      id,
      kind: 'model',
      type: setup.type,
      name: name.trim() || way.name,
      enabled: true,
      capabilities: capabilitiesForType(setup.type),
      config,
      status: 'missing_prerequisites',
      prerequisites: [],
      lastCheckedAt: null,
    };
    try {
      // Nothing is saved until this passes: the check is the first thing sent.
      const result = await check.mutateAsync(candidate);
      if (result.status !== 'passed') {
        setRefusal(refusalWords(result, way, address.trim()));
        if (result.status === 'catalog-unavailable') setAdvancedOpen(true);
        return;
      }
      await save.mutateAsync({ connection: candidate, isNew: true });
      setKey('');
      await test.mutateAsync(id).catch(() => undefined);
      onVerified(candidate, result);
    } catch (error) {
      setRefusal(
        error instanceof Error && error.message
          ? `${error.message} Nothing was saved.`
          : 'Station could not check this. Nothing was saved.',
      );
    }
  }

  if (!setup) return null;
  const where = setup.keyWhere ?? 'Open the service and create an API key';
  return (
    <form className="add-provider__key" onSubmit={submit}>
      {setup.needs === 'key' && (
        <>
          <ol className="add-provider__where">
            <li>
              {setup.keyUrl ? (
                <a
                  className="inline-link"
                  href={setup.keyUrl}
                  target="_blank"
                  rel="noreferrer"
                  onClick={(event) => {
                    // The desktop app hands a link that leaves Station to the
                    // computer's browser; a browser follows the anchor itself.
                    if (!hostOwnsExternalLinks() || !setup.keyUrl) return;
                    event.preventDefault();
                    void openExternalLink(setup.keyUrl);
                  }}
                >
                  {where}
                </a>
              ) : (
                where
              )}
            </li>
            <li>Create a new key.</li>
            <li>Paste it here. It is stored on this Station.</li>
          </ol>
        </>
      )}
      {askAddress && (
        <div className="editor-field">
          <label className="editor-label" htmlFor={addressId}>
            Address
          </label>
          <input
            id={addressId}
            className="editor-input"
            type="text"
            value={address}
            placeholder="e.g. http://localhost:8317/v1"
            onChange={(event) => setAddress(event.target.value)}
          />
        </div>
      )}
      {setup.needs === 'region' && (
        <div className="editor-field">
          <label className="editor-label" htmlFor={regionId}>
            Region
          </label>
          <input
            id={regionId}
            className="editor-input"
            type="text"
            value={region}
            placeholder="e.g. us-east-1"
            onChange={(event) => setRegion(event.target.value)}
          />
          <div className="editor-field-hint">
            Station uses the AWS sign-in already on this computer.
          </div>
        </div>
      )}
      {!keyless && (
        <div className="editor-field">
          <label className="editor-label" htmlFor={keyId}>
            {setup.needs === 'key' ? 'API key' : 'Key'}
          </label>
          <input
            id={keyId}
            className="editor-input"
            type="password"
            autoComplete="off"
            spellCheck={false}
            value={key}
            disabled={busy}
            aria-invalid={refusal ? true : undefined}
            aria-describedby={refusal ? errorId : undefined}
            placeholder="Paste the key"
            onChange={(event) => setKey(event.target.value)}
          />
        </div>
      )}
      {refusal && (
        <div id={errorId} className="editor-error" role="alert">
          {refusal}
        </div>
      )}

      <div className="add-provider__advanced">
        <DisclosureToggle
          expanded={advancedOpen}
          onToggle={() => setAdvancedOpen((open) => !open)}
        >
          Advanced
        </DisclosureToggle>
        {advancedOpen && (
          <div className="add-provider__advanced-fields">
            <div className="editor-field">
              <label className="editor-label" htmlFor={nameId}>
                Name
              </label>
              <input
                id={nameId}
                className="editor-input"
                type="text"
                value={name}
                onChange={(event) => setName(event.target.value)}
              />
            </div>
            {setup.type !== 'bedrock' && !askAddress && (
              <div className="editor-field">
                <label className="editor-label" htmlFor={addressId}>
                  Address
                </label>
                <input
                  id={addressId}
                  className="editor-input"
                  type="text"
                  value={address}
                  onChange={(event) => setAddress(event.target.value)}
                />
              </div>
            )}
            <div className="editor-field">
              <label className="editor-label" htmlFor={modelId}>
                Default model
              </label>
              <input
                id={modelId}
                className="editor-input"
                type="text"
                value={model}
                placeholder="e.g. glm-5.3"
                onChange={(event) => setModel(event.target.value)}
              />
              <div className="editor-field-hint">
                Station sends one short test message to it when the provider
                lists no models.
              </div>
            </div>
          </div>
        )}
      </div>
      <p className="provider-page__quiet">
        Nothing is saved until{' '}
        {keyless ? 'Station reaches it' : 'the key works'}.
      </p>
      <p className="provider-page__quiet">
        Your provider may charge for the short test message a check sends when
        it lists no models.
      </p>
      <div className="add-provider__actions">
        <Button
          type="submit"
          variant="primary"
          disabled={Boolean(missing)}
          pending={busy}
        >
          Check and add
        </Button>
        <Button onClick={onBack} disabled={busy}>
          Back
        </Button>
        {missing && <span className="provider-page__quiet">{missing}</span>}
      </div>
    </form>
  );
}

function VerifiedStep({
  way,
  saved,
  check,
}: {
  way: CatalogueWay;
  saved: ProviderConnection;
  check: ConnectionPreSaveCheck;
}) {
  const { navigate } = useNavigation();
  const listed = check.models.length;
  const first = check.models
    .slice(0, 2)
    .map((model) => model.name)
    .join(' and ');
  const isProxy = saved.config.isProxy === true;
  useCustomizeDetailHeader(
    useMemo(
      () => ({ title: saved.name, subtitle: way.desc }),
      [saved.name, way],
    ),
  );
  return (
    <div className="add-provider__verified">
      <div className="add-provider__proved" role="status">
        <p className="add-provider__proved-title">
          {`Connected. ${saved.name} answered${listed > 0 ? ` and listed ${listed} ${listed === 1 ? 'model' : 'models'}` : ''}.`}
        </p>
        <p className="provider-page__quiet">
          {[
            first ? `${first}${listed > 2 ? ' and more' : ''}.` : undefined,
            check.testMessage === 'sent'
              ? 'A short test message was sent to confirm.'
              : undefined,
          ]
            .filter(Boolean)
            .join(' ')}
        </p>
      </div>
      <PageGroup label="Use it for">
        <PageGroupList>
          <PageRow
            title="Station's own engine"
            description={
              first
                ? `${first.split(' and ')[0]} appears in the model picker for Station chats.`
                : 'Its models appear in the model picker for Station chats.'
            }
          />
          <PageRow
            title="Claude Code"
            description={
              isProxy
                ? "Not offered here: route it from Claude Code's page, once the proxy answers its format."
                : 'Not offered: Claude Code uses a proxy that answers its own format, not a plain key.'
            }
          />
          <PageRow
            title="OpenCode"
            description="OpenCode keeps its own provider setup. Add it in OpenCode itself."
          />
        </PageGroupList>
      </PageGroup>
      <div className="add-provider__actions">
        <Button
          variant="primary"
          onClick={() => navigate('/customize/providers')}
        >
          Done
        </Button>
        <Button onClick={() => navigate(`/customize/providers/${saved.id}`)}>
          Open provider page
        </Button>
      </div>
    </div>
  );
}

/**
 * Add a provider: choose a service, add its key, check it, then use it. The
 * key is checked before anything is saved, so a key that fails leaves no
 * half-made provider behind. This page replaces the Providers header's
 * "Add provider" action while it is open.
 */
export function AddProviderPage({
  saved,
  detected,
}: {
  saved: readonly ProviderConnection[];
  detected: { ollama?: boolean; bedrock?: boolean };
}) {
  const { navigate } = useNavigation();
  const engines = useEngineConnectionsQuery();
  const subscriptions = useSubscriptionProviders(engines.data ?? [], saved);
  const signedInEngines = useMemo(
    () => new Set(subscriptions.providers.map((entry) => entry.id)),
    [subscriptions.providers],
  );
  // A service found on this computer opens straight at its check.
  const [step, setStep] = useState<Step>(() => {
    const service =
      typeof window === 'undefined'
        ? null
        : new URLSearchParams(window.location.search).get('service');
    const found = everyWay().find(({ way }) => way.id === service)?.way;
    return found && !savedProviderFor(found, saved)
      ? { name: 'key', way: found }
      : { name: 'choose' };
  });
  const heading = useMemo(
    () => ({
      title: 'Add a provider',
      subtitle: 'Pick the service you pay for or run. Each shows the ways in.',
    }),
    [],
  );
  return (
    <div className="add-provider">
      {step.name === 'choose' ? (
        <AddProviderChoose
          heading={heading}
          saved={saved}
          detected={detected}
          signedInEngines={signedInEngines}
          onPick={(way, existing) => {
            if (way.setup.kind === 'engine') {
              // Signed in: its own page. Not yet: the engine's page, where the
              // sign-in is done, because the engine owns it.
              navigate(
                signedInEngines.has(way.setup.engineId)
                  ? `/customize/providers/signed-in/${way.setup.engineId}`
                  : `/customize/engines/${way.setup.engineId}`,
              );
              return;
            }
            if (existing) {
              navigate(`/customize/providers/${existing.id}`);
              return;
            }
            setStep({ name: 'key', way });
          }}
        />
      ) : (
        <>
          <Steps at={step.name === 'key' ? 1 : 2} />
          {step.name === 'key' ? (
            <KeyStep
              way={step.way}
              onBack={() => setStep({ name: 'choose' })}
              onVerified={(savedProvider, check) =>
                setStep({
                  name: 'verified',
                  way: step.way,
                  saved: savedProvider,
                  check,
                })
              }
            />
          ) : (
            <VerifiedStep
              way={step.way}
              saved={step.saved}
              check={step.check}
            />
          )}
        </>
      )}
    </div>
  );
}

function AddProviderChoose({
  heading,
  saved,
  detected,
  signedInEngines,
  onPick,
}: {
  heading: { title: string; subtitle: string };
  saved: readonly ProviderConnection[];
  detected: { ollama?: boolean; bedrock?: boolean };
  signedInEngines: ReadonlySet<string>;
  onPick: (way: CatalogueWay, existing?: { id: string }) => void;
}) {
  useCustomizeDetailHeader(heading);
  return (
    <>
      <Steps at={0} />
      <ChooseStep
        saved={saved}
        detected={detected}
        signedInEngines={signedInEngines}
        onPick={onPick}
      />
    </>
  );
}
