import { STATION_AGENT_ID } from '@kontourai/station-contracts/agent-identity';
import type {
  AgentConnectionView,
  ConnectionConfig,
} from '@kontourai/station-contracts/tool';
import {
  useACPConnectionsQuery,
  useEngineConnectionsQuery,
  useIntegrationsQuery,
  useModelConnectionsQuery,
  useReconnectIntegrationMutation,
  useTestModelConnectionMutation,
} from '@kontourai/station-sdk';
import { type ReactNode, useId } from 'react';
import { showChatPageOrDock } from '../../app-shell/chat-placement';
import { APP_DESTINATION_REGISTRY } from '../../app-shell/destination-registry';
import { selectFirstChatTarget } from '../../components/agent-selection-policy';
import { Button } from '../../components/Button';
import { InlineLink } from '../../components/InlineLink';
import { CheckGlyph, WarningGlyph } from '../../components/icons/Glyph';
import { PageCallout } from '../../components/PageCallout';
import { PageGroup } from '../../components/PageGroup';
import { destinationIcon } from '../../components/project-sidebar/destination-icons';
import { StatusChip } from '../../components/StatusChip';
import { ErrorState, LastingState } from '../../components/state';
import { useAgents, useAgentsLoaded } from '../../contexts/AgentsContext';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import {
  useNavigation,
  useNavigationActions,
} from '../../contexts/NavigationContext';
import { useManagedEngineStateFor } from '../../hooks/useManagedEngines';
import { useSetEngineEnabled } from '../../hooks/useSetEngineEnabled';
import { dispatchNewChatIntent } from '../../lib/newChatIntent';
import type { ConnectionProblem } from '../connections-hub/connection-problems';
import { CHECK_SENDS, type EngineRepair } from '../engines/engine-repair';
import {
  nothingCanStartWords,
  stationEngineCanRun,
} from '../engines/engine-rows';
import { useEngineRepair } from '../engines/useEngineRepair';
import type { ProviderConnection } from '../provider-settings/types';
import { STATION_PATH } from '../station/station-sections';
import { AskStationButton } from './AskStationButton';
import { CUSTOMIZE_ITEM_GLYPHS } from './customize-glyphs';
import { NewChatDefaultLine } from './NewChatDefaultLine';
import { PinToggle } from './PinToggle';
import { type CustomizeItem, useCustomizeGroups } from './useCustomizeGroups';
import {
  useCustomizeSummaries,
  useEveryEngineOff,
  useSignedInEngineNames,
} from './useCustomizeSummaries';
import './customize.css';
import { listNames } from '../../utils/phrases';

const APPS_PATH = APP_DESTINATION_REGISTRY.get('plugins')!.route;

/**
 * The one next step on each card when nothing is wrong. Engines has none: an
 * engine is added from its own page, and the card's Open goes there.
 */
const NEXT_STEP: Readonly<
  Record<string, { label: string; route: string } | undefined>
> = {
  agents: { label: 'New agent', route: '/agents/new' },
  skills: { label: 'Browse skills', route: '/skills?tab=browse' },
  providers: { label: 'Add a provider', route: '/customize/providers/new' },
  tools: { label: 'Add tool server', route: '/customize/tools/new' },
  knowledge: { label: 'Set up search', route: '/customize/knowledge' },
};

type Check = NonNullable<ConnectionProblem['fix']['check']>;

/** A fix that runs on the card: "Checking…" while it runs, then the new state. */
function CheckButton({
  label,
  words,
  note,
  pending,
  failed,
  run,
}: {
  label: string;
  words: string;
  /** What pressing it does that the label doesn't say. */
  note?: string;
  pending: boolean;
  failed: boolean;
  run: () => void;
}) {
  const noteId = useId();
  return (
    <>
      <button
        type="button"
        className="customize-card__fix"
        aria-describedby={note ? noteId : undefined}
        disabled={pending}
        aria-label={pending ? 'Checking…' : `${label}, ${words}`}
        onClick={run}
      >
        {pending ? 'Checking…' : label}
      </button>
      {note && (
        <LastingState>
          <span id={noteId} className="customize-card__fix-note">
            {note}
          </span>
        </LastingState>
      )}
      {failed ? (
        <span className="customize-card__fix-error" role="status">
          Couldn't run the check.
        </span>
      ) : null}
    </>
  );
}

