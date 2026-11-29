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
 * the same words as the row menu, through the sidebar's live region.
 */
export default function UnpinHeaderAction({ id }: { id: string }) {
  const { pinned, isPinned, unpin } = useCustomizePins();
  if (!isPinned(id)) return null;
  const label = pinned.find((entry) => entry.id === id)?.label ?? id;
  return (
    <PageFrameActions>
      <Button
        variant="secondary"
        size="sm"
        className="customize-unpin"
        onClick={(event) => {
          const heading = event.currentTarget
            .closest(`.${PAGE_HEADER_CLASS}`)
            ?.querySelector<HTMLElement>('h1');
          if (heading) {
            heading.tabIndex = -1;
            heading.focus();
          }
          unpin(id);
          announcePin(`${label} unpinned`);
        }}
      >
        <PinMark /> Unpin from sidebar
      </Button>
    </PageFrameActions>
  );
}
