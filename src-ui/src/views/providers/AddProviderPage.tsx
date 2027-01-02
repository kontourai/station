import { currentDeviceNoun } from '@kontourai/station-connect/current-device';
import type {
  AgentConnectionView,
  ConnectionPreSaveCheck,
  ModelOption,
} from '@kontourai/station-contracts/tool';
import {
  useAwsProfilesQuery,
  useEngineConnectionsQuery,
} from '@kontourai/station-sdk';
import { useEngineAccountsQuery } from '@kontourai/station-sdk/engine-accounts';
import { randomCorrelationId } from '@kontourai/station-shared/random-id';
import { Field, Input, Select } from '@kontourai/ui/react';
import {
  type FormEvent,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Button } from '../../components/Button';
import '@kontourai/station-sdk/choice-tile.css';
import { DisclosureToggle } from '../../components/DisclosureToggle';
import { InlineLink } from '../../components/InlineLink';
import { BrandIcon } from '../../components/icons/BrandIcon';
import { CheckGlyph, WarningGlyph } from '../../components/icons/Glyph';
import { PageCallout, PageCalloutStack } from '../../components/PageCallout';
import { PageGroup, PageGroupList } from '../../components/PageGroup';
import { PageRow } from '../../components/PageRow';
import { StatusChip } from '../../components/StatusChip';
import { Empty } from '../../components/state';
import { Tag } from '../../components/Tag';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { useNavigation } from '../../contexts/NavigationContext';
import { useIsMobile } from '../../hooks/useIsMobile';
import {
  hostOwnsExternalLinks,
  openExternalLink,
} from '../../platform/openExternalLink';
import { joinNames } from '../../utils/joinNames';
import { modelOptionLabel } from '../../utils/modelCapabilities';
import { useCustomizeDetailHeader } from '../CustomizeSectionFrame';
import { filterProviderChoices } from '../provider-settings/providerChoiceSearch';
import type { ProviderConnection } from '../provider-settings/types';
import { capabilitiesForType } from '../provider-settings/utils';
import { HubIcon } from './HubIcon';
import { ProxyEngineRows } from './ProxyEngines';
import {
  type CatalogueGroup,
  type CatalogueWay,
  CUSTOM_ENDPOINT,
  everyWay,
  PROVIDER_CATALOGUE,
  savedProviderFor,
} from './provider-catalogue';
import {
  addFoundWords,
  addUnconfirmedWords,
  checkRefusalWords,
  shortReason,
} from './provider-check-words';
import { type Recheck, useProviderCheck } from './useProviderCheck';
import { useSubscriptionProviders } from './useSubscriptionProviders';
import './AddProviderPage.css';

type Step =
  | { name: 'choose' }
  | { name: 'key'; way: CatalogueWay }
  | {
      name: 'verified';
      way: CatalogueWay;
      /** The save response: the record Station holds, which carries no key. */
      saved: ProviderConnection;
      check: ConnectionPreSaveCheck;
      recheck: Recheck;
    };

/** The three steps, in plain words. The middle one names what is being added. */
function stepsFor(way?: CatalogueWay): readonly string[] {
  const needs = way?.setup.kind === 'connection' ? way.setup.needs : 'key';
  // A proxy or custom endpoint is its address first, then a key it may not need.
  const both = way?.setup.kind === 'connection' && way.setup.keyOptional;
  return [
    'Choose',
    both
      ? 'Address and key'
      : needs === 'address'
        ? 'Add address'
        : needs === 'region'
          ? 'Add region'
          : 'Add key',
    'Check and use',
  ];
}

