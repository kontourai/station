import { useId } from 'react';
import { Button } from '../../components/Button';
import {
  PAGE_HEADER_CLASS,
  PageFrameActions,
} from '../../components/page-frame';
import { announcePin } from '../../components/project-sidebar/pinAnnouncer';
import { PinMark } from './pin-mark';
import { useCustomizePins } from './useCustomizePins';
import './customize.css';

/**
 * "Unpin from sidebar" in the header of a pinned Customize item's page
 * (`navigation-09` change 2), beside the page's own primary action. Pinning
 * is done from the Customize page's cards; this is the way back from the item
 * itself. It draws nothing for an item that is not pinned.
 *
 * Pressing it removes the button, so focus goes to the page's heading first
 * (made focusable for the purpose) and the change is announced politely, with
 * the same words as the row menu, through the sidebar's live region. The
 * announcement waits for the Station to confirm the write.
 *
 * When pins cannot be changed it stays, focusable and `aria-disabled`, with
 * the reason on hover and focus (as the card's Pin does). Pressing it then
 * does nothing: no write, no focus move, no announcement.
 */
export default function UnpinHeaderAction({ id }: { id: string }) {
  const { pinned, isPinned, unpin, unavailableReason } = useCustomizePins();
  const reasonId = useId();
  if (!isPinned(id)) return null;
  const label = pinned.find((entry) => entry.id === id)?.label ?? id;
  return (
    <PageFrameActions>
      <span className="customize-unpin-wrap">
        <Button
          variant="secondary"
          size="sm"
          className="customize-unpin"
          aria-disabled={unavailableReason ? true : undefined}
          aria-describedby={unavailableReason ? reasonId : undefined}
          onClick={(event) => {
            if (unavailableReason) return;
            const heading = event.currentTarget
              .closest(`.${PAGE_HEADER_CLASS}`)
              ?.querySelector<HTMLElement>('h1');
            if (!unpin(id, () => announcePin(`${label} unpinned`))) return;
            if (heading) {
              heading.tabIndex = -1;
              heading.focus();
            }
          }}
        >
          <PinMark /> Unpin from sidebar
        </Button>
        {unavailableReason ? (
          <span
            id={reasonId}
            role="tooltip"
            className="customize-card__pin-reason"
          >
            {unavailableReason}
          </span>
        ) : null}
      </span>
    </PageFrameActions>
  );
}
