import {
  type AutomationActionsUnavailable,
  type AutomationDeliveryRecord,
  type AutomationEpisodeRecord,
  type AutomationPollRecord,
  type AutomationRule,
  type AutomationSourceProjection,
  admitsOutsideGitHubAuthors,
} from '@kontourai/station-contracts/automation';
import {
  useAutomationDeliveries,
  useAutomationEpisodes,
  useAutomationRules,
  useAutomationSources,
  useEnableAutomationSource,
  useRetryAutomationEpisode,
} from '@kontourai/station-sdk';
import { type ReactNode, useEffect, useState } from 'react';
import {
  AutomationStepList,
  TeamRunDetails,
  WhenAutomationSteps,
} from '../../components/AutomationStepList';
import { useAutomationNewItemsEnabled } from '../../components/automationNewItems';
import { Button } from '../../components/Button';
import { Empty, ErrorState, Skeleton } from '../../components/state';
import { errorText } from '../../utils/errorText';
import './AutomationsSection.css';
import { StatusChip } from '../../components/StatusChip';
import { OutcomeChip } from '../../components/WriteOutcome';
import {
  AUTOMATION_STREAM_REFRESH_MS,
  AutomationStreamRows,
  sourceHealth,
  sourceIsOn,
  streamStates,
} from './AutomationStreams';
import {
  AUTOMATION_TRIGGER_LABELS,
  automationApprovalWords,
  deliveryReasonWords,
} from './automationReasons';
import { SettingsSection } from './SettingsSection';
import { settingsRow } from './settings-catalog';

/**
 * GitHub automations (#4513): sources, rules, open episodes and recent
 * deliveries, read-only except "Retry episode". Honest counts: each heading's
 * count is the length of the list rendered under it, from the same array,
 * so a count can never disagree with what it links to. Each list is its own
 * read, so one failure leaves the others visible (a partial view).
 */

type Read<T> = {
  data: T | undefined;
  isLoading: boolean;
  isError: boolean;
  error: unknown;
  refetch: () => unknown;
};

// An older host refuses while its observations preview is off.
const PREVIEW_DISABLED = 'feature_preview_disabled';

function errorCode(error: unknown): string | undefined {
  return error && typeof error === 'object' && 'code' in error
    ? String((error as { code: unknown }).code)
    : undefined;
}

/** A `dispatch-task` rule's steps, when it has any. */
function ruleSteps(rule: AutomationRule) {
  return rule.action.kind === 'dispatch-task' ? rule.action.steps : undefined;
}

function AutomationList<T>({
  id,
  title,
  read,
  items,
  empty,
  render,
}: {
  id: string;
  title: string;
  read: Read<unknown>;
  items: readonly T[] | undefined;
  empty: string;
  render: (item: T) => ReactNode;
}) {
  const headingId = `automations-${id}`;
  return (
    <section className="automations__list" aria-labelledby={headingId}>
      <h4 id={headingId} className="automations__heading">
        {title}
        {items ? (
          <span className="automations__count"> · {items.length}</span>
        ) : null}
      </h4>
      {read.isLoading ? <Skeleton variant="line" /> : null}
      {read.isError ? (
        <ErrorState
          variant="compact"
          title={`${title} could not be read`}
          description={errorText(read.error)}
          action={<Button onClick={() => void read.refetch()}>Retry</Button>}
        />
      ) : null}
      {items && items.length === 0 ? (
        <Empty variant="compact" label={empty} />
      ) : null}
      {items && items.length > 0 ? (
        <ul className="automations__items">{items.map(render)}</ul>
      ) : null}
    </section>
  );
}

const STALLED: Record<AutomationActionsUnavailable['reason'], string> = {
  'projects-unreadable':
    'Automation Tasks are paused: Station cannot read its Projects. Pending runs start once it can.',
  unavailable:
    'Automation Tasks are paused: Station could not check their rules. Pending runs start once it can.',
};

/** Whether a Retry sent now could start the Agent. */
function retryCanStart(
  episode: AutomationEpisodeRecord,
  mayAct: boolean,
): boolean {
  return (
    mayAct &&
    !episode.retryNeedsRuleChange &&
    episode.startFailure !== 'task-not-canceled'
  );
}

/** Why the Agent did not start, and what helps now. */
function startFailedNote(
  episode: AutomationEpisodeRecord,
  rule: AutomationRule | undefined,
  mayAct: boolean,
): string {
  const agent = rule?.action.agentId ?? '';
  if (episode.startFailure === 'task-not-canceled')
    return 'The Agent did not start, and its Task could not be canceled. Cancel that Task before retrying.';
  if (episode.startFailure === 'step-wait-limit')
    return 'Not started: too many of this automation’s runs are waiting for an answer. Answer or end one, then retry.';
  if (episode.retryNeedsRuleChange)
    return episode.startFailure === 'agent-own-approval-required'
      ? `Agent ${agent} uses its own approval settings; set the rule's approval to the Agent's own, or change its Agent.`
      : `Agent ${agent} cannot take this approval setting. Retry returns when you change the rule's setting or its Agent.`;
  const why = 'The Agent did not start, so nothing ran.';
  return mayAct
    ? `${why} Retry is available.`
    : `${why} The rule is not live, so it cannot be retried.`;
}

