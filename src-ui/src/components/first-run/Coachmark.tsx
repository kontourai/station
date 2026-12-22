/**
 * Coachmark — one anchored first-run popover (archive#2652 chapter 3).
 *
 * Placement follows `InfoTip`'s proven approach (measure the anchor, clamp to a
 * viewport gutter, flip above/below, reposition on resize and capture-phase
 * scroll) but takes its anchor as a `data-first-run-anchor` selector on an
 * element the product already renders, instead of owning its own trigger.
 *
 * When the anchor element is genuinely absent, the card renders centred and
 * without a pointer instead of pinning itself to the viewport origin — it says
 * nothing about where the surface is rather than pointing somewhere wrong.
 */

import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { useLocale } from '../../i18n/LocaleContext';
import { Button } from '../Button';
import { ArrowLeftGlyph } from '../icons/Glyph';
import { ResponsiveDialogSurface } from '../ResponsiveDialogSurface';
import { FIRST_RUN_ANCHOR_ATTRIBUTE } from './tour-steps';
import './Coachmark.css';

const CARD_WIDTH = 340;
const VIEWPORT_GUTTER = 16;
const ANCHOR_OFFSET = 12;
/** Conservative floor before the card has a stable browser measurement. */
const UNMEASURED_CARD_HEIGHT = 300;
/**
 * How long to keep watching for a step's anchor to appear before accepting the
 * unanchored fallback. Generous on purpose: the cost of waiting is a card that
 * arrives correctly placed a moment later, the cost of giving up early is a
 * card that claims to point at a surface it never found.
 */
const ANCHOR_WAIT_MS = 5000;

/** Keep a placed card correct while the page moves under it. */
function bindReposition(place: () => boolean): () => void {
  const reposition = () => {
    place();
  };
  window.addEventListener('resize', reposition);
  window.addEventListener('scroll', reposition, true);
  return () => {
    window.removeEventListener('resize', reposition);
    window.removeEventListener('scroll', reposition, true);
  };
}

interface CoachmarkPosition {
  left: number;
  top: number;
  placement: 'above' | 'below';
}

export interface CoachmarkProps {
  anchor: string;
  title: string;
  body: string;
  stepNumber: number;
  stepCount: number;
  onNext: () => void;
  onBack: () => void;
  onSkip: () => void;
  /** Rendered on the last step instead of "Next". */
  isLastStep: boolean;
}

