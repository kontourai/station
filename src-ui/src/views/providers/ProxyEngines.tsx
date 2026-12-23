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
import { ConfirmModal } from '../../components/modals/ConfirmModal';
import { PageGroup, PageGroupList } from '../../components/PageGroup';
import { PageRow } from '../../components/PageRow';
import { StatusChip } from '../../components/StatusChip';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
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
  useFormatCheck,
  useMayCheckFormats,
} from '../engines/engine-proxy-format';
import type { ProviderConnection } from '../provider-settings/types';
import { checkedWords } from './provider-rows';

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
    return <StatusChip tone="positive">Answers</StatusChip>;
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

/**
 * One provider's rows for the engines Station routes: Claude Code and Codex,
 * each with the format it needs and a pill for whether the address answers it,
 * and OpenCode, which Station cannot route. The proxy page and a custom
 * endpoint's page list them, and so does the step after adding an address, with
 * the answers its own check just found (`formats`). Station does no
 * translation, so a route is offered only once the address answers the engine's
 * format. Routing asks first: it changes every chat on the engine.
 */
export function ProxyEngineRows({
  provider,
  engines,
  formats,
  couldNotAsk = false,
}: {
  provider: ProviderConnection;
  engines: readonly AgentConnectionView[];
  /** The answers to show in place of the provider's stored ones. */
  formats?: Formats;
  /** The last ask for this provider did not give an answer. */
  couldNotAsk?: boolean;
}) {
  const requestScope = useHostRequestAuthorityScope();
  const save = useSaveAgentConnectionMutation({ requestScope });
  const owner = JSON.stringify([
    requestScope?.apiBase,
    requestScope?.authorityKey,
    provider.id,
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
  } | null>(null);
  const confirming = pending?.owner === owner ? pending : null;
  const stored = formats ?? formatsOf(provider);
  const checkedAt = provider.readinessEvidence?.check?.formatsCheckedAt;
  const failing =
    deriveConnectionHealth(modelHealthInput(provider)).verdict === 'failing';
  const askable = provider.config.apiKeyConfigured === true && !failing;

  function route() {
    if (!confirming) return;
    const { id, type, name } = confirming;
    setConfirming(null);
    setRefusal(undefined);
    if (!requestScope?.isCurrent()) return;
    const engine = engines.find(
      (entry) => entry.id === id && entry.type === type,
    );
    if (
      !engine ||
      proxyRouteFor(provider, type, name, { failing }, stored).state !==
        'usable'
    )
      return;
    save.mutate(
      {
        connection: {
          ...engine,
          config: routeConfig(engine.config, provider.id),
        },
        isNew: false,
      },
      {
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
      {ROUTED_ENGINES.map(({ type, name }) => {
        const needs = ENGINE_PROXY_FORMAT[type];
        const engine = engines.find((entry) => entry.type === type);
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
        const refused =
          refusal?.owner === owner && engine && refusal.engine === engine.id
            ? refusal.words
            : undefined;
        return (
          <PageRow
            key={type}
            // The engine type is the id its icon is drawn from, as on "What uses it".
            icon={<AgentIcon agent={{ name, slug: type }} size={24} />}
            title={name}
            description={needsWords(needs, answer, checkedAt)}
            status={
              inUse ? (
                <StatusChip tone="neutral">In use</StatusChip>
              ) : (
                answerChip(answer, { couldNotAsk, askable })
              )
            }
            control={
              inUse ? (
                <InlineLink to={`/customize/engines/${engine?.id ?? type}`}>
                  Change
                </InlineLink>
              ) : // A route is offered only after the format check passes.
              decision.state === 'usable' && engine ? (
                <Button
                  size="sm"
                  pending={
                    save.isPending &&
                    save.variables?.connection.id === engine.id
                  }
                  disabled={!requestScope}
                  onClick={() =>
                    setConfirming({ owner, id: engine.id, type, name })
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
        message={`This affects every ${confirming?.name ?? 'engine'} chat on this Station, including ones already open. ${confirming?.name ?? 'The engine'}'s own sign-in and custom settings stop being used.`}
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