function EpisodeRow({
  episode,
  rules,
  sources,
}: {
  episode: AutomationEpisodeRecord;
  rules: readonly AutomationRule[] | undefined;
  sources: readonly AutomationSourceProjection[] | undefined;
}) {
  const retry = useRetryAutomationEpisode();
  const rule = rules?.find((candidate) => candidate.id === episode.ruleId);
  const ruleName = rule?.name ?? episode.ruleId;
  const source = sources?.find((candidate) => candidate.id === rule?.sourceId);
  // The rule may act: live, on an enabled source that is not revoked. The
  // server still checks the grant when the retry is sent.
  const mayAct =
    rule?.mode === 'live' &&
    source?.enabled === true &&
    source.revokedAt === undefined;
  return (
    <li className="automations__item">
      <span>
        {ruleName} · episode {episode.episodeId} · {episode.attemptCount}/
        {episode.maxAttempts} attempts
      </span>
      <StatusChip tone={episode.state === 'open' ? 'neutral' : 'caution'}>
        {episode.state}
      </StatusChip>
      {episode.startFailed ? (
        <span className="automations__note" role="status">
          {startFailedNote(episode, rule, mayAct)}
        </span>
      ) : null}
      {episode.state === 'exhausted' ||
      (episode.startFailed && retryCanStart(episode, mayAct)) ? (
        <Button
          disabled={retry.isPending}
          aria-label={`Retry episode ${episode.episodeId} of ${ruleName}`}
          onClick={() =>
            retry.mutate({
              ruleId: episode.ruleId,
              episodeId: episode.episodeId,
            })
          }
        >
          Retry episode
        </Button>
      ) : null}
      {retry.isError ? (
        <span className="automations__note" role="status">
          {errorText(retry.error)}
        </span>
      ) : null}
    </li>
  );
}

/**
 * #5869: a source row's streams and health, with the new item triggers
 * preview on. Health counts only the streams armed now. A source that is
 * off looks at nothing, so its row's own status says all there is.
 */
function SourceStreams({
  source,
  rules,
  polls,
}: {
  source: AutomationSourceProjection;
  rules: readonly AutomationRule[];
  polls: readonly AutomationPollRecord[] | undefined;
}) {
  if (source.kind !== 'github-poll' || !sourceIsOn(source)) return null;
  const states = streamStates(
    source,
    rules,
    polls?.find((poll) => poll.sourceId === source.id),
  );
  const health = sourceHealth(states);
  return (
    <>
      {health ? (
        <StatusChip tone={health.tone}>{health.label}</StatusChip>
      ) : null}
      <AutomationStreamRows source={source} states={states} />
    </>
  );
}