export function Coachmark({
  anchor,
  title,
  body,
  stepNumber,
  stepCount,
  onNext,
  onBack,
  onSkip,
  isLastStep,
}: CoachmarkProps) {
  const locale = useLocale();
  const titleId = useId();
  const bodyId = useId();
  const cardRef = useRef<HTMLDivElement>(null);
  const previousStep = useRef(stepNumber);
  const [position, setPosition] = useState<CoachmarkPosition | null>(null);
  const [anchorFound, setAnchorFound] = useState(false);

  const place = useCallback((): boolean => {
    // Attribute-value comparison rather than an interpolated selector: the
    // anchor name would otherwise have to be escaped into CSS syntax, and
    // `CSS.escape` is not universally available (absent in the jsdom the UI
    // suite runs under, and in older webviews Station is expected to run in).
    // A throwing selector here would take out the whole tour.
    const element = Array.from(
      document.querySelectorAll(`[${FIRST_RUN_ANCHOR_ATTRIBUTE}]`),
    ).find(
      (candidate) =>
        candidate.getAttribute(FIRST_RUN_ANCHOR_ATTRIBUTE) === anchor,
    );
    if (!element) {
      setAnchorFound(false);
      setPosition(null);
      return false;
    }
    const rect = element.getBoundingClientRect();
    // A zero-area rect is a rendered-but-hidden anchor; treat it as absent
    // rather than pinning the card to the viewport origin.
    if (rect.width === 0 && rect.height === 0) {
      setAnchorFound(false);
      setPosition(null);
      return false;
    }
    const rootStyle = getComputedStyle(document.documentElement);
    const inset = (side: string) =>
      Math.max(
        VIEWPORT_GUTTER,
        Number.parseFloat(rootStyle.getPropertyValue(`--safe-${side}`)) || 0,
      );
    const top = inset('top');
    const leftEdge = inset('left');
    const rightEdge = window.innerWidth - inset('right');
    const width = Math.min(CARD_WIDTH, rightEdge - leftEdge);
    const left = Math.min(
      Math.max(leftEdge, rect.left + rect.width / 2 - width / 2),
      rightEdge - width,
    );
    const card = cardRef.current;
    const measuredHeight = Math.max(
      card?.getBoundingClientRect().height ?? 0,
      card?.scrollHeight ?? 0,
    );
    const cardHeight = measuredHeight || UNMEASURED_CARD_HEIGHT;
    const chatDockHeight =
      Number.parseFloat(rootStyle.getPropertyValue('--dock-slot-size')) || 0;
    const viewportBottomInset =
      Number.parseFloat(
        rootStyle.getPropertyValue('--visual-viewport-bottom-inset'),
      ) || 0;
    const usableViewportBottom =
      window.innerHeight -
      chatDockHeight -
      viewportBottomInset -
      inset('bottom');
    const belowTop = rect.bottom + ANCHOR_OFFSET;
    const aboveTop = rect.top - ANCHOR_OFFSET;
    const belowFits = belowTop + cardHeight <= usableViewportBottom;
    // A short screen may fit neither side. Leave the larger part of the
    // example visible, keeping the tour controls inside the safe area.
    const placeAbove =
      !belowFits &&
      aboveTop > top &&
      aboveTop - top > usableViewportBottom - belowTop;
    setAnchorFound(true);
    setPosition({
      left,
      top: placeAbove
        ? Math.min(usableViewportBottom, Math.max(cardHeight + top, aboveTop))
        : Math.min(
            Math.max(top, belowTop),
            Math.max(top, usableViewportBottom - cardHeight),
          ),
      placement: placeAbove ? 'above' : 'below',
    });
    return true;
  }, [anchor]);

  // Wait for the destination surface to actually paint its anchor.
  //
  // A step navigates to its route and the coachmark mounts in the same commit,
  // so the anchor is never present on the first measurement. This used to be
  // two fixed retries (60ms, 300ms), which was a guess at how long a route
  // change plus its data load takes — and on a real machine it is routinely
  // longer: the review-queue step measured "absent" against an anchor that was
  // in the DOM, and silently fell back to the unanchored card. A tour that
  // quietly stops pointing at things is the failure this component exists to
  // avoid, and no test could see it because tests mount the anchor first.
  //
  // Observe instead of guessing: re-measure on every DOM mutation until the
  // anchor is found, then stop observing. `ANCHOR_WAIT_MS` bounds the wait so a
  // step whose surface genuinely never renders settles into the honest
  // unanchored fallback rather than observing forever.
  useEffect(() => {
    if (place()) return bindReposition(place);
    // Coalesce into one measurement per frame: this observes the whole document
    // during a route change plus its data load, and `place` runs a
    // `querySelectorAll` — running it per mutation would be a full-document
    // scan on every DOM write for up to ANCHOR_WAIT_MS.
    let pending: number | null = null;
    const observer = new MutationObserver(() => {
      if (pending !== null) return;
      pending = requestAnimationFrame(() => {
        pending = null;
        if (place()) observer.disconnect();
      });
    });
    observer.observe(document.body, { childList: true, subtree: true });
    const giveUp = window.setTimeout(
      () => observer.disconnect(),
      ANCHOR_WAIT_MS,
    );
    const unbind = bindReposition(place);
    return () => {
      observer.disconnect();
      if (pending !== null) cancelAnimationFrame(pending);
      window.clearTimeout(giveUp);
      unbind();
    };
  }, [place]);

  // The same surface holds the opener across steps. Re-announce the panel
  // when its title and description change.
  useEffect(() => {
    if (previousStep.current === stepNumber) return;
    previousStep.current = stepNumber;
    cardRef.current?.focus();
  }, [stepNumber]);

  return (
    <ResponsiveDialogSurface
      layer="popover"
      historyMode="none"
      sheetGesture={false}
      onClose={onSkip}
      ariaLabelledBy={titleId}
      panelRef={cardRef}
      panelAttributes={{
        'aria-describedby': bodyId,
        'aria-modal': false,
        'data-testid': 'first-run-coachmark',
        'data-anchored': String(anchorFound),
      }}
      panelClassName={`first-run-coachmark${
        position
          ? ` first-run-coachmark--${position.placement}`
          : ' first-run-coachmark--unanchored'
      }`}
      overlayStyle={{ display: 'contents' }}
      panelStyle={{
        left: position?.left,
        top: position?.top,
        maxWidth: `min(${CARD_WIDTH}px, calc(100vw - max(var(--safe-left, 0px), ${VIEWPORT_GUTTER}px) - max(var(--safe-right, 0px), ${VIEWPORT_GUTTER}px)))`,
        animation: 'none',
      }}
    >
      <div className="first-run-coachmark__progress">
        Step {stepNumber} of {stepCount}
      </div>
      <h2 className="first-run-coachmark__title" id={titleId}>
        {title}
      </h2>
      <p className="first-run-coachmark__body" id={bodyId}>
        {body}
      </p>
      <div className="first-run-coachmark__actions">
        <Button variant="ghost" aria-label="Skip the tour" onClick={onSkip}>
          Skip
        </Button>
        {stepNumber > 1 && (
          <Button variant="ghost" aria-label="Back" onClick={onBack}>
            <ArrowLeftGlyph />
          </Button>
        )}
        <Button variant="primary" onClick={onNext}>
          {isLastStep ? locale.ui('Done') : locale.ui('Next')}
        </Button>
      </div>
    </ResponsiveDialogSurface>
  );
}
