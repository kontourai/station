import {
  type AgentConnectionView,
  ENGINE_PROXY_FORMAT,
  type ProviderApiFormat,
  type ProviderFormatAnswer,
} from '@kontourai/station-contracts/tool';
import { useSaveAgentConnectionMutation } from '@kontourai/station-sdk';
import { useState } from 'react';
import { Button } from '../../components/Button';
import { InlineLink } from '../../components/InlineLink';
import { AgentIcon } from '../../components/icons/AgentIcon';
import { BrandIcon } from '../../components/icons/BrandIcon';
import { managedEnvironmentLocked } from '../../components/ManagedEngineNotice';
import { ConfirmModal } from '../../components/modals/ConfirmModal';
import { PageGroup, PageGroupList } from '../../components/PageGroup';
import { PageRow } from '../../components/PageRow';
import { StatusChip } from '../../components/StatusChip';
import { OutcomeChip } from '../../components/WriteOutcome';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { useManagedPolicySummary } from '../../contexts/ManagedPolicyContext';
import {
  type ManagedEngineState,
  managedEngineState,
  managedEnginesView,
} from '../../hooks/useManagedEngines';
import { describeStationFailure } from '../../utils/stationFailure';
import {
  deriveConnectionHealth,
  modelHealthInput,
} from '../connections-hub/connection-health';
import {
  FORMAT_CHECK_FAILURE_WORDS,
  FORMAT_WORDS,
  formatsOf,
  needsFormatAsk,
  type ProxyEngine,
  proxyFormatRefusalWords,
  proxyRouteFor,
  routeConfig,
  routeImpactWords,
  useFormatCheck,
  useMayCheckFormats,
} from '../engines/engine-proxy-format';
import type { ProviderConnection } from '../provider-settings/types';
import { checkedWords } from './provider-rows';
import './ProxyEngines.css';

const ROUTED_ENGINES: ReadonlyArray<{ type: ProxyEngine; name: string }> = [
  { type: 'claude', name: 'Claude Code' },
  { type: 'codex', name: 'Codex' },
];

type Formats = Record<ProviderApiFormat, ProviderFormatAnswer>;

/** What the address found of one format, as the pill on its row. */
function answerChip(
  answer: ProviderFormatAnswer | undefined,
  state: {
    /** The last ask did not give an answer. */
    couldNotAsk: boolean;
    /** The provider cannot be asked (a keyless address, or one that failed). */
    askable: boolean;
  },
) {
  if (answer === 'answers')
    return <StatusChip tone="positive">Format supported</StatusChip>;
  if (answer === 'does-not-answer')
    return <StatusChip tone="neutral">Doesn't answer</StatusChip>;
  if (answer === 'unknown')
    return <StatusChip tone="caution">Couldn't confirm</StatusChip>;
  if (state.couldNotAsk)
    return <StatusChip tone="caution">Couldn't check</StatusChip>;
  return state.askable ? (
    <StatusChip tone="neutral">Not checked yet</StatusChip>
  ) : undefined;
}

/** The line under an engine's name: the format it needs, and when that was last seen. */
function needsWords(
  needs: ProviderApiFormat,
  answer: ProviderFormatAnswer | undefined,
  checkedAt: string | undefined,
): string {
  const base = `Needs ${FORMAT_WORDS[needs].name}`;
  if (answer === 'answers')
    return checkedAt ? `${base} · checked ${checkedWords(checkedAt)}` : base;
  if (answer === 'does-not-answer')
    return `${base}. Station doesn't translate between formats.`;
  return base;
}

const providerPath = (id: string) => `/customize/providers/${id}`;

/** What stands between an engine and this provider, whatever formats it answers. */
interface RouteBlock {
  chip: string;
  tone: 'caution' | 'neutral';
  words: string;
  /** Where the person puts it right. */
  fix?: { to: string; label: string };
}

/**
 * The first thing that is missing, provider first: an engine must never look
 * attachable because the address once answered its format. What is missing at
 * the engine is said only when the address could carry it (`answers`).
 */
