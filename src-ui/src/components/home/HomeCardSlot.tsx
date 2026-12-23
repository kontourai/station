import { useSetupImportSourcesQuery } from '@kontourai/station-sdk/setup-imports-query';
import { useEffect, useRef, useState } from 'react';
import { useAuthorityPersistence } from '../../contexts/AuthorityPersistenceContext';
import { useIsMobile } from '../../hooks/useIsMobile';
import { stationViewReadQueryOptions } from '../../lib/queryDefaults';
import type { NavigationView } from '../../types';
import { useHomeCardDismissals } from '../../utils/home-card-dismissals';
import { LazyBoundary } from '../LazyBoundary';
import { SkeletonBlock } from '../state';
import {
  USAGE_TELEMETRY_SNOOZE_DURATION_MS,
  type UsageTelemetryDisclosureState,
  useUsageTelemetryDisclosureState,
} from '../UsageTelemetryDisclosure';

const loadSuggestion = () => import('./HomeSuggestion');
// The usage-sharing card shows only once its read says a choice is due, so its
// prompt loads then rather than before Home paints.
const loadUsageSharingPrompt = () =>
  import('../UsageSharingPrompt').then((module) => ({
    default: module.UsageSharingPrompt,
  }));

/**
 * Home's one card under the composer, and never more than one. In order:
 * the usage-sharing choice, the offer to import Codex prompts (only when
 * Station finds them), then the tip about apps on phones. Closing a card shows the
 * next one; a card that was closed does not come back, except the
 * usage-sharing card, which returns once a week later while its choice is
 * unconfirmed. Where Station has nowhere to send usage, or may not, Home says
 * nothing about it; Settings › Privacy & sharing has the choice.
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
  // unconfirmed. Closed again, or closed once confirmed, it stays closed for
  // this wording.
  const closedAt = returnScheduledAt(revision);
  const returned = closedAt !== undefined;
  const returnDue =
    returned &&
    visitStartedAt - closedAt >= USAGE_TELEMETRY_SNOOZE_DURATION_MS &&
    usage.pendingChoice;
  const showUsageCard = returned ? returnDue : usage.outstanding || fresh;
  if (usage.askable && showUsageCard && !isDismissed('usage-sharing', revision))
    return (
      <UsageSharingCard
        usage={usage}
        onClose={() => {
          if (!returned && usage.pendingChoice) {
            scheduleReturn(revision, Date.now());
            setSettledThisVisit(true);
          } else settle('usage-sharing', revision);
        }}
        onSettled={() => settle('usage-sharing', revision)}
      />
    );
  if (!fresh || sources.isLoading) return null;

  const offerCodex =
    !isDismissed('codex-import') &&
    sources.data?.some(
      (source) => source.id === 'codex-prompts' && source.available,
    );
  const showTip =
    isMobile &&
    !isDismissed('apps-tip') &&
    (seenBefore.current || settledThisVisit);
  if (!offerCodex && !showTip) return null;

  const kind = offerCodex ? 'codex-import' : 'apps-tip';
  return (
    <LazyBoundary
      load={loadSuggestion}
      surface={{
        id: kind,
        label: offerCodex ? 'the Codex import offer' : 'the apps tip',
      }}
      pending={<SkeletonBlock count={1} label="Loading suggestion" />}
      componentProps={{ kind, onNavigate, onSettled: () => settle(kind) }}
    />
  );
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
    <LazyBoundary
      load={loadUsageSharingPrompt}
      surface={{ id: 'usage-sharing', label: 'the usage-sharing choice' }}
      pending={<SkeletonBlock count={1} label="Loading usage sharing" />}
      componentProps={{ card: true, data, onClose, onDecided: onSettled }}
    />
  );
}