export function AutomationsSection() {
  const newItems = useAutomationNewItemsEnabled();
  const sources = useAutomationSources();
  const rules = useAutomationRules();
  const episodes = useAutomationEpisodes();
  const deliveries = useAutomationDeliveries();
  const reads = [sources, rules, episodes, deliveries];
  // #5869: the stream rows report what the poller did since; read it again
  // while this section is on screen and the page is visible.
  const refetchDeliveries = deliveries.refetch;
  useEffect(() => {
    if (!newItems) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void refetchDeliveries();
    }, AUTOMATION_STREAM_REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [newItems, refetchDeliveries]);
  const previewOff = reads.some(
    (read) => read.isError && errorCode(read.error) === PREVIEW_DISABLED,
  );
  // A paused source (by the operator, or once when observations graduated)
  // is turned back on here.
  const enableSource = useEnableAutomationSource();
  const [turnOnFailure, setTurnOnFailure] = useState<{
    id: string;
    said: string;
  }>();
  const turnOn = (source: AutomationSourceProjection) => {
    const expectedFingerprint = sources.data?.configurationFingerprint;
    if (!expectedFingerprint) return;
    setTurnOnFailure(undefined);
    enableSource.mutate(
      { id: source.id, expectedFingerprint },
      {
        onError: (error) =>
          setTurnOnFailure({ id: source.id, said: errorText(error) }),
      },
    );
  };

  return (
    <SettingsSection
      icon="⟳"
      title="GitHub automations"
      id="section-github-automations"
    >
      <div {...settingsRow('github-automations')} tabIndex={-1}>
        {previewOff ? (
          <Empty
            variant="compact"
            label="GitHub automation observations are off"
            description="Turn them on in Feature previews to see sources, rules and deliveries."
          />
        ) : (
          <>
            <AutomationList<AutomationSourceProjection>
              id="sources"
              title="Sources"
              read={sources}
              items={sources.data?.sources}
              empty="No sources"
              render={(source) => (
                <li key={source.id} className="automations__item">
                  <span>
                    {source.name} · {source.repository}
                  </span>
                  <StatusChip tone={source.enabled ? 'positive' : 'neutral'}>
                    {source.revokedAt
                      ? 'revoked'
                      : source.enabled
                        ? 'enabled'
                        : 'paused'}
                  </StatusChip>
                  {!source.enabled && source.revokedAt === undefined ? (
                    <Button
                      variant="secondary"
                      size="sm"
                      disabled={
                        enableSource.isPending &&
                        enableSource.variables?.id === source.id
                      }
                      onClick={() => turnOn(source)}
                    >
                      Turn on
                    </Button>
                  ) : null}
                  {turnOnFailure?.id === source.id ? (
                    <OutcomeChip
                      tone="negative"
                      chip="Not turned on"
                      hover={`It said: ${turnOnFailure.said}`}
                    />
                  ) : null}
                  {newItems ? (
                    <SourceStreams
                      source={source}
                      rules={rules.data?.rules ?? []}
                      polls={deliveries.data?.polls}
                    />
                  ) : null}
                </li>
              )}
            />
            <AutomationList<AutomationRule>
              id="rules"
              title="Rules"
              read={rules}
              items={rules.data?.rules}
              empty="No rules"
              render={(rule) => (
                <li key={rule.id} className="automations__item">
                  <span>
                    {rule.name} ·{' '}
                    {newItems
                      ? `${AUTOMATION_TRIGGER_LABELS[rule.match.type]} · `
                      : ''}
                    {rule.action.kind}
                    {automationApprovalWords(rule.action)
                      ? ` · ${automationApprovalWords(rule.action)}`
                      : ''}
                    {ruleSteps(rule)
                      ? ` · ${ruleSteps(rule)?.length} steps`
                      : ''}
                  </span>
                  <StatusChip
                    tone={rule.mode === 'live' ? 'positive' : 'neutral'}
                  >
                    {rule.mode}
                  </StatusChip>
                  {newItems &&
                  admitsOutsideGitHubAuthors(
                    rule.match.type,
                    rule.match.where,
                  ) ? (
                    <StatusChip tone="caution">Outside authors</StatusChip>
                  ) : null}
                  {ruleSteps(rule) ? (
                    <WhenAutomationSteps>
                      <details className="automations__note">
                        <summary>
                          {rule.action.kind === 'dispatch-task' &&
                          rule.action.responsibility
                            ? 'Team and steps'
                            : 'Steps'}
                        </summary>
                        <TeamRunDetails
                          action={rule.action}
                          trigger={rule.match.type}
                          sourceId={rule.sourceId}
                          facts={rules.data?.teamRuns?.[rule.id]}
                        />
                        <AutomationStepList steps={ruleSteps(rule) ?? []} />
                      </details>
                    </WhenAutomationSteps>
                  ) : null}
                </li>
              )}
            />
            {episodes.data?.actionsUnavailable ? (
              <p className="automations__note" role="status">
                {STALLED[episodes.data.actionsUnavailable.reason]}
                {episodes.data.actionsUnavailable.detail
                  ? ` ${episodes.data.actionsUnavailable.detail}`
                  : ''}
              </p>
            ) : null}
            <AutomationList<AutomationEpisodeRecord>
              id="episodes"
              title="Open episodes"
              read={episodes}
              items={episodes.data?.episodes}
              empty="No open episodes"
              render={(episode) => (
                <EpisodeRow
                  key={`${episode.ruleId}:${episode.episodeId}`}
                  episode={episode}
                  rules={rules.data?.rules}
                  sources={sources.data?.sources}
                />
              )}
            />
            <AutomationList<AutomationDeliveryRecord>
              id="deliveries"
              title="Recent deliveries"
              read={deliveries}
              items={deliveries.data?.deliveries}
              empty="No deliveries yet"
              render={(delivery) => (
                <li key={delivery.deliveryKey} className="automations__item">
                  <span>{delivery.semanticKey}</span>
                  <StatusChip
                    tone={
                      delivery.outcome === 'started'
                        ? 'positive'
                        : delivery.outcome === 'failed' ||
                            delivery.outcome === 'refused'
                          ? 'negative'
                          : delivery.outcome === 'suppressed'
                            ? 'caution'
                            : 'neutral'
                    }
                  >
                    {delivery.reason
                      ? `${delivery.outcome} · ${newItems ? deliveryReasonWords(delivery.reason) : delivery.reason}`
                      : delivery.outcome === 'stopped'
                        ? 'stopped by a person'
                        : delivery.outcome}
                  </StatusChip>
                </li>
              )}
            />
          </>
        )}
      </div>
    </SettingsSection>
  );
}
