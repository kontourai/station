import { useSetupImportSourcesQuery } from '@kontourai/station-sdk/setup-imports-query';
import { useEffect, useRef, useState } from 'react';
import { useAuthorityPersistence } from '../../contexts/AuthorityPersistenceContext';
import { useHeldWhileTyping } from '../../hooks/useHeldWhileTyping';
import { useIsMobile } from '../../hooks/useIsMobile';
import { useUsageSharing } from '../../hooks/useUsageSharing';
import { stationViewReadQueryOptions } from '../../lib/queryDefaults';
import type { NavigationView } from '../../types';
import { useHomeCardDismissals } from '../../utils/home-card-dismissals';
import { LazyBoundary } from '../LazyBoundary';
import { SkeletonBlock } from '../state';

const loadSuggestion = () => import('./HomeSuggestion');
// Shown only once its read says there is something to ask, so it loads then
// rather than before Home paints.
const loadUsageNumbersCard = () =>
  import('../UsageNumbersCard').then((module) => ({
    default: module.UsageNumbersCard,
  }));

/**
 * Home's one card under the composer, and never more than one. In order: the
 * question about usage numbers, the offer to import Codex prompts (only when
 * Station finds them), then the tip about apps on phones. Closing a card shows
 * the next one, and a closed card does not come back.
 *
 * The question is asked only while it is open: somebody who has answered, or
 * closed it, is not asked again. It takes no focus and never appears while
 * somebody is typing. A Home that already has work sees only the question; the
 * offer and the tip are for a first visit.
 *
 * Nothing is drawn until the read about usage numbers has answered, so the tip
 * never appears for a moment and is then replaced by the question. Nothing
 * about apps appears on a first visit either: the tip waits until an earlier
 * card has been settled, or for the next visit, so a viewer who is not asked
 * (a paired phone) does not meet it first.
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
  const { isDismissed, dismiss } = useHomeCardDismissals(namespace);
  const usage = useUsageSharing();
  const asking =
    usage.settled &&
    usage.question.length > 0 &&
    !isDismissed('usage-sharing', usage.questionId);
  const showQuestion = useHeldWhileTyping(asking);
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

  if (asking)
    return showQuestion ? (
      <LazyBoundary
        load={loadUsageNumbersCard}
        surface={{ id: 'usage-numbers', label: 'the question about usage' }}
        pending={null}
        componentProps={{
          question: usage.question,
          askedAgain: usage.askedAgain,
          host: usage.data?.additionalHost,
          onClose: () => settle('usage-sharing', usage.questionId),
        }}
      />
    ) : null;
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
