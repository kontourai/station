import {
  type AgentConnectionView,
  ENGINE_PROXY_FORMAT,
} from '@kontourai/station-contracts/tool';
import {
  useCheckProviderFormatsMutation,
  useSaveAgentConnectionMutation,
} from '@kontourai/station-sdk';
import { useEffect, useRef, useState } from 'react';
import { Button } from '../../components/Button';
import { InlineLink } from '../../components/InlineLink';
import { AgentIcon } from '../../components/icons/AgentIcon';
import { BrandIcon } from '../../components/icons/BrandIcon';
import { PageGroup, PageGroupList } from '../../components/PageGroup';
import { PageRow } from '../../components/PageRow';
import { StatusChip } from '../../components/StatusChip';
import { describeStationFailure } from '../../utils/stationFailure';
import {
  deriveConnectionHealth,
  modelHealthInput,
} from '../connections-hub/connection-health';
import {
  FORMAT_WORDS,
  formatsOf,
  type ProxyEngine,
  proxyFormatRefusalWords,
  proxyRouteFor,
} from '../engines/engine-proxy-format';
import type { ProviderConnection } from '../provider-settings/types';
import { checkedWords } from './provider-rows';

const ROUTED_ENGINES: ReadonlyArray<{
  type: ProxyEngine;
  name: string;
  slug: string;
}> = [
  { type: 'claude', name: 'Claude Code', slug: 'claude-code' },
  { type: 'codex', name: 'Codex', slug: 'codex' },
];

/** What a proxy found of one format, in the words of a row. */
function answerWords(
  answer: string | undefined,
  engineName: string,
  checkedAt: string | undefined,
  asked: boolean,
): string {
  if (answer === 'answers')
    return `Yes${checkedAt ? ` · checked ${checkedWords(checkedAt)}` : ''}`;
  if (answer === 'does-not-answer') return `No · ${engineName} can't use it`;
  if (answer === 'unknown') return "Couldn't confirm";
  return asked ? "Couldn't check" : 'Checking…';
}

/**
 * "Engines that can use it": each engine Station can route through a proxy,
 * the format it needs, and whether this proxy answers it. Station does no
 * translation, so an engine is offered a route only once the proxy has been
 * asked and answers its format. The route is the same save the engine's own page
 * makes, and the server asks the proxy again before it keeps it.
 */
export function ProxyEngines({
  provider,
  engines,
}: {
  provider: ProviderConnection;
  engines: readonly AgentConnectionView[];
}) {
  const checkFormats = useCheckProviderFormatsMutation();
  const ask = useRef(checkFormats.mutateAsync);
  ask.current = checkFormats.mutateAsync;
  const formats = formatsOf(provider);
  const checkedAt = provider.readinessEvidence?.check?.formatsCheckedAt;
  const [couldNotAsk, setCouldNotAsk] = useState(false);
  const [refusal, setRefusal] = useState<{ engine: string; words: string }>();
  const save = useSaveAgentConnectionMutation();
  const failing =
    deriveConnectionHealth(modelHealthInput(provider)).verdict === 'failing';
  const hasKey = provider.config.apiKeyConfigured === true;
  const asked = useRef<string | null>(null);

  // The page asks once for a provider it has no answer for, then reads the
  // answer the server remembers.
  useEffect(() => {
    if (formats || failing || asked.current === provider.id) return;
    asked.current = provider.id;
    setCouldNotAsk(false);
    ask.current(provider.id).catch(() => setCouldNotAsk(true));
  }, [provider.id, formats, failing]);

  function route(engine: AgentConnectionView, type: ProxyEngine, name: string) {
    const config = { ...engine.config };
    delete config.env;
    delete config.configHome;
    delete config.defaultModel;
    config.proxyConnectionId = provider.id;
    setRefusal(undefined);
    save.mutate(
      { connection: { ...engine, config }, isNew: false },
      {
        onError: (error) =>
          setRefusal({
            engine: engine.id,
            words:
              proxyFormatRefusalWords(error, type, name) ??
              describeStationFailure(error).body,
          }),
      },
    );
  }

  const stationFormat = formats?.['openai-chat'];
  return (
    <PageGroup label="Engines that can use it">
      <PageGroupList>
        <PageRow
          icon={<BrandIcon name="Station" icon="brand:station" size={24} />}
          title="Station"
          description={`Needs ${FORMAT_WORDS['openai-chat'].name} · ${answerWords(stationFormat, 'Station', checkedAt, couldNotAsk)}`}
        />
        {ROUTED_ENGINES.map(({ type, name, slug }) => {
          const needs = ENGINE_PROXY_FORMAT[type];
          const engine = engines.find((entry) => entry.type === type);
          const answer = formats?.[needs];
          const decision = proxyRouteFor(provider, type, name, { failing });
          const inUse =
            engine?.enabled === true &&
            engine.config.proxyConnectionId === provider.id;
          return (
            <PageRow
              key={type}
              icon={<AgentIcon agent={{ name, slug }} size={24} />}
              title={name}
              description={
                <>
                  {`Needs ${FORMAT_WORDS[needs].name} · ${answerWords(answer, name, checkedAt, couldNotAsk)}`}
                  {refusal?.engine === engine?.id && refusal && (
                    <span role="alert" className="provider-page__quiet">
                      {' '}
                      {refusal.words}
                    </span>
                  )}
                </>
              }
              status={
                inUse ? (
                  <StatusChip tone="neutral">In use</StatusChip>
                ) : undefined
              }
              control={
                inUse ? (
                  <InlineLink to={`/customize/engines/${slug}`}>
                    Change
                  </InlineLink>
                ) : // A route is offered only after the format check passes.
                decision.state === 'usable' && engine ? (
                  <Button
                    size="sm"
                    pending={save.isPending}
                    onClick={() => route(engine, type, name)}
                  >
                    {`Route ${name} here`}
                  </Button>
                ) : undefined
              }
            />
          );
        })}
        <PageRow
          icon={
            <AgentIcon
              agent={{ name: 'OpenCode', slug: 'opencode' }}
              size={24}
            />
          }
          title="OpenCode"
          description="OpenCode keeps its own provider setup. Station can't route it."
        />
      </PageGroupList>
      {!hasKey && (
        <p className="provider-page__quiet">
          Engines can only be routed through a proxy that has a key.
        </p>
      )}
    </PageGroup>
  );
}
