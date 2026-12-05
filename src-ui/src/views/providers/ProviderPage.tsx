import type {
  AgentConnectionView,
  ConnectionCheckEvidence,
} from '@kontourai/station-contracts/tool';
import { type ReactNode, useId, useMemo, useState } from 'react';
import { getPathForView } from '../../app-shell/routing';
import { ActionRow } from '../../components/ActionRow';
import { Button } from '../../components/Button';
import { DisclosureToggle } from '../../components/DisclosureToggle';
import { AgentIcon } from '../../components/icons/AgentIcon';
import { BrandIcon } from '../../components/icons/BrandIcon';
import {
  CheckGlyph,
  RefreshGlyph,
  WarningGlyph,
} from '../../components/icons/Glyph';
import { PageCallout } from '../../components/PageCallout';
import { PageGroup, PageGroupList } from '../../components/PageGroup';
import { PageRow } from '../../components/PageRow';
import { PageSection } from '../../components/PageSection';
import { PageFrameActions } from '../../components/page-frame';
import { StatusChip } from '../../components/StatusChip';
import { Empty } from '../../components/state';
import { Tag } from '../../components/Tag';
import { modelProviderDisplayLabel } from '../../utils/modelProviderDisplay';
import { useCustomizeDetailHeader } from '../CustomizeSectionFrame';
import {
  deriveConnectionHealth,
  modelHealthInput,
} from '../connections-hub/connection-health';
import { connectionProblem } from '../connections-hub/connection-problems';
import { CustomizeDetailTitle } from '../customize/CustomizeDetailTitle';
import type { ProviderConnection } from '../provider-settings/types';
import { ProviderKeyFix } from './ProviderKeyFix';
import { ProviderUsage } from './ProviderUsage';
import {
  type ProviderUse,
  providerAttention,
  providerUses,
} from './provider-attention';
import { localModelRows, modelSizeWords } from './provider-kinds';
import {
  enginesRoutedThrough,
  keyFacts,
  providerBrand,
  providerPillTone,
  providerTag,
} from './provider-rows';
import './ProviderPage.css';

/** "10:42" today, "Nov 19, 16:05" before: when a check ran, in the reader's format. */
function checkedWords(checkedAt: string | null | undefined): string {
  const at = checkedAt ? Date.parse(checkedAt) : Number.NaN;
  if (!Number.isFinite(at)) return 'Not checked';
  const date = new Date(at);
  const today = new Date();
  const time = date.toLocaleTimeString(undefined, {
    hour: 'numeric',
    minute: '2-digit',
  });
  return date.toDateString() === today.toDateString()
    ? time
    : `${date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}, ${time}`;
}

/** The one line a closed "Technical detail" shows: "HTTP 401 from api.example.com at 10:42". */
function technicalSummary(
  check: ConnectionCheckEvidence,
  address: string | undefined,
): string {
  const status = /\bHTTP (\d{3})\b/.exec(check.reason ?? '')?.[1];
  let host: string | undefined;
  try {
    host = address ? new URL(address).host : undefined;
  } catch {
    host = undefined;
  }
  const at = checkedWords(check.checkedAt);
  return status
    ? `HTTP ${status}${host ? ` from ${host}` : ''} at ${at}`
    : `Checked ${at}`;
}

/** What the last check recorded, as it recorded it. */
function TechnicalDetail({
  check,
  address,
}: {
  check: ConnectionCheckEvidence;
  address: string | undefined;
}) {
  const [open, setOpen] = useState(false);
  const bodyId = useId();
  const lines = [
    `Check: ${check.status}`,
    check.checkedAt ? `Checked: ${check.checkedAt}` : null,
    check.source
      ? `From: ${check.source === 'explicit-test' ? 'a check you ran' : "Station's own look at its model list"}`
      : null,
    check.retrying ? 'Station is still retrying' : null,
    check.reason ? `The provider said: ${check.reason}` : null,
  ].filter((line): line is string => line !== null);
  return (
    <div className="page-disclosure provider-page__technical">
      <DisclosureToggle
        expanded={open}
        onToggle={() => setOpen((value) => !value)}
        controls={bodyId}
      >
        Technical detail
        <span className="provider-page__technical-summary">
          {' · '}
          {technicalSummary(check, address)}
        </span>
      </DisclosureToggle>
      {open && (
        <pre id={bodyId} className="provider-page__raw">
          {lines.join('\n')}
        </pre>
      )}
    </div>
  );
}

function UseRow({ use, failing }: { use: ProviderUse; failing: boolean }) {
  return (
    <PageRow
      icon={
        use.kind === 'engine' ? (
          <AgentIcon agent={{ name: use.name, slug: use.slug }} size={24} />
        ) : use.kind === 'station' ? (
          <BrandIcon name="Station" icon="brand:station" size={24} />
        ) : undefined
      }
      title={use.name}
      description={use.detail}
      status={
        failing ? <StatusChip tone="negative">Will fail</StatusChip> : undefined
      }
    />
  );
}