function routeBlock({
  provider,
  engine,
  name,
  managed,
  failing,
  answers,
}: {
  provider: ProviderConnection;
  /** `null` when this Station has no such engine. */
  engine: AgentConnectionView | null;
  name: string;
  managed: ManagedEngineState | null;
  failing: boolean;
  answers: boolean;
}): RouteBlock | undefined {
  const page = providerPath(provider.id);
  if (managed?.disallowed || managedEnvironmentLocked(managed))
    return {
      chip: 'Managed',
      tone: 'neutral',
      words: `${managed?.organization} manages how ${name} connects.`,
    };
  if (!provider.enabled)
    return {
      chip: 'Turned off',
      tone: 'neutral',
      words: `${provider.name} is turned off. Turn it on before ${name} can use it.`,
      fix: { to: page, label: 'Open provider' },
    };
  if (failing)
    return {
      chip: 'Not confirmed',
      tone: 'caution',
      words: `${provider.name} didn't pass its last check. ${name} can use it once a check passes.`,
      fix: { to: page, label: 'Open provider' },
    };
  if (provider.config.apiKeyConfigured !== true)
    return {
      chip: 'Needs a key',
      tone: 'caution',
      words: `${name} can only use an address that has a key. Add one to ${provider.name}.`,
      fix: { to: page, label: 'Add a key' },
    };
  if (!answers) return undefined;
  if (!engine)
    return {
      chip: 'Not added',
      tone: 'neutral',
      words: `${name} isn't added to this Station.`,
      fix: { to: '/customize/engines', label: `Add ${name}` },
    };
  if (!engine.enabled)
    return {
      chip: 'Turned off',
      tone: 'neutral',
      words: `${name} is turned off. Turn it on before it can use ${provider.name}.`,
      fix: { to: `/customize/engines/${engine.id}`, label: `Open ${name}` },
    };
  return undefined;
}

/**
 * One provider's rows for the engines Station routes: Claude Code and Codex,
 * each with the format it needs and a pill for whether the address answers it,
 * and OpenCode, which Station cannot route. The proxy page and a custom
 * endpoint's page list them, and so does the step after adding an address, with
 * the answers its own check just found (`formats`). Station does no
 * translation, so a route is offered only once the address answers the engine's
 * format. Routing asks first: it changes every chat on the engine. Every saved
 * engine has its own row and is changed by its id, never as "the first of its
 * type".
 */
