import { useState } from 'react';
import { Button } from './Button';
import { Checkbox } from './Checkbox';
import { GripGlyph } from './icons/GripGlyph';
import {
  reorderedItems,
  useProjectListReorder,
} from './project-sidebar/useProjectListReorder';
import './SectionLayoutEditor.css';

// Wireframes show the shape of each section without inventing usage or live results.
const sketches = {
  identity: ['M20 10H41M20 17H32', 'M13 13a4 4 0 1 1-8 0a4 4 0 1 1 8 0'],
  timeline: ['M9 6V20M16 7H31M16 19H40', 'M8 7H10M8 19H10'],
  meter: ['M6 9H21M6 18H41', 'M6 18H29'],
  checklist: ['M17 8H41M17 19H35', 'M6 7l2 2 4-4M6 18l2 2 4-4'],
  text: ['M6 13H41M6 19H28', 'M6 7H34'],
  schedule: ['M8 6H40V21H8ZM8 11H40', 'M15 5V8M33 5V8M15 16H20'],
  half: ['M27 6H42V21H27Z', 'M6 6H21V21H6Z'],
  full: ['M11 11H31M11 16H22', 'M6 6H42V21H6Z'],
} as const;

export function SectionPreview({
  preview,
}: {
  preview: keyof typeof sketches;
}) {
  const [lines, accent] = sketches[preview];
  return (
    <svg
      className="section-layout__preview"
      aria-hidden="true"
      viewBox="0 0 48 27"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      fill="none"
    >
      <path d={lines} opacity=".45" />
      <path d={accent} />
    </svg>
  );
}

interface SectionView {
  id: string;
  label: string;
  preview: keyof typeof sketches;
  shown?: boolean;
  movable?: boolean;
}

export function SectionLayoutEditor<T>({
  items,
  describe,
  onReorder,
  onToggle,
}: {
  items: readonly T[];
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
      {items.map((item, index) => {
        const {
          id,
          label,
          shown = true,
          preview,
          movable = true,
        } = describe(item);
        const { registerRow, dragging, dropEdge, handleProps } =
          rowReorderProps(index);
        const content = (
          <span className="section-layout__label">
            <SectionPreview preview={preview} />
            {label}
          </span>
        );
        return (
          <div
            key={id}
            ref={movable ? registerRow : undefined}
            className="section-layout__row"
            data-active={dragging || from === index || undefined}
            data-drop={dropEdge}
            data-hidden={!shown || undefined}
          >
            {onToggle ? (
              <Checkbox
                checked={shown}
                onChange={(value) => {
                  setPicked(null);
                  onToggle(item, value);
                }}
              >
                {content}
              </Checkbox>
            ) : (
              content
            )}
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
          </div>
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
