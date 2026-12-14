import { useSkillsQuery } from '@kontourai/station-sdk';
import { useSetupImportSourcesQuery } from '@kontourai/station-sdk/setup-imports-query';
import { useEffect, useRef, useState } from 'react';
import { useAuthorityPersistence } from '../../contexts/AuthorityPersistenceContext';
import { useDevicePresentation } from '../../hooks/useDevicePresentation';
import { useIsMobile } from '../../hooks/useIsMobile';
import { stationViewReadQueryOptions } from '../../lib/queryDefaults';
import type { NavigationView } from '../../types';
import { useHomeCardDismissals } from '../../utils/home-card-dismissals';
import { Button } from '../Button';
import { hostLabel } from '../host-action/host-action-copy';
import { DashboardGlyph, DocumentGlyph } from '../icons/Glyph';
import { LazyBoundary } from '../LazyBoundary';
import { SkeletonBlock } from '../state';
import { UsageSharingPrompt } from '../UsageSharingPrompt';
import {
  USAGE_TELEMETRY_SNOOZE_DURATION_MS,
  type UsageTelemetryDisclosureState,
  useUsageTelemetryDisclosureState,
} from '../UsageTelemetryDisclosure';
import { HomeCard } from './HomeCard';

const loadCodexImport = () =>
  import('../setup/CodexPromptImportDialog').then((module) => ({
    default: module.CodexPromptImportDialog,
  }));

/**
 * Home's one card under the composer, and never more than one. In order:
 * the usage-sharing choice, the offer to import Codex prompts (only when
 * Station finds them), then the tip about apps on phones. Closing a card shows the
 * next one; a card that was closed does not come back, except the
 * usage-sharing card, which returns once a week later while its choice is
 * unconfirmed.
 *
 * A Home that already has work or a
 * project is asked only for a usage-sharing choice Station still needs, the
 * way it always was, because the offer and the tip are for a first visit.
 *
 * Nothing is drawn until the usage-sharing read has answered, so the tip never
 * appears for a moment and is then replaced by a choice that was already due.
 * Nothing about apps appears on a first visit either: the tip waits until an
 * earlier card has been settled, or for the next visit, so a viewer who is not
 * asked about usage sharing (a paired phone) does not meet it first.
 */
export function HomeCardSlot({
  fresh,
  onNavigate,
}: {
  /** Nothing yet in Station: no project and no work. */
  fresh: boolean;
  onNavigate: (view: NavigationView) => void;
}) {
  const { namespace } = useAuthorityPersistence();
  const isMobile = useIsMobile();
  const { isDismissed, dismiss, returnScheduledAt, scheduleReturn } =
    useHomeCardDismissals(namespace);
  // When this visit began. The returned card is judged against it once, so the
  // clock crossing the week mid-visit never puts a card on a Home being used.
  const [visitStartedAt] = useState(() => Date.now());
  const usage = useUsageTelemetryDisclosureState();
  // A bounded check of the host's Codex prompts folder, which only the
  // operator may ask. For anyone else the read is refused and nothing shows.
  const sources = useSetupImportSourcesQuery({
    ...stationViewReadQueryOptions,
    enabled: fresh,
  });
  // Whether a first Home was already shown here, read once on the first
  // visit's first render and written after it, so it never changes mid-visit.
  const seenBefore = useRef<boolean>(undefined);
  if (fresh && seenBefore.current === undefined)
    seenBefore.current = isDismissed('home-visited');
  const [settledThisVisit, setSettledThisVisit] = useState(false);
  useEffect(() => {
    if (fresh) dismiss('home-visited');
  }, [fresh, dismiss]);
  const settle = (id: Parameters<typeof dismiss>[0], revision?: string) => {
    dismiss(id, revision);
    setSettledThisVisit(true);
  };

  if (!usage.settled) return null;

  const revision = usage.dismissalRevision ?? '';
  // Closed once while the choice was unconfirmed: the card returns one time,
  // on the first visit at least a week later, only while it is still
  // unconfirmed and Do Not Track is off. Closed again, or closed when it could
  // not matter (confirmed, or Do Not Track), it stays closed for this wording.
  const closedAt = returnScheduledAt(revision);
  const returned = closedAt !== undefined;
  const returnDue =
    returned &&
    visitStartedAt - closedAt >= USAGE_TELEMETRY_SNOOZE_DURATION_MS &&
    usage.pendingChoice &&
    !usage.dntActive;
  const showUsageCard = returned ? returnDue : usage.outstanding || fresh;
  if (usage.askable && showUsageCard && !isDismissed('usage-sharing', revision))
    return (
      <UsageSharingCard
        usage={usage}
        onClose={() => {
          if (!returned && usage.pendingChoice && !usage.dntActive) {
            scheduleReturn(revision, Date.now());
            setSettledThisVisit(true);
          } else settle('usage-sharing', revision);
        }}
        onSettled={() => settle('usage-sharing', revision)}
      />
    );
  if (!fresh || sources.isLoading) return null;

  const codexPrompts =
    sources.data?.some(
      (source) => source.id === 'codex-prompts' && source.available,
    ) ?? false;
  if (codexPrompts && !isDismissed('codex-import'))
    return <CodexImportOffer onSettled={() => settle('codex-import')} />;
  if (
    isMobile &&
    !isDismissed('apps-tip') &&
    (seenBefore.current || settledThisVisit)
  )
    return (
      <AppsTip
        onDiscover={() => {
          dismiss('apps-tip');
          onNavigate({ type: 'apps', tab: 'discover' });
        }}
        onSettled={() => dismiss('apps-tip')}
      />
    );
  return null;
}