/** The steps; the current one is named, the rest are dots on a narrow page. */
function Steps({ at, way }: { at: 0 | 1 | 2; way?: CatalogueWay }) {
  const phone = useIsMobile();
  return (
    <ol className="add-provider__steps" aria-label="Add a provider">
      {stepsFor(way).map((label, index) => (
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

/** Added by its own address: a hub, a proxy or a custom endpoint. */
function byAddress(way: CatalogueWay): boolean {
  return way.setup.kind === 'connection' && way.setup.askAddress === true;
}

/** "Hub", or "Hub 2" when that name is taken, so a second one can be told apart. */
function freeName(base: string, taken: readonly string[]): string {
  const used = new Set(taken.map((name) => name.trim().toLowerCase()));
  let name = base;
  for (let count = 2; used.has(name.toLowerCase()); count += 1)
    name = `${base} ${count}`;
  return name;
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
  // Colour is for health. "Added" says only that it is here.
  return (
    <StatusChip tone="neutral">
      {signedIn > 1 ? `Added · ${signedIn} accounts` : 'Added'}
    </StatusChip>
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
  const searchId = useId();
  const [query, setQuery] = useState('');
  const [showMore, setShowMore] = useState(false);
  const matches = useMemo(() => {
    if (!query.trim()) return null;
    return filterProviderChoices(query, everyWay(), ({ group, way }) => [
      way.name,
      way.desc,
      group.service,
      ...(way.finds ?? []),
    ]);
  }, [query]);

  const row = (way: CatalogueWay, group: CatalogueGroup) => {
    const existing = savedProviderFor(way, saved);
    const engineId =
      way.setup.kind === 'engine' ? way.setup.engineId : undefined;
    return (
      <PageRow
        key={way.id}
        icon={
          byAddress(way) ? (
            <HubIcon name={way.name} />
          ) : (
            <BrandIcon
              name={way.name}
              id={way.id}
              icon={group.brand ? `brand:${group.brand}` : undefined}
              size={24}
            />
          )
        }
        title={way.name}
        tag={way.tag ? <Tag>{way.tag}</Tag> : undefined}
        description={
          way.id === 'ollama' && detected.ollama && !existing
            ? `Found running ${currentDeviceNoun().onStationComputer} · no key needed`
            : way.desc
        }
        status={
          existing ? (
            <StatusChip tone="neutral">Added</StatusChip>
          ) : engineId && signedInEngines.has(engineId) ? (
            <SubscriptionStatus engineId={engineId} />
          ) : undefined
        }
        onSelect={() => onPick(way, existing)}
      />
    );
  };

  return (
    <div className="add-provider__choose page-measure">
      <Field label="Find a provider" htmlFor={searchId}>
        <Input
          id={searchId}
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder='e.g. "Claude", "LiteLLM", "Bedrock"'
        />
      </Field>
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
          <PageGroupList>
            {matches.map(({ way, group }) => row(way, group))}
          </PageGroupList>
        )
      ) : (
        PROVIDER_CATALOGUE.map((group) => (
          <PageGroup key={group.id} label={group.service}>
            <PageGroupList>
              {group.ways.map((way) => row(way, group))}
              {group.more &&
                (showMore ? (
                  group.more.map((way) => row(way, group))
                ) : (
                  <div className="add-provider__more">
                    <Button
                      size="sm"
                      variant="ghost"
                      tone="link"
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
            variant="ghost"
            tone="link"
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

type BedrockAuth = 'chain' | 'profile' | 'api-key';

/**
 * What the server speaks, as the person may state it. Detecting is the default:
 * the check asks the server which formats it answers.
 */
type ApiFormatChoice = 'detect' | 'openai' | 'anthropic';

const API_FORMAT_CHOICES: ReadonlyArray<{
  value: ApiFormatChoice;
  title: string;
  description: string;
}> = [
  {
    value: 'detect',
    title: 'Detect when I check',
    description: 'Station asks the server which formats it answers.',
  },
  {
    value: 'openai',
    title: 'OpenAI format',
    description:
      "Works for Station's own engine and, with Responses support, Codex.",
  },
  {
    value: 'anthropic',
    title: 'Anthropic format',
    description: 'Needed to route Claude Code through it.',
  },
];

/** Said under an address left empty, and what to put there. */
const EMPTY_ADDRESS_WORDS =
  "Add the server's address. It starts with http:// or https://.";

/** The refusal, and the field it belongs under. */
interface Refusal {
  field: 'key' | 'address' | 'region';
  words: string;
}

function KeyStep({
  way,
  savedNames,
  engineName,
  onBack,
  onVerified,
}: {
  way: CatalogueWay;
  /** The names in use, for one nobody typed. */
  savedNames: readonly string[];
  /** The engine whose page sent the person here. */
  engineName?: string;
  onBack: () => void;
  onVerified: (
    saved: ProviderConnection,
    check: ConnectionPreSaveCheck,
    recheck: Recheck,
  ) => void;
}) {
  const setup = way.setup.kind === 'connection' ? way.setup : null;
  const id = useRef(randomCorrelationId()).current;
  const keyId = useId();
  const addressId = useId();
  const modelId = useId();
  const nameId = useId();
  const regionId = useId();
  const formatName = useId();
  const authId = useId();
  const profileId = useId();
  const choiceId = useId();
  const addressNoteId = useId();
  const regionNoteId = useId();
  const keyNoteId = useId();
  const [key, setKey] = useState('');
  // Counts the refusals that emptied the key field; the button that had focus
  // is disabled by then, so focus moves to the field.
  const [keyEmptied, setKeyEmptied] = useState(0);
  const [address, setAddress] = useState(setup?.baseUrl ?? '');
  const [model, setModel] = useState('');
  const [region, setRegion] = useState('');
  const [authMode, setAuthMode] = useState<BedrockAuth>('chain');
  const [profile, setProfile] = useState('');
  // A proxy or custom endpoint is named by the person; the placeholder shows
  // how, and the name it would otherwise get is used when they leave it empty.
  const endpoint = Boolean(setup?.askAddress && setup.keyOptional);
  const fallbackName = endpoint
    ? freeName(way.id === 'proxy' ? 'Hub' : 'Custom endpoint', savedNames)
    : way.name;
  const [name, setName] = useState(endpoint ? '' : fallbackName);
  const [apiFormat, setApiFormat] = useState<ApiFormatChoice>('detect');
  const [addressTouched, setAddressTouched] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [refusal, setRefusal] = useState<Refusal | null>(null);
  /** A save whose reply was lost, and the provider found under its id, if any. */
  const [unconfirmed, setUnconfirmed] = useState<{
    found?: { id: string; name: string };
  } | null>(null);
  const { navigate } = useNavigation();
  const [choices, setChoices] = useState<ModelOption[] | null>(null);
  const [busy, setBusy] = useState(false);
  const { checkedSave } = useProviderCheck();
  const bedrock = setup?.type === 'bedrock';
  const awsProfiles = useAwsProfilesQuery({
    enabled: bedrock && authMode === 'profile',
  });
  const usesKey = setup?.needs === 'key' || (bedrock && authMode === 'api-key');
  // A server that needs no key (a local one) is added without one.
  const keyRequired = usesKey && !endpoint;
  const askAddress = Boolean(setup?.askAddress) || setup?.needs === 'address';
  const keyLabel = way.name.includes('Plan')
    ? 'Plan key'
    : bedrock
      ? 'Bedrock API key'
      : 'API key';

  useCustomizeDetailHeader(
    useMemo(() => ({ title: way.name, subtitle: way.desc }), [way]),
  );

  // Each thing still missing, said once, beside the disabled button.
  const addressEmpty =
    (askAddress || setup?.type === 'openai-compat') && !address.trim();
  const missing = addressEmpty
    ? 'Enter the address first.'
    : keyRequired && !key.trim()
      ? 'Paste the key first.'
      : setup?.needs === 'region' && !region.trim()
        ? 'Enter a region first.'
        : bedrock && authMode === 'profile' && !profile.trim()
          ? 'Choose an AWS profile first.'
          : choices && !model.trim()
            ? 'Choose a model first.'
            : null;

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!setup || busy) return;
    if (missing) {
      // Enter in a form whose button is disabled still says what is missing.
      setAddressTouched(true);
      return;
    }
    const hadKey = Boolean(key.trim());
    setRefusal(null);
    setUnconfirmed(null);
    setBusy(true);
    const config: Record<string, unknown> = {
      ...(address.trim() ? { baseUrl: address.trim() } : {}),
      ...(usesKey && key.trim() ? { apiKey: key.trim() } : {}),
      ...(model.trim() ? { defaultModel: model.trim() } : {}),
      ...(region.trim() ? { region: region.trim() } : {}),
      ...(bedrock && authMode !== 'chain' ? { authMode } : {}),
      ...(bedrock && authMode === 'profile' ? { profile: profile.trim() } : {}),
      ...(setup.proxy ? { isProxy: true } : {}),
      ...(endpoint ? { apiFormat } : {}),
    };
    const candidate: ProviderConnection = {
      id,
      kind: 'model',
      type: setup.type,
      name: name.trim() || fallbackName,
      enabled: true,
      capabilities: capabilitiesForType(setup.type),
      config,
      status: 'missing_prerequisites',
      prerequisites: [],
      lastCheckedAt: null,
    };
    try {
      // Nothing is saved until this passes: the check is the first thing sent.
      const outcome = await checkedSave(candidate, { isNew: true });
      // The attempt is over, so the key is spent, whatever it found: kept,
      // refused, unreachable, or a request that failed. The one exception is a
      // model to choose: that is the same attempt carrying on, and its retry
      // needs the key, which stays in this field (and nowhere else) until the
      // person has chosen and the check has run again.
      if (outcome.kind !== 'choose-model') {
        setKey('');
        if (outcome.kind !== 'cancelled') setKeyEmptied((count) => count + 1);
      }
      switch (outcome.kind) {
        case 'cancelled':
          return;
        case 'error':
          setRefusal({
            field: refusalField(false),
            words: outcome.message,
          });
          return;
        case 'refused': {
          if (outcome.check.status === 'catalog-unavailable')
            setAdvancedOpen(true);
          setRefusal({
            field: refusalField(outcome.check.status === 'unreachable'),
            words: checkRefusalWords(outcome.check, {
              name: way.name,
              address: address.trim(),
              hint: setup.refusalHint,
              keyless: !usesKey || !hadKey,
            }),
          });
          return;
        }
        case 'choose-model':
          setChoices(outcome.options);
          return;
        case 'unconfirmed':
          setUnconfirmed({ found: outcome.found });
          return;
        case 'saved':
          onVerified(outcome.saved, outcome.check, outcome.recheck);
          return;
        default:
          return;
      }
    } catch (error) {
      // Nothing may escape with the key still in the field.
      setKey('');
      throw error;
    } finally {
      setBusy(false);
    }
  }

  // Where a refusal is shown: the field the person can change to fix it. An
  // unreachable address is the address when there is one to edit; otherwise the
  // key; otherwise the address; and a way with none of those fields (Bedrock
  // with the default credentials or a named profile) shows it under Region.
  function refusalField(unreachable: boolean): Refusal['field'] {
    if (unreachable && askAddress) return 'address';
    if (usesKey) return 'key';
    if (askAddress) return 'address';
    return 'region';
  }

  // A refusal landed and the button that had focus may now be disabled (the
  // key was emptied): put focus on the field the refusal is under.
  const refusedField = refusal?.field;
  useEffect(() => {
    if (keyEmptied === 0 || busy || !refusedField) return;
    const target = { key: keyId, address: addressId, region: regionId }[
      refusedField
    ];
    document.getElementById(target)?.focus();
  }, [keyEmptied, busy, refusedField, keyId, addressId, regionId]);

  if (!setup) return null;
  const where = setup.keyWhere ?? 'Open the service and create an API key';
  const showWhere = usesKey && Boolean(setup.keyUrl || setup.keyWhere);
  // An address left empty is refused where it is typed, once the person has
  // been in the field, in words that say what goes there.
  const errorFor = (field: Refusal['field']) =>
    field === 'address' && askAddress && addressTouched && addressEmpty
      ? EMPTY_ADDRESS_WORDS
      : refusal?.field === field
        ? refusal.words
        : undefined;
  // Field replaces the hint with its error. Both use the same description
  // id so the input always points to the message the person can see.
  const refusalNote = (field: Refusal['field'], errorId: string) => {
    const words = errorFor(field);
    return words ? (
      <span id={errorId} role="alert">
        {words}
      </span>
    ) : undefined;
  };
  return (
    <form className="add-provider__key page-measure" onSubmit={submit}>
      {endpoint && engineName && (
        <p className="provider-page__quiet">
          {`For ${engineName}. Its chats go through this address only after you confirm it at the end.`}
        </p>
      )}
      {endpoint && (
        <Field label="Name" htmlFor={nameId}>
          <Input
            id={nameId}
            type="text"
            value={name}
            placeholder={
              way.id === 'proxy' ? 'e.g. CLIProxy' : 'e.g. Team gateway'
            }
            onChange={(event) => setName(event.target.value)}
          />
        </Field>
      )}
      {askAddress && (
        <Field
          label="Address"
          htmlFor={addressId}
          error={refusalNote('address', addressNoteId)}
          hint={
            endpoint ? (
              <span
                id={addressNoteId}
              >{`Station connects from its own computer. That’s where localhost points.${way.id === 'proxy' ? ' Try http://localhost:8317 for CLIProxyAPI or http://localhost:4000 for LiteLLM.' : ''}`}</span>
            ) : undefined
          }
        >
          <Input
            id={addressId}
            type="text"
            value={address}
            placeholder={`e.g. ${setup.baseUrl ?? 'http://localhost:8317'}`}
            invalid={Boolean(errorFor('address'))}
            aria-describedby={
              endpoint || errorFor('address') ? addressNoteId : undefined
            }
            onChange={(event) => setAddress(event.target.value)}
            onBlur={() => setAddressTouched(true)}
          />
        </Field>
      )}
      {setup.needs === 'region' && (
        <Field
          label="Region"
          htmlFor={regionId}
          error={refusalNote('region', regionNoteId)}
          hint={
            <span
              id={regionNoteId}
            >{`Station uses the AWS sign-in already ${currentDeviceNoun().onStationComputer}.`}</span>
          }
        >
          <Input
            id={regionId}
            type="text"
            value={region}
            placeholder="e.g. us-east-1"
            invalid={Boolean(errorFor('region'))}
            aria-describedby={regionNoteId}
            onChange={(event) => setRegion(event.target.value)}
          />
        </Field>
      )}
      {bedrock && (
        <Field label="Authentication" htmlFor={authId}>
          <Select
            id={authId}
            value={authMode}
            onChange={(event) => setAuthMode(event.target.value as BedrockAuth)}
          >
            <option value="chain">Default AWS credentials (recommended)</option>
            <option value="profile">Named AWS profile</option>
            <option value="api-key">Bedrock API key</option>
          </Select>
        </Field>
      )}
      {bedrock && authMode === 'profile' && (
        <Field
          label="AWS profile"
          htmlFor={profileId}
          hint={
            awsProfiles.data?.profiles.length === 0 ? (
              <span id={`${profileId}-hint`}>
                Add named profiles to ~/.aws/config on the computer Station runs
                on to choose one.
              </span>
            ) : undefined
          }
        >
          <Select
            id={profileId}
            aria-describedby={
              awsProfiles.data?.profiles.length === 0
                ? `${profileId}-hint`
                : undefined
            }
            value={profile}
            onChange={(event) => setProfile(event.target.value)}
          >
            <option value="">Choose a profile…</option>
            {(awsProfiles.data?.profiles ?? []).map((entry) => (
              <option key={entry} value={entry}>
                {entry}
              </option>
            ))}
          </Select>
        </Field>
      )}
      {usesKey && (
        <Field
          label={endpoint ? 'Key' : keyLabel}
          htmlFor={keyId}
          error={refusalNote('key', keyNoteId)}
          hint={
            <span id={keyNoteId}>
              {endpoint
                ? 'Station can use an address without a key. Claude Code and Codex can only be routed through one that has a key.'
                : "The key stays on this Station. Agents can't read it, and it never appears in chats."}
            </span>
          }
        >
          <Input
            id={keyId}
            type="password"
            autoComplete="off"
            spellCheck={false}
            value={key}
            disabled={busy}
            invalid={Boolean(errorFor('key'))}
            aria-describedby={keyNoteId}
            placeholder="Paste the key"
            onChange={(event) => setKey(event.target.value)}
          />
        </Field>
      )}
      {showWhere && (
        <section className="add-provider__where-find">
          <h3 className="add-provider__where-title">Where to find the key</h3>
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
            <li>Paste it in the field above.</li>
          </ol>
        </section>
      )}
      {choices && (
        <Field
          label="Default model"
          htmlFor={choiceId}
          hint={
            <span id={`${choiceId}-hint`}>
              More than one model is installed. Choose the one Station should
              use by default.
            </span>
          }
        >
          <Select
            id={choiceId}
            aria-describedby={`${choiceId}-hint`}
            value={model}
            onChange={(event) => setModel(event.target.value)}
          >
            <option value="">Choose an installed model…</option>
            {choices.map((option) => (
              <option key={option.id} value={option.id}>
                {modelOptionLabel(option, true)}
              </option>
            ))}
          </Select>
        </Field>
      )}

      <div className="page-disclosure">
        <DisclosureToggle
          expanded={advancedOpen}
          onToggle={() => setAdvancedOpen((open) => !open)}
        >
          Advanced
        </DisclosureToggle>
        {advancedOpen && (
          <div className="add-provider__advanced-fields">
            {endpoint && (
              <fieldset className="add-provider__format">
                <legend className="add-provider__format-title field__label">
                  What the server speaks
                </legend>
                {API_FORMAT_CHOICES.map((choice) => (
                  <label key={choice.value} className="choice-tile">
                    <input
                      type="radio"
                      name={formatName}
                      value={choice.value}
                      checked={apiFormat === choice.value}
                      onChange={() => setApiFormat(choice.value)}
                    />
                    <span>
                      <strong>{choice.title}</strong>
                      <small>{choice.description}</small>
                    </span>
                  </label>
                ))}
              </fieldset>
            )}
            {!endpoint && (
              <Field label="Name" htmlFor={nameId}>
                <Input
                  id={nameId}
                  type="text"
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                />
              </Field>
            )}
            {!bedrock && !askAddress && (
              <Field label="Address" htmlFor={addressId}>
                <Input
                  id={addressId}
                  type="text"
                  value={address}
                  onChange={(event) => setAddress(event.target.value)}
                />
              </Field>
            )}
            {!choices && (
              <Field
                label="Default model"
                htmlFor={modelId}
                hint={
                  <span id={`${modelId}-hint`}>
                    Station sends one short test message to it when the provider
                    lists no models.
                  </span>
                }
              >
                <Input
                  id={modelId}
                  aria-describedby={`${modelId}-hint`}
                  type="text"
                  value={model}
                  placeholder="e.g. glm-5.3"
                  onChange={(event) => setModel(event.target.value)}
                />
              </Field>
            )}
          </div>
        )}
      </div>
      {unconfirmed && (
        <PageCalloutStack>
          <PageCallout
            calloutId="provider-add-unconfirmed"
            tone="warning"
            role="alert"
            icon={<WarningGlyph />}
            ariaLabel="Station could not confirm the save"
            action={
              <Button
                size="sm"
                onClick={() =>
                  navigate(
                    unconfirmed.found
                      ? `/customize/providers/${unconfirmed.found.id}`
                      : '/customize/providers',
                  )
                }
              >
                {unconfirmed.found ? 'Open provider page' : 'Open Providers'}
              </Button>
            }
          >
            {unconfirmed.found
              ? addFoundWords(unconfirmed.found.name)
              : addUnconfirmedWords(name.trim() || fallbackName)}
          </PageCallout>
        </PageCalloutStack>
      )}
      <p className="provider-page__quiet">
        {usesKey && (!endpoint || key.trim())
          ? 'Nothing is saved until the key works.'
          : 'Nothing is saved until Station reaches it.'}{' '}
        {/* A category ("Hub or proxy") is not a name, so it is not quoted. */}
        {`${setup.askAddress ? 'If it' : `If ${way.name}`} lists no models, the check sends one short test message, which it may charge for.`}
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

/** "GLM 5.3 and GLM 5.3 Air": up to two names, then "and N more". */
function modelNames(
  models: ReadonlyArray<{ id: string; name: string }>,
): string {
  const shown = models.slice(0, 2).map((model) => modelOptionLabel(model));
  const rest = models.length - shown.length;
  return joinNames(rest > 0 ? [...shown, `${rest} more`] : shown);
}

function VerifiedStep({
  way,
  current,
  saved,
  check,
  recheck,
  engines,
  intended,
}: {
  way: CatalogueWay;
  current: ProviderConnection | undefined;
  saved: ProviderConnection;
  check: ConnectionPreSaveCheck;
  recheck: Recheck;
  /** `undefined` until they were read. */
  engines: readonly AgentConnectionView[] | undefined;
  /** The engine whose page sent the person here. */
  intended?: AgentConnectionView;
}) {
  const { navigate } = useNavigation();
  // Only Station can tell whether a saved key changed. Its current check
  // retires the format answers on edits, even if a key is still configured.
  const listsFormats = byAddress(way);
  const evidence = current?.readinessEvidence?.check;
  const turnedOff = listsFormats && current?.enabled === false;
  const confirmed =
    !turnedOff &&
    recheck.state === 'passed' &&
    (!listsFormats ||
      (current?.config.baseUrl === saved.config.baseUrl &&
        current?.config.apiFormat === saved.config.apiFormat &&
        evidence?.status === 'passed' &&
        !!evidence.formats));
  const routed =
    intended?.enabled && intended.config.proxyConnectionId === saved.id;
  const listed = listsFormats ? 0 : (check.modelCount ?? check.models.length);
  const names = listsFormats ? '' : modelNames(check.models);
  const stationRow = (
    <PageRow
      title="Station's own engine"
      description={
        listsFormats
          ? 'Choose a model from this provider in a Station chat.'
          : names
            ? `${names} ${listed > 1 ? 'appear' : 'appears'} in the model picker for Station chats.`
            : 'Its models appear in the model picker for Station chats.'
      }
    />
  );
  useCustomizeDetailHeader(
    useMemo(
      () => ({ title: saved.name, subtitle: way.desc }),
      [saved.name, way],
    ),
  );
  return (
    <div className="add-provider__verified page-measure">
      {confirmed ? (
        <PageCallout
          calloutId="provider-verified"
          tone="positive"
          filled
          icon={<CheckGlyph />}
          role="status"
          titleAs="h2"
          title={`Connected. ${saved.name} answered${listed > 0 ? ` and listed ${listed} ${listed === 1 ? 'model' : 'models'}` : ''}.`}
          ariaLabel="Provider checked"
        >
          {[
            names
              ? `${names}${listed > check.models.length ? ' and more' : ''}.`
              : undefined,
            !listsFormats && check.testMessage === 'sent'
              ? 'A short test message was sent to confirm.'
              : undefined,
          ]
            .filter(Boolean)
            .join(' ') || undefined}
        </PageCallout>
      ) : (
        <PageCallout
          calloutId={
            turnedOff ? 'provider-turned-off' : 'provider-saved-unconfirmed'
          }
          tone="warning"
          filled
          icon={<WarningGlyph />}
          role="alert"
          titleAs="h2"
          title={
            turnedOff
              ? `${current.name} is turned off.`
              : `${saved.name} is saved, but Station could not confirm it afterwards.`
          }
          ariaLabel={
            turnedOff ? 'Provider turned off' : 'Provider saved, not confirmed'
          }
        >
          {turnedOff ? (
            'Open the provider, select Enabled under Advanced and save before routing an engine through it.'
          ) : (
            <>
              {recheck.state === 'failed'
                ? (shortReason(recheck.reason) ??
                  'The connection check failed after saving.')
                : recheck.state === 'unknown'
                  ? 'Station received no result for the check after saving.'
                  : 'Station needs to check the saved address and its formats again.'}{' '}
              Open the provider and choose Retry check.
            </>
          )}
        </PageCallout>
      )}
      {confirmed && (
        <PageGroup label="What can use it">
          <PageGroupList>
            {!intended && stationRow}
            {listsFormats && current ? (
              <ProxyEngineRows
                provider={current}
                engines={engines}
                intended={intended?.id}
              />
            ) : (
              <>
                <PageRow
                  title="Claude Code"
                  status={<StatusChip tone="neutral">Not offered</StatusChip>}
                  description="Claude Code needs a provider that answers in Anthropic's format, through a proxy."
                />
                <PageRow
                  title="OpenCode"
                  status={<StatusChip tone="neutral">Not offered</StatusChip>}
                  description="OpenCode manages its providers. Ask its administrator to make changes there."
                />
              </>
            )}
            {intended && stationRow}
          </PageGroupList>
        </PageGroup>
      )}
      <div className="add-provider__actions">
        <Button
          variant={confirmed && (!intended || routed) ? 'primary' : 'secondary'}
          onClick={() =>
            navigate(
              intended
                ? `/customize/engines/${encodeURIComponent(intended.id)}`
                : '/customize/providers',
            )
          }
        >
          {intended ? `Back to ${intended.name}` : 'Done'}
        </Button>
        <Button
          variant={confirmed ? 'secondary' : 'primary'}
          onClick={() => navigate(`/customize/providers/${saved.id}`)}
        >
          {confirmed ? 'Open provider page' : 'Open provider'}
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
  // "Add a hub or proxy" on an engine's page names that engine. It stays the
  // one this is for; an id Station doesn't know says nothing.
  const [intendedId] = useState(() =>
    typeof window === 'undefined'
      ? null
      : new URLSearchParams(window.location.search).get('engine'),
  );
  const intended = engines.data?.find(
    (entry) =>
      entry.id === intendedId &&
      (entry.type === 'claude' || entry.type === 'codex'),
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
          <Steps at={step.name === 'key' ? 1 : 2} way={step.way} />
          {step.name === 'key' ? (
            <KeyStep
              way={step.way}
              savedNames={saved.map((provider) => provider.name ?? '')}
              engineName={intended?.name}
              onBack={() => setStep({ name: 'choose' })}
              onVerified={(savedProvider, check, recheck) =>
                setStep({
                  name: 'verified',
                  way: step.way,
                  saved: savedProvider,
                  check,
                  recheck,
                })
              }
            />
          ) : (
            <VerifiedStep
              way={step.way}
              saved={step.saved}
              current={saved.find((provider) => provider.id === step.saved.id)}
              check={step.check}
              recheck={step.recheck}
              engines={engines.data}
              intended={intended}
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
