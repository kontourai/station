import type { ConnectionConfig } from '@kontourai/station-contracts/tool';
import {
  useEngineConnectionsQuery,
  useIntegrationsQuery,
  useModelConnectionsQuery,
} from '@kontourai/station-sdk';
import type { MouseEvent, ReactNode } from 'react';
import { showChatPageOrDock } from '../../app-shell/chat-placement';
import { APP_DESTINATION_REGISTRY } from '../../app-shell/destination-registry';
import { selectFirstChatTarget } from '../../components/agent-selection-policy';
import { Button } from '../../components/Button';
import { CheckGlyph, WarningGlyph } from '../../components/icons/Glyph';
import { useQuietSidebarPreview } from '../../components/project-sidebar/quietSidebarPreview';
import { ErrorState } from '../../components/state';
import { useAgents, useAgentsLoaded } from '../../contexts/AgentsContext';
import { useAuthorityPersistence } from '../../contexts/AuthorityPersistenceContext';
import {
  useNavigation,
  useNavigationActions,
} from '../../contexts/NavigationContext';
import { dispatchNewChatIntent } from '../../lib/newChatIntent';
import type { ConnectionProblem } from '../connections-hub/connection-problems';
import { COMPUTERS_PATH } from '../connections-hub/connection-sections';
import { AskStationButton } from './AskStationButton';
import { NewChatDefaultLine } from './NewChatDefaultLine';
import { type CustomizeItem, useCustomizeGroups } from './useCustomizeGroups';
import {
  useCustomizeSummaries,
  useSignedInEngineNames,
} from './useCustomizeSummaries';
import './customize.css';

/** Apps is not a Customize item; this page links to it from a note. */
const APPS_PATH = APP_DESTINATION_REGISTRY.get('plugins')!.route;

/**
 * The one next step on each card when nothing is wrong. Engines has none: an
 * engine is added from its own page, and the card's Open goes there.
 */
const NEXT_STEP: Readonly<
  Record<string, { label: string; route: string } | undefined>
> = {
  agents: { label: 'New agent', route: '/agents/new' },
  guidance: { label: 'Browse skills', route: '/registry/skills' },
  providers: { label: 'Add a provider', route: '/customize/providers/new' },
  tools: { label: 'Add tool server', route: '/customize/tools/new' },
  knowledge: { label: 'Set up search', route: '/settings?view=knowledge' },
};

/** A link inside the page, opened in place unless a modifier asks otherwise. */
function InlineLink({
  to,
  className,
  label,
  children,
}: {
  to: string;
  className?: string;
  /** An accessible name that begins with the visible words. */
  label?: string;
  children: ReactNode;
}) {
  const { navigate } = useNavigation();
  const onClick = (event: MouseEvent<HTMLAnchorElement>) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)
      return;
    event.preventDefault();
    navigate(to);
  };
  return (
    <a href={to} className={className} aria-label={label} onClick={onClick}>
      {children}
    </a>
  );
}

function CustomizeCard({
  item,
  summary,
}: {
  item: CustomizeItem;
  summary: string | null;
}) {
  const next = NEXT_STEP[item.id];
  return (
    <li
      className={
        item.needsAttention
          ? 'customize-card customize-card--attention'
          : 'customize-card'
      }
    >
      <span className="customize-card__icon" aria-hidden="true">
        {item.icon}
      </span>
      {/* The body takes the width, so a Pin button can sit beside it. */}
      <div className="customize-card__body">
        <h3 className="customize-card__title">
          <InlineLink to={item.route}>{item.label}</InlineLink>
          {item.needsAttention ? (
            <span className="customize-card__badge">
              <span className="customize-item__dot" aria-hidden="true" />
              {item.problems.length} needs you
            </span>
          ) : null}
        </h3>
        {summary ? <p className="customize-card__summary">{summary}</p> : null}
        {item.problems.length > 0 ? (
          <ul className="customize-card__problems">
            {item.problems.map((problem) => (
              <li key={problem.key} className="customize-card__problem">
                <WarningGlyph aria-hidden="true" />
                <span>{problem.words}</span>
                <InlineLink
                  to={problem.fix.route}
                  label={`${problem.fix.label}, ${problem.words}`}
                >
                  {problem.fix.label}
                </InlineLink>
              </li>
            ))}
          </ul>
        ) : (
          <p className="customize-card__actions">
            <InlineLink to={item.route}>Open</InlineLink>
            {next ? (
              <>
                <span aria-hidden="true"> · </span>
                <InlineLink to={next.route}>{next.label}</InlineLink>
              </>
            ) : null}
          </p>
        )}
      </div>
    </li>
  );
}