/**
 * The usage-sharing choice, with the setting that is in force selected.
 * Choosing saves it and records the notice, as in Settings; closing the card
 * records nothing, so it is not consent (see `UsageSharingPrompt`).
 */
function UsageSharingCard({
  usage,
  onClose,
  onSettled,
}: {
  usage: UsageTelemetryDisclosureState;
  /** The × beside the title: decides nothing, and may let the card return once. */
  onClose: () => void;
  /** A choice was saved. */
  onSettled: () => void;
}) {
  const { data } = usage;
  if (!data) return null;
  return (
    <UsageSharingPrompt
      card
      data={data}
      onClose={onClose}
      onDecided={onSettled}
    />
  );
}

function CodexImportOffer({ onSettled }: { onSettled: () => void }) {
  const [importing, setImporting] = useState(false);
  const hostName = hostLabel(useDevicePresentation());
  // Read ahead of the dialog, which plans names against what already exists.
  const skills = useSkillsQuery();
  return (
    <HomeCard
      testId="codex-import-offer"
      title="Import your Codex prompts as skills"
      icon={<DocumentGlyph />}
      dismissLabel="Dismiss the Codex prompts offer"
      onDismiss={onSettled}
      action={
        <Button
          onClick={() => setImporting(true)}
          disabled={skills.isLoading || importing}
        >
          Import…
        </Button>
      }
      below={
        importing && (
          <LazyBoundary
            load={loadCodexImport}
            surface={{
              id: 'codex-prompt-import',
              label: 'the Codex import dialog',
            }}
            pending={<SkeletonBlock count={1} label="Opening Codex import" />}
            componentProps={{
              open: true,
              existingSkillNames: (skills.data ?? []).map(
                (skill: { name?: string; id: string }) =>
                  skill.name || skill.id,
              ),
              // Only closing the dialog or dismissing the card ends the offer.
              onClose: onSettled,
            }}
          />
        )
      }
    >
      <p>
        Station found a Codex prompts folder on {hostName}. Nothing is imported
        until you choose.
      </p>
    </HomeCard>
  );
}

function AppsTip({
  onDiscover,
  onSettled,
}: {
  onDiscover: () => void;
  onSettled: () => void;
}) {
  return (
    <HomeCard
      testId="apps-tip"
      title="Add an app to your sidebar"
      icon={<DashboardGlyph />}
      iconTone="accent"
      dismissLabel="Dismiss the apps tip"
      onDismiss={onSettled}
      action={
        <Button variant="secondary" onClick={onDiscover}>
          Discover apps
        </Button>
      }
    >
      <p>
        Each app gives you a dedicated view of your projects, chats or agents.
      </p>
    </HomeCard>
  );
}