function EngineCheck({
  id,
  label,
  words,
  route,
  repair = 'connect',
}: ProblemFixProps) {
  const connections = useACPConnectionsQuery();
  const requestScope = useHostRequestAuthorityScope();
  const repairing = useEngineRepair(requestScope);
  // A message goes to any engine the same way.
  if (repair === 'check')
    return (
      <CheckButton
        label={label}
        words={words}
        note={CHECK_SENDS}
        pending={repairing.pending}
        failed={repairing.failed}
        run={() => repairing.run('check', { id, acp: false })}
      />
    );
  // An unreadable list doesn't mean this engine can't be checked from here:
  // offer the read's own Retry rather than sending the person somewhere else.
  if (connections.isError)
    return (
      <button
        type="button"
        className="customize-card__fix"
        aria-label={`Retry reading engines, ${words}`}
        onClick={() => void connections.refetch()}
      >
        Retry
      </button>
    );
  if (!connections.data)
    return (
      <button
        type="button"
        className="customize-card__fix"
        aria-busy="true"
        disabled
      >
        {label}
      </button>
    );
  // Only an engine added as an ACP connection can be re-probed from here; any
  // other engine's check is on its own page.
  if (
    !requestScope ||
    !connections.data.some((connection) => connection.id === id)
  )
    return (
      <InlineLink to={route} label={`${label}, ${words}`}>
        {label}
      </InlineLink>
    );
  return (
    <CheckButton
      label={label}
      words={words}
      pending={repairing.pending}
      failed={repairing.failed}
      run={() => repairing.run('connect', { id, acp: true })}
    />
  );
}

function ProviderCheck({ id, label, words }: ProblemFixProps) {
  const test = useTestModelConnectionMutation();
  return (
    <CheckButton
      label={label}
      words={words}
      pending={test.isPending}
      failed={test.isError}
      run={() => test.mutate(id)}
    />
  );
}

function ToolCheck({ id, label, words }: ProblemFixProps) {
  const reconnect = useReconnectIntegrationMutation();
  return (
    <CheckButton
      label={label}
      words={words}
      pending={reconnect.isPending}
      failed={reconnect.isError}
      run={() => reconnect.mutate(id)}
    />
  );
}

interface ProblemFixProps {
  id: string;
  label: string;
  words: string;
  route: string;
  /** What an engine's button does. */
  repair?: EngineRepair;
}

const CHECKS: Record<Check['kind'], (props: ProblemFixProps) => ReactNode> = {
  engine: EngineCheck,
  provider: ProviderCheck,
  tool: ToolCheck,
};

/** The fix beside a problem: run on the card, or a link to where it is done. */
function ProblemFix({ problem }: { problem: ConnectionProblem }) {
  const { check, label, route } = problem.fix;
  if (check) {
    const Run = CHECKS[check.kind];
    return (
      <Run
        id={check.id}
        label={label}
        words={problem.words}
        route={route}
        repair={check.kind === 'engine' ? check.repair : undefined}
      />
    );
  }
  return (
    <InlineLink to={route} label={`${label}, ${problem.words}`}>
      {label}
    </InlineLink>
  );
}

function TurnOffButton({
  connection,
  words,
  locked,
}: {
  connection: AgentConnectionView;
  words: string;
  locked: boolean;
}) {
  const { setEnabled, pendingId, error } = useSetEngineEnabled();
  return (
    <>
      <button
        type="button"
        className="customize-card__fix"
        disabled={locked || pendingId !== null}
        aria-label={`Turn off, ${words}`}
        onClick={() => void setEnabled(connection, false)}
      >
        {pendingId ? 'Turning off…' : 'Turn off'}
      </button>
      {error && (
        <span className="customize-card__fix-error" role="status">
          Couldn't turn it off.
        </span>
      )}
    </>
  );
}

function CustomizeCardShell({
  icon,
  label,
  route,
  summary,
  status,
  children,
  trailing,
}: {
  icon: ReactNode;
  label: string;
  route: string;
  summary: string | null;
  status?: ReactNode;
  children?: ReactNode;
  trailing?: ReactNode;
}) {
  return (
    <li
      className={
        status ? 'customize-card customize-card--attention' : 'customize-card'
      }
    >
      <span className="customize-card__icon" aria-hidden="true">
        {icon}
      </span>
      <div className="customize-card__body">
        <h3 className="customize-card__title">
          <InlineLink to={route}>{label}</InlineLink>
          {status}
        </h3>
        {summary && <p className="customize-card__summary">{summary}</p>}
        {children}
      </div>
      {trailing}
    </li>
  );
}

function CustomizeLinkCard(props: {
  icon: ReactNode;
  label: string;
  route: string;
  summary: string;
}) {
  return <CustomizeCardShell {...props} />;
}