/** "3 things need you": each problem, and what clears the sidebar dot. */
function NeedsYouBanner({ problems }: { problems: ConnectionProblem[] }) {
  const { namespace } = useAuthorityPersistence();
  // The dot is on the quiet sidebar's Customize row; the sidebar it replaces
  // has none, so the sentence is only true with the preview on.
  const sidebarDot = useQuietSidebarPreview(namespace);
  return (
    <section
      className="customize-banner customize-banner--attention"
      aria-labelledby="customize-banner-title"
    >
      <WarningGlyph aria-hidden="true" />
      <div className="customize-banner__body">
        <h2 id="customize-banner-title" className="customize-banner__title">
          {problems.length === 1
            ? '1 thing needs you'
            : `${problems.length} things need you`}
        </h2>
        <p className="customize-banner__text">
          {problems.map((problem) => problem.words).join(' · ')}.
          {sidebarDot
            ? ' The dot on Customize in the sidebar clears when these are fixed.'
            : ''}
        </p>
      </div>
    </section>
  );
}

/** "Ready to go. Nothing needs you." with a way to start a chat. */
function ReadyBanner({ signedIn }: { signedIn: string[] | null }) {
  const { setDockState } = useNavigationActions();
  return (
    <section
      className="customize-banner customize-banner--ready"
      aria-labelledby="customize-banner-title"
    >
      <CheckGlyph aria-hidden="true" />
      <div className="customize-banner__body">
        <h2 id="customize-banner-title" className="customize-banner__title">
          Ready to go. Nothing needs you.
        </h2>
        <p className="customize-banner__text">
          {signedIn && signedIn.length > 0
            ? `${signedIn.join(', ')} signed in. `
            : ''}
          You can start a chat now.
        </p>
      </div>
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
    </section>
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
  const reads = [engines, models, tools];
  const problems = groups.flatMap((group) =>
    group.items.flatMap((item) => item.problems),
  );
  // Nothing needs you only once every read behind a dot has answered, and
  // "ready" only when an Agent can start a chat.
  const settled = agentsLoaded && reads.every((read) => read.isSuccess);
  const failed = reads.some((read) => read.isError);
  const canStartChat =
    selectFirstChatTarget({
      agents,
      agentConnections: (engines.data ?? []) as ConnectionConfig[],
    }) !== undefined;
  return (
    <div className="customize-landing">
      <AskStationButton />
      {problems.length > 0 ? (
        <NeedsYouBanner problems={problems} />
      ) : failed ? (
        <ErrorState
          variant="compact"
          title="Couldn't check everything"
          description="Some of what Station runs on did not answer."
          action={
            <Button
              size="sm"
              onClick={() => {
                for (const read of reads) if (read.isError) void read.refetch();
              }}
            >
              Retry
            </Button>
          }
        />
      ) : settled && canStartChat ? (
        <ReadyBanner signedIn={signedIn} />
      ) : null}
      <NewChatDefaultLine />
      {groups.map((group) => (
        <section
          key={group.id}
          className="customize-landing__group"
          aria-labelledby={`customize-landing-${group.id}`}
        >
          <h2
            id={`customize-landing-${group.id}`}
            className="customize-landing__heading"
          >
            {group.label}
            <span className="customize-landing__description">
              {group.description}
            </span>
          </h2>
          <ul className="customize-landing__cards">
            {group.items.map((item) => (
              <CustomizeCard
                key={item.id}
                item={item}
                summary={summaries[item.id] ?? null}
              />
            ))}
          </ul>
        </section>
      ))}
      <p className="customize-landing__note">
        <InlineLink to={APPS_PATH}>Apps</InlineLink> finds screens built for one
        job and manages the ones you added.
      </p>
      <p className="customize-landing__note">
        <InlineLink to={COMPUTERS_PATH}>Computers</InlineLink> lists paired
        devices and SSH computers. Pairing and other Stations are in the Station
        menu at the top right.
      </p>
    </div>
  );
}
