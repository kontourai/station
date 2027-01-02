import { Fragment, type ReactNode, useState } from 'react';
import { Button } from './Button';
import { DisclosureToggle } from './DisclosureToggle';
import { GripGlyph } from './icons/GripGlyph';
import {
  reorderedItems,
  useProjectListReorder,
} from './project-sidebar/useProjectListReorder';
import { SectionPreview, type SectionSketch } from './SectionPreview';
import { Toggle } from './Toggle';
import './SectionLayoutEditor.css';

interface SectionView {
  id: string;
  label: string;
  preview: SectionSketch;
  shown?: boolean;
  editor?: { expanded: boolean; toggle: () => void; content: ReactNode };
}

export function SectionLayoutEditor<T>({
  items,
  inactive = [],
  describe,
  onReorder,
  onToggle,
}: {
  items: readonly T[];
  /** Optional cards outside the saved order until enabled. */
  inactive?: readonly T[];
  describe: (item: T) => SectionView;
  onReorder: (items: T[]) => void;
  onToggle?: (item: T, shown: boolean) => void;
}) {
  const [picked, setPicked] = useState<string | null>(null);
  const from = items.findIndex((item) => describe(item).id === picked);
  const choose = (index: number) => {
    if (from < 0) setPicked(describe(items[index]).id);
    else {
      if (from !== index) onReorder(reorderedItems(items, from, index));
      setPicked(null);
    }
  };
  const { rowReorderProps, announcement } = useProjectListReorder(
    items,
    (order) => {
      setPicked(null);
      onReorder(order);
    },
    { labelFor: (item) => describe(item).label, onPress: choose },
  );

  return (
    <div className="section-layout">
      {[...items, ...inactive].map((item, index) => {
        const movable = index < items.length;
        const { id, label, editor, shown = true, preview } = describe(item);
        const { registerRow, dragging, dropEdge, handleProps } =
          rowReorderProps(index);
        const content = (
          <span className="section-layout__label">
            <SectionPreview preview={preview} />
            {label}
          </span>
        );
        return (
          <Fragment key={id}>
            <div
              ref={movable ? registerRow : undefined}
              className="section-layout__row"
              data-active={dragging || from === index || undefined}
              data-drop={dropEdge}
              data-hidden={!shown || undefined}
            >
              {movable && items.length > 1 && (
                <Button
                  {...handleProps}
                  type="button"
                  size="sm"
                  variant="ghost"
                  aria-label={
                    from < 0
                      ? `Reorder ${label}`
                      : from === index
                        ? 'Cancel move'
                        : `Move to position ${index + 1}`
                  }
                  title="Drag to reorder or tap to choose a position"
                  onClick={(event) => {
                    // A captured press may suppress the native click on touch screens.
                    // Pointer up handles presses. Keyboard and assistive clicks have no count.
                    if (!event.detail) choose(index);
                  }}
                >
                  {from < 0 ? <GripGlyph /> : index + 1}
                </Button>
              )}
              {editor ? (
                <DisclosureToggle
                  aria-label={`Edit ${label}`}
                  expanded={editor.expanded}
                  onToggle={editor.toggle}
                >
                  {content}
                </DisclosureToggle>
              ) : onToggle ? (
                <Toggle
                  label={label}
                  checked={shown}
                  onChange={(value) => {
                    setPicked(null);
                    onToggle(item, value);
                  }}
                >
                  {content}
                </Toggle>
              ) : (
                content
              )}
            </div>
            {editor?.expanded && editor.content}
          </Fragment>
        );
      })}
      <span role="status" className="sr-only">
        {from < 0
          ? announcement
          : `Choose a position for ${describe(items[from]).label}.`}
      </span>
    </div>
  );
}