function CustomizeCard({
  item,
  summary,
  engines,
  managedStateFor,
}: {
  item: CustomizeItem;
  summary: string | null;
  engines: readonly AgentConnectionView[];
  managedStateFor: ReturnType<typeof useManagedEngineStateFor>;
}) {
  const next = NEXT_STEP[item.id];
  return (
    <CustomizeCardShell
      icon={item.icon}
      label={item.label}
      route={item.route}
      summary={summary}
      status={
        item.needsAttention ? (
          <StatusChip tone="caution">
            {item.problems.length} needs you
          </StatusChip>
        ) : undefined
      }
      trailing={<PinToggle id={item.id} label={item.label} />}
    >
      {item.problems.length > 0 ? (
        <ul className="customize-card__problems">
          {item.problems.map((problem) => {
            const connection =
              problem.turnOff &&
              engines.find(({ id }) => id === problem.turnOff?.id);
            return (
              <li key={problem.key} className="customize-card__problem">
                <WarningGlyph aria-hidden="true" />
                <span>{problem.words}</span>
                <ProblemFix problem={problem} />
                {connection && (
                  <TurnOffButton
                    connection={connection}
                    words={problem.words}
                    locked={managedStateFor(connection)?.pin?.locked === true}
                  />
                )}
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="customize-card__next">
          <InlineLink to={item.route}>Open</InlineLink>
          {next ? (
            <>
              <span aria-hidden="true"> · </span>
              <InlineLink to={next.route}>{next.label}</InlineLink>
            </>
          ) : null}
        </p>
      )}
    </CustomizeCardShell>
  );
}

/** "3 things need you": each problem, and what clears the sidebar dot. */
function NeedsYouBanner({ problems }: { problems: ConnectionProblem[] }) {
  const title =
    problems.length === 1
      ? '1 thing needs you'
      : `${problems.length} things need you`;
  return (
    <PageCallout
      calloutId="customize-needs-you"
      tone="warning"
      filled
      icon={<WarningGlyph />}
      titleAs="h2"
      title={title}
      ariaLabel={title}
    >
      {`${problems.map((problem) => problem.words).join(' · ')}. The dot on Customize in the sidebar clears when ${problems.length === 1 ? 'it is' : 'these are'} fixed.`}
    </PageCallout>
  );
}

/** "Station found Claude Code and Codex, both signed in." */
function foundWords(names: string[]): string {
  if (names.length === 1) return `Station found ${names[0]}, signed in. `;
  if (names.length === 2)
    return `Station found ${listNames(names)}, both signed in. `;
  return `Station found ${listNames(names)}, all signed in. `;
}

/** "Ready to go. Nothing needs you." with a way to start a chat. */
function ReadyBanner({ signedIn }: { signedIn: string[] | null }) {
  const { setDockState } = useNavigationActions();
  return (
    <PageCallout
      calloutId="customize-ready"
      tone="positive"
      filled
      icon={<CheckGlyph />}
      titleAs="h2"
      title="Ready to go. Nothing needs you."
      ariaLabel="Ready to go. Nothing needs you."
      action={
        <Button
          variant="primary"
          size="sm"
          onClick={() => {
            if (!dispatchNewChatIntent({}))
              showChatPageOrDock(() => setDockState(true));
          }}
        >
          Start a chat
        </Button>
      }
    >
      {signedIn && signedIn.length > 0 ? foundWords(signedIn) : ''}
      You can start a chat now.
    </PageCallout>
  );
}

/**
 * Nothing needs you, and nothing can start a chat either. Neither a problem
 * nor a failure, so it is a plain info callout with no fill.
 */
function NothingCanStartBanner() {
  const { navigate } = useNavigation();
  const everyEngineOff = useEveryEngineOff();
  const providers = useModelConnectionsQuery();
  const words = nothingCanStartWords({
    everyEngineOff,
    providersAdded: (providers.data?.length ?? 0) > 0,
  });
  return (
    <PageCallout
      calloutId="customize-nothing-can-start"
      tone="info"
      titleAs="h2"
      title="Nothing can start a chat yet."
      ariaLabel="Nothing can start a chat yet."
      action={
        // One link. The other way in (a provider) stays on its own card.
        <Button
          variant="ghost"
          tone="link"
          size="sm"
          onClick={() => navigate('/customize/engines')}
        >
          Open Engines
        </Button>
      }
    >
      {words.sentence}
    </PageCallout>
  );
}

/**
 * The Customize landing: a card per item, grouped, saying what is there and
 * what needs you, with the fix on the card. A banner on top names each
 * problem, or says nothing needs you. On a phone these cards are the way into
 * each item, since the left list is hidden there.
 */
export function CustomizeLanding() {
  const groups = useCustomizeGroups();
  const summaries = useCustomizeSummaries();
  const signedIn = useSignedInEngineNames();
  const agents = useAgents();
  const agentsLoaded = useAgentsLoaded();
  const engines = useEngineConnectionsQuery();
  const models = useModelConnectionsQuery();
  const tools = useIntegrationsQuery();
  const managedStateFor = useManagedEngineStateFor();
  const problems = groups.flatMap((group) =>
    group.items.flatMap((item) => item.problems),
  );
  // The engines' Connect again reads the added-engine list. That read matters
  // only while an engine fix needs it: the one condition enables the query and
  // decides whether its failure is shown. Once the last engine problem clears,
  // a stale error from the list says nothing and must not hide the ready state.
  const engineFixNeedsAcp = problems.some(
    ({ fix }) => fix.check?.kind === 'engine' && fix.check.repair === 'connect',
  );
  const acp = useACPConnectionsQuery({ enabled: engineFixNeedsAcp });
  const acpFailed = engineFixNeedsAcp && acp.isError;
  const reads = [engines, models, tools];
  // Nothing needs you only once every read behind a dot has answered. A
  // failed read is shown beside whatever is already known, never instead of
  // it, and never lets "nothing needs you" through.
  const rows = [...(engines.data ?? []), ...(models.data ?? [])];
  const settled =
    agentsLoaded &&
    reads.every((read) => read.isSuccess) &&
    !rows.some(({ readiness }) => readiness === 'checking');
  const failed = reads.some((read) => read.isError) || acpFailed;
  // Station's own Agent counts as a place to chat only while its engine can
  // run: the same answer the Engines card and list read. An added engine that
  // can run counts by the usual rule.
  const stationCanRun = stationEngineCanRun({
    engines: engines.data ?? [],
    providers: (models.data ?? []) as ProviderConnection[],
    agents,
    managedStateFor,
  });
  // Only what has answered: one that stays silent may still start a chat, so
  // neither banner speaks for it.
  const canStartChat =
    selectFirstChatTarget({
      agents: agents.filter(
        (agent) =>
          !agent.readiness &&
          (stationCanRun || agent.slug !== STATION_AGENT_ID),
      ),
      agentConnections: (engines.data ?? []) as ConnectionConfig[],
    }) !== undefined;
  return (
    <div className="customize-landing">
      <AskStationButton />
      <div className="customize-landing__status">
        {problems.length > 0 ? <NeedsYouBanner problems={problems} /> : null}
        {failed ? (
          <ErrorState
            variant="compact"
            title="Couldn't check everything"
            description="Some of what Station runs on did not answer."
            action={
              <Button
                size="sm"
                onClick={() => {
                  for (const read of reads)
                    if (read.isError) void read.refetch();
                  if (acpFailed) void acp.refetch();
                }}
              >
                Retry
              </Button>
            }
          />
        ) : null}
        {problems.length === 0 && !failed && settled ? (
          canStartChat ? (
            <ReadyBanner signedIn={signedIn} />
          ) : rows.some(({ readiness }) => readiness) ? null : (
            <NothingCanStartBanner />
          )
        ) : null}
        <NewChatDefaultLine />
      </div>
      {groups.map((group) => (
        <PageGroup
          key={group.id}
          id={`customize-landing-${group.id}`}
          label={group.label}
          description={group.description}
        >
          <ul className="customize-landing__cards">
            {group.items.map((item) => (
              <CustomizeCard
                key={item.id}
                item={item}
                summary={summaries[item.id] ?? null}
                engines={engines.data ?? []}
                managedStateFor={managedStateFor}
              />
            ))}
          </ul>
        </PageGroup>
      ))}
      <PageGroup
        id="customize-landing-elsewhere"
        label="Elsewhere"
        description="Set up outside Customize"
      >
        <ul className="customize-landing__cards">
          <CustomizeLinkCard
            icon={destinationIcon('plugins')}
            label="Apps"
            route={APPS_PATH}
            summary="Screens built for one job, and the ones you added"
          />
          <CustomizeLinkCard
            icon={CUSTOMIZE_ITEM_GLYPHS.station}
            label="Station"
            route={STATION_PATH}
            summary="Devices with access, people and other Stations"
          />
        </ul>
      </PageGroup>
    </div>
  );
}
