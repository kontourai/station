import { Button } from '../../components/Button';
import { PinGlyph } from '../../components/icons/Glyph';
import { PageFrameActions } from '../../components/page-frame';
import { useCustomizePins } from './useCustomizePins';
import './customize.css';

/**
 * "Unpin from sidebar" in the header of a pinned Customize item's page
 * (`navigation-09` change 2), beside the page's own primary action. Pinning
 * is done from the Customize page's cards; this is the way back from the item
 * itself. It draws nothing for an item that is not pinned.
 */
export default function UnpinHeaderAction({ id }: { id: string }) {
  const { isPinned, unpin } = useCustomizePins();
  if (!isPinned(id)) return null;
  return (
    <PageFrameActions>
      <Button
        variant="secondary"
        size="sm"
        className="customize-unpin"
        onClick={() => unpin(id)}
      >
        <PinGlyph /> Unpin from sidebar
      </Button>
    </PageFrameActions>
  );
}