export function ProxyEngineRows({
  provider,
  engines,
  formats,
  couldNotAsk = false,
  onOwnPage = false,
  intended,
}: {
  provider: ProviderConnection;
  /** The id of the engine the person came from; its row comes first. */
  intended?: string;
  /** Shown on this provider's page, which needs no link to itself. */
  onOwnPage?: boolean;
  /** `undefined` until the engines were read: then nothing is said of them. */
  engines: readonly AgentConnectionView[] | undefined;
  /** The answers to show in place of the provider's stored ones. */
  formats?: Formats;
  /** The last ask for this provider did not give an answer. */
  couldNotAsk?: boolean;
}) {
  const requestScope = useHostRequestAuthorityScope();
  const canRoute = useMayCheckFormats() && !!requestScope;
  const managedEngines = managedEnginesView(useManagedPolicySummary());
  const save = useSaveAgentConnectionMutation({ requestScope });
  const owner = JSON.stringify([
    requestScope?.apiBase,
    requestScope?.authorityKey,
    provider.id,
    provider.config.baseUrl,
  ]);
  const [refusal, setRefusal] = useState<{
    owner: string;
    engine: string;
    words: string;
  }>();
  const [pending, setConfirming] = useState<{
    owner: string;
    id: string;
    type: ProxyEngine;
    name: string;
    from: unknown;
  } | null>(null);
  /** The engine routed from here a moment ago, for the word beside its row. */
  const [routed, setRouted] = useState<{ owner: string; engine: string }>();
  const stored = formatsOf(provider) ?? formats;
  const checkedAt = provider.readinessEvidence?.check?.formatsCheckedAt;
  const failing =
    deriveConnectionHealth(modelHealthInput(provider)).verdict === 'failing';
  const askable = provider.config.apiKeyConfigured === true && !failing;
  // One row per saved engine. Two of a type go by their own names.
  const rows = ROUTED_ENGINES.flatMap(
    ({
      type,
      name,
    }): Array<{
      type: ProxyEngine;
      name: string;
      engine?: AgentConnectionView;
    }> => {
      const saved = engines?.filter((entry) => entry.type === type) ?? [];
      return saved.length > 0
        ? saved.map((engine) => ({
            type,
            engine,
            name: saved.length > 1 ? engine.name : name,
          }))
        : [{ type, name }];
    },
  ).sort(
    (a, b) =>
      Number(b.engine?.id === intended) - Number(a.engine?.id === intended),
  );
  const usableBy = (type: ProxyEngine, name: string) =>
    proxyRouteFor(provider, type, name, { failing }, stored).state === 'usable';
  const blockOf = (
    type: ProxyEngine,
    name: string,
    engine: AgentConnectionView | undefined,
  ) =>
    engines &&
    routeBlock({
      provider,
      engine: engine ?? null,
      name,
      managed: managedEngineState(managedEngines, type),
      failing,
      answers: usableBy(type, name),
    });
  // The question closes unanswered when its engine is gone or can't use this
  // address any more.
  const asked =
    pending?.owner === owner
      ? engines?.find(
          (entry) => entry.id === pending.id && entry.type === pending.type,
        )
      : undefined;
  const confirming =
    pending &&
    asked &&
    canRoute &&
    asked.config.proxyConnectionId === pending.from &&
    usableBy(pending.type, pending.name) &&
    !blockOf(pending.type, pending.name, asked)
      ? pending
      : null;

  if (pending && !confirming) setConfirming(null);

  function route() {
    if (!confirming) return;
    const { type, name } = confirming;
    const engine = asked;
    setConfirming(null);
    setRefusal(undefined);
    if (!engine || !requestScope?.isCurrent()) return;
    save.mutate(
      {
        connection: {
          ...engine,
          config: routeConfig(engine.config, provider.id),
        },
        isNew: false,
      },
      {
        onSuccess: () => {
          if (requestScope.isCurrent()) setRouted({ owner, engine: engine.id });
        },
        onError: (error) => {
          if (!requestScope.isCurrent()) return;
          setRefusal({
            owner,
            engine: engine.id,
            words:
              proxyFormatRefusalWords(error, type, name) ??
              describeStationFailure(error).body,
          });
        },
      },
    );
  }

  return (
    <>
      {rows.map(({ type, name, engine }) => {
        const needs = ENGINE_PROXY_FORMAT[type];
        const answer = stored?.[needs];
        const decision = proxyRouteFor(
          provider,
          type,
          name,
          { failing },
          stored,
        );
        const inUse =
          engine?.enabled === true &&
          engine.config.proxyConnectionId === provider.id;
        const block = inUse ? undefined : blockOf(type, name, engine);
        const nowHere =
          inUse && routed?.owner === owner && routed.engine === engine.id;
        const refused =
          refusal?.owner === owner && engine && refusal.engine === engine.id
            ? refusal.words
            : undefined;
        return (
          <PageRow
            key={engine?.id ?? type}
            // The engine type is the id its icon is drawn from, as on "What uses it".
            icon={<AgentIcon agent={{ name, slug: type }} size={24} />}
            title={name}
            description={
              inUse
                ? `Every ${name} chat on this Station goes through ${provider.name}.`
                : (block?.words ?? needsWords(needs, answer, checkedAt))
            }
            status={
              nowHere ? (
                <OutcomeChip
                  tone="positive"
                  chip="In use"
                  hover={`${name} now goes through ${provider.name}.`}
                />
              ) : inUse ? (
                <StatusChip tone="neutral">In use</StatusChip>
              ) : block ? (
                <StatusChip tone={block.tone}>{block.chip}</StatusChip>
              ) : (
                answerChip(answer, { couldNotAsk, askable })
              )
            }
            control={
              inUse ? (
                <InlineLink
                  className="proxy-engine__link"
                  to={`/customize/engines/${engine?.id ?? type}`}
                >
                  Change
                </InlineLink>
              ) : block ? (
                block.fix &&
                !(onOwnPage && block.fix.to === providerPath(provider.id)) && (
                  <InlineLink className="proxy-engine__link" to={block.fix.to}>
                    {block.fix.label}
                  </InlineLink>
                )
              ) : // A route is offered only after the format check passes.
              decision.state === 'usable' && engine && canRoute ? (
                <Button
                  size="sm"
                  pending={
                    save.isPending &&
                    save.variables?.connection.id === engine.id
                  }
                  variant={engine.id === intended ? 'primary' : 'secondary'}
                  disabled={save.isPending}
                  onClick={() =>
                    setConfirming({
                      owner,
                      id: engine.id,
                      type,
                      name,
                      from: engine.config.proxyConnectionId,
                    })
                  }
                >
                  {`Route ${name} here`}
                </Button>
              ) : undefined
            }
          >
            {refused && (
              <p className="field__error" role="alert">
                {refused}
              </p>
            )}
          </PageRow>
        );
      })}
      <PageRow
        icon={
          <AgentIcon agent={{ name: 'OpenCode', slug: 'opencode' }} size={24} />
        }
        title="OpenCode"
        status={<StatusChip tone="neutral">Not offered</StatusChip>}
        description="OpenCode keeps its own provider setup. Station can't route it."
      />
      <ConfirmModal
        isOpen={confirming !== null}
        title={`Route ${confirming?.name ?? 'this engine'} through ${provider.name}?`}
        message={routeImpactWords(
          (confirming && asked?.config) ?? {},
          confirming?.name ?? 'engine',
          'hub',
        )}
        confirmLabel={`Route ${confirming?.name ?? 'it'} here`}
        cancelLabel="Cancel"
        variant="warning"
        onCancel={() => setConfirming(null)}
        onConfirm={route}
      />
    </>
  );
}