/** A local provider's models: what uses each, and the size on disk. */
function LocalModels({
  provider,
  agents,
}: {
  provider: ProviderConnection;
  agents: Parameters<typeof localModelRows>[0]['agents'];
}) {
  const options = Array.isArray(provider.config.modelOptions)
    ? (provider.config.modelOptions as Array<{
        id: string;
        name: string;
        sizeBytes?: number;
      }>)
    : [];
  const rows = localModelRows({ providerId: provider.id, options, agents });
  return (
    <PageSection title="Models" headingAs="h2">
      {rows.length === 0 ? (
        <p className="provider-page__quiet">
          Station lists the models once Ollama answers.
        </p>
      ) : (
        <ul className="provider-page__local-models">
          {rows.map((row) => (
            <li key={row.id}>
              <span className="provider-page__model-name">{row.name}</span>
              <span className="provider-page__quiet">
                {[
                  row.usedBy.length > 0
                    ? `Used by ${row.usedBy.join(', ')}`
                    : 'Not used yet',
                  row.sizeBytes !== undefined
                    ? modelSizeWords(row.sizeBytes)
                    : undefined,
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </span>
            </li>
          ))}
        </ul>
      )}
    </PageSection>
  );
}

function ProviderModels({ provider }: { provider: ProviderConnection }) {
  const options = Array.isArray(provider.config.modelOptions)
    ? (provider.config.modelOptions as Array<{ id: string; name: string }>)
    : [];
  return (
    <PageSection title="Models" headingAs="h2">
      {options.length > 0 ? (
        <ul className="provider-page__models">
          {options.map((model) => (
            <li key={model.id}>
              <span>{model.name || model.id}</span>
              {model.name && model.name !== model.id && (
                <code className="provider-page__model-id">{model.id}</code>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p className="provider-page__quiet">
          Station lists the models once the provider answers.
        </p>
      )}
    </PageSection>
  );
}

function ProviderConnectionFacts({
  provider,
  keyState,
  onReplace,
  keyFix,
}: {
  provider: ProviderConnection;
  keyState: 'rejected' | 'saved' | 'none' | 'not-used';
  onReplace: () => void;
  /** The checked key form, shown under the facts once Replace or Add is chosen. */
  keyFix?: ReactNode;
}) {
  const address =
    typeof provider.config.baseUrl === 'string' && provider.config.baseUrl
      ? provider.config.baseUrl
      : undefined;
  return (
    <PageSection title="Connection" headingAs="h2">
      <dl className="page-facts">
        <dt>Service</dt>
        <dd>{modelProviderDisplayLabel(provider.type)}</dd>
        {address && (
          <>
            <dt>Address</dt>
            <dd className="provider-page__address">{address}</dd>
          </>
        )}
        {keyState !== 'not-used' && (
          <>
            <dt>Key</dt>
            <dd>
              {keyState === 'rejected'
                ? 'Rejected'
                : keyState === 'saved'
                  ? 'Saved'
                  : 'None'}
              {' · '}
              <Button size="sm" variant="ghost" tone="link" onClick={onReplace}>
                {keyState === 'none' ? 'Add' : 'Replace'}
              </Button>
            </dd>
          </>
        )}
        <dt>Last check</dt>
        <dd>{checkedWords(provider.lastCheckedAt)}</dd>
      </dl>
      {keyFix}
      {provider.type !== 'ollama' && (
        <p className="provider-page__quiet provider-page__cost">
          A check asks for the model list. If there is none, Station sends one
          short test message, which your provider may charge for.
        </p>
      )}
    </PageSection>
  );
}

/**
 * One saved provider's page: what is wrong with it and the fix, what uses it,
 * the models it lists and how Station reaches it. When the last check failed
 * the notice leads, names what it stops and, for a key, asks for a new one
 * right there; the provider's own words stay folded under Technical detail.
 * The full settings form is under Advanced, for the fields that are not the fix.
 */
export function ProviderPage({
  provider,
  engines,
  agents,
  searchesWithIt,
  advanced,
  onRetryCheck,
  retrying,
  onDelete,
  deleting,
}: {
  provider: ProviderConnection;
  engines: readonly AgentConnectionView[];
  agents: Parameters<typeof providerUses>[0]['agents'];
  searchesWithIt: boolean;
  /** The settings form, drawn under Advanced. */
  advanced: ReactNode;
  onRetryCheck: () => void;
  retrying: boolean;
  onDelete: () => void;
  deleting: boolean;
}) {
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [replacing, setReplacing] = useState(false);
  /** When a replaced key was checked and kept, for the rest of this visit. */
  const [kept, setKept] = useState<Date | null>(null);
  const advancedId = useId();
  const noticeKeyId = useId();
  const routed = enginesRoutedThrough(engines, provider.id);
  const tag = providerTag(provider, routed);
  const kind: 'local' | 'proxy' | 'key' =
    provider.type === 'ollama' ? 'local' : tag === 'Proxy' ? 'proxy' : 'key';
  const health = deriveConnectionHealth(modelHealthInput(provider));
  const route = getPathForView({
    type: 'connections-model-edit',
    id: provider.id,
  })!;
  const problem = connectionProblem(health, {
    kind: 'provider',
    id: provider.id,
    name: provider.name,
    route,
  });
  const check = provider.readinessEvidence?.check;
  const uses = useMemo(
    () => providerUses({ provider, engines, agents, searchesWithIt }),
    [provider, engines, agents, searchesWithIt],
  );
  const attention = providerAttention({ provider, problem, check, uses });
  /**
   * "Replace" never opens the settings form, which keeps a key unchecked. With
   * the notice asking for a key it moves to that field; otherwise it opens the
   * same checked form under the facts.
   */
  function replaceKey() {
    if (attention?.askForKey) {
      document.getElementById(noticeKeyId)?.focus();
      return;
    }
    setReplacing(true);
  }
  const tone = providerPillTone(provider);
  const keyState: 'rejected' | 'saved' | 'none' | 'not-used' =
    provider.type === 'ollama'
      ? 'not-used'
      : check?.status === 'failed' && provider.config.apiKeyConfigured === true
        ? 'rejected'
        : provider.config.apiKeyConfigured === true
          ? 'saved'
          : provider.type === 'bedrock'
            ? 'not-used'
            : 'none';
  const address =
    typeof provider.config.baseUrl === 'string'
      ? provider.config.baseUrl
      : undefined;

  const description = useMemo(() => keyFacts(provider), [provider]);
  const name = provider.name || provider.type;
  const brand = providerBrand(provider.type);
  const detail = useMemo(
    () => ({
      title: (
        <CustomizeDetailTitle
          icon={
            <BrandIcon
              name={name}
              id={provider.type}
              icon={brand ? `brand:${brand}` : undefined}
              size={24}
            />
          }
          name={name}
          status={<StatusChip tone={tone}>{health.label}</StatusChip>}
          tag={tag && <Tag>{tag}</Tag>}
        />
      ),
      subtitle: description,
    }),
    [name, provider.type, brand, description, tone, health.label, tag],
  );
  useCustomizeDetailHeader(detail);

  return (
    <div className="provider-page">
      <PageFrameActions>
        <ActionRow
          primary={
            <Button onClick={onRetryCheck} pending={retrying}>
              <RefreshGlyph /> Retry check
            </Button>
          }
          overflow={[
            {
              key: 'delete',
              label: 'Delete provider',
              tone: 'danger',
              disabled: deleting,
              onSelect: onDelete,
            },
          ]}
          overflowLabel="More provider actions"
        />
      </PageFrameActions>
      <div className="page-columns">
        <div className="page-columns__main">
          {!attention && kept && (
            <PageCallout
              calloutId={`provider-key-kept-${provider.id}`}
              tone="positive"
              filled
              icon={<CheckGlyph />}
              role="alert"
              titleAs="h2"
              title="The new key works"
              ariaLabel="Key saved"
            >
              {`Station checked it and saved it at ${checkedWords(kept.toISOString())}.`}
            </PageCallout>
          )}
          {attention && (
            <PageCallout
              calloutId={`provider-attention-${provider.id}`}
              tone={tone === 'negative' ? 'error' : 'warning'}
              filled
              icon={<WarningGlyph />}
              titleAs="h2"
              title={attention.title}
              ariaLabel={`${provider.name} needs you`}
            >
              <p className="provider-page__notice">{attention.body}</p>
              {attention.askForKey && (
                <ProviderKeyFix
                  provider={provider}
                  fieldId={noticeKeyId}
                  onKept={setKept}
                />
              )}
            </PageCallout>
          )}
          <PageGroup label="What uses it">
            {uses.length === 0 ? (
              <Empty
                variant="compact"
                label="Nothing uses it yet"
                description="Engines and agents that pick this provider show here."
              />
            ) : (
              <PageGroupList>
                {uses.map((use) => (
                  <UseRow
                    key={use.key}
                    use={use}
                    failing={Boolean(attention) && tone === 'negative'}
                  />
                ))}
              </PageGroupList>
            )}
          </PageGroup>
          {check &&
            check.status !== 'passed' &&
            check.status !== 'not-checked' && (
              <TechnicalDetail check={check} address={address} />
            )}
          <div className="page-disclosure">
            <DisclosureToggle
              expanded={advancedOpen}
              onToggle={() => setAdvancedOpen((value) => !value)}
              controls={advancedId}
            >
              Advanced
            </DisclosureToggle>
            {advancedOpen && <div id={advancedId}>{advanced}</div>}
          </div>
        </div>
        <aside className="page-columns__aside">
          {kind === 'local' ? (
            <LocalModels provider={provider} agents={agents} />
          ) : (
            <ProviderModels provider={provider} />
          )}
          {kind !== 'key' && <ProviderUsage provider={provider} kind={kind} />}
          <ProviderConnectionFacts
            provider={provider}
            keyState={keyState}
            onReplace={replaceKey}
            keyFix={
              replacing && !attention?.askForKey ? (
                <ProviderKeyFix
                  provider={provider}
                  onKept={(at) => {
                    setKept(at);
                    setReplacing(false);
                  }}
                />
              ) : undefined
            }
          />
        </aside>
      </div>
    </div>
  );
}