/**
 * "Engines that can use it" on an address's page: Station's own engine, then
 * each engine Station can route through the address. The answers are the ones
 * the server stored with the provider. Nothing is asked on its own: where none
 * are stored the page offers Check to the operator, and says "Not checked yet"
 * to everyone else.
 */
export function ProxyEngines({
  provider,
  engines,
}: {
  provider: ProviderConnection;
  engines: readonly AgentConnectionView[];
}) {
  const mayCheck = useMayCheckFormats();
  const { ask, pendingId, failures } = useFormatCheck();
  const failing =
    deriveConnectionHealth(modelHealthInput(provider)).verdict === 'failing';
  const formats = formatsOf(provider);
  const checkedAt = provider.readinessEvidence?.check?.formatsCheckedAt;
  const hasKey = provider.config.apiKeyConfigured === true;
  const asking = pendingId === provider.id;
  const failure = failures.get(provider.id);
  const askable = needsFormatAsk(provider, failing);
  const stationFormat = formats?.['openai-chat'];

  return (
    <PageGroup label="Engines that can use it">
      <PageGroupList>
        <PageRow
          icon={<BrandIcon name="Station" icon="brand:station" size={24} />}
          title="Station"
          description={needsWords('openai-chat', stationFormat, checkedAt)}
          status={answerChip(stationFormat, {
            couldNotAsk: failure !== undefined,
            askable: hasKey && !failing,
          })}
          control={
            askable && mayCheck ? (
              <Button
                size="sm"
                pending={asking}
                onClick={() => ask(provider.id)}
              >
                Check
              </Button>
            ) : undefined
          }
        />
        <ProxyEngineRows
          provider={provider}
          engines={engines}
          couldNotAsk={failure !== undefined}
          onOwnPage
        />
      </PageGroupList>
      {failure && (
        <p className="field__error" role="alert">
          {FORMAT_CHECK_FAILURE_WORDS[failure]}
        </p>
      )}
      {!hasKey && (
        <p className="provider-page__quiet">
          Engines can only be routed through a proxy that has a key.
        </p>
      )}
    </PageGroup>
  );
}
