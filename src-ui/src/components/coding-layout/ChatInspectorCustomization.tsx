import { useRef, useState } from 'react';
import { devicePaneStorage } from '../../workspace-panes/devicePaneStateStorage';
import { Button } from '../Button';
import { Checkbox } from '../Checkbox';
import { DisclosureToggle } from '../DisclosureToggle';
import { GripGlyph } from '../icons/GripGlyph';
import {
  reorderedItems,
  useProjectListReorder,
} from '../project-sidebar/useProjectListReorder';

const STORAGE_KEY = 'station.chat-inspector.sections';
export const detailLabels = {
  running: 'Now running',
  lineage: 'Lineage',
  usage: 'Usage',
  checks: 'Checks',
} as const;
export type DetailSectionId = keyof typeof detailLabels;
type SectionPreference = { id: DetailSectionId; shown: boolean };
const defaults: SectionPreference[] = [
  { id: 'running', shown: true },
  { id: 'lineage', shown: true },
  { id: 'usage', shown: true },
  { id: 'checks', shown: false },
];

function readSections(): SectionPreference[] {
  try {
    const stored: unknown = JSON.parse(
      devicePaneStorage()?.getItem(STORAGE_KEY) ?? 'null',
    );
    if (!Array.isArray(stored)) return defaults;
    const sections = new Map<DetailSectionId, SectionPreference>();
    for (const entry of stored) {
      const section = defaults.find(({ id }) => id === entry?.id);
      if (section && typeof entry.shown === 'boolean') {
        sections.set(section.id, { ...section, shown: entry.shown });
      }
    }
    for (const section of defaults) {
      if (!sections.has(section.id)) sections.set(section.id, section);
    }
    return [...sections.values()];
  } catch {
    return defaults;
  }
}

export function useChatInspectorCustomization() {
  const [sections, setSections] = useState(readSections);
  const [storageFailed, setStorageFailed] = useState(false);
  return {
    sections,
    storageFailed,
    save(next: SectionPreference[]) {
      setSections(next);
      try {
        const storage = devicePaneStorage();
        storage?.setItem(STORAGE_KEY, JSON.stringify(next));
        setStorageFailed(!storage);
      } catch {
        setStorageFailed(true);
      }
    },
  };
}

export function ChatInspectorCustomization({
  sections,
  save,
  storageFailed,
}: ReturnType<typeof useChatInspectorCustomization>) {
  const [open, setOpen] = useState(false);
  const [picked, setPicked] = useState<number | null>(null);
  const dragged = useRef(false);
  const { rowReorderProps, announcement } = useProjectListReorder(
    sections,
    (next) => {
      dragged.current = true;
      setPicked(null);
      save(next);
    },
    { labelFor: ({ id }) => detailLabels[id] },
  );

  return (
    <div className="chat-inspector__customization">
      <DisclosureToggle
        expanded={open}
        onToggle={() => {
          setOpen(!open);
          setPicked(null);
        }}
      >
        Customize
      </DisclosureToggle>
      {open && (
        <fieldset className="chat-inspector__section-picker">
          <legend className="sr-only">Details sections</legend>
          {sections.map(({ id, shown }, index) => {
            const { registerRow, dragging, dropEdge, handleProps } =
              rowReorderProps(index);
            return (
              <div
                className="chat-inspector__section-option"
                key={id}
                ref={registerRow}
                data-active={dragging || picked === index || undefined}
                data-drop={dropEdge}
              >
                <Checkbox
                  checked={shown}
                  onChange={(checked) =>
                    save(
                      sections.map((section) =>
                        section.id === id ? { id, shown: checked } : section,
                      ),
                    )
                  }
                >
                  {detailLabels[id]}
                </Checkbox>
                <Button
                  {...handleProps}
                  size="sm"
                  variant="ghost"
                  aria-label={
                    picked === null
                      ? `Reorder ${detailLabels[id]}`
                      : picked === index
                        ? 'Cancel move'
                        : `Move to position ${index + 1}`
                  }
                  title="Drag to reorder or tap to choose a position"
                  onPointerDown={(event) => {
                    dragged.current = false;
                    handleProps.onPointerDown(event);
                  }}
                  onClick={(event) => {
                    if (event.detail && dragged.current) return;
                    if (picked === null) setPicked(index);
                    else {
                      if (picked !== index)
                        save(reorderedItems(sections, picked, index));
                      setPicked(null);
                    }
                  }}
                >
                  {picked === null ? <GripGlyph /> : index + 1}
                </Button>
              </div>
            );
          })}
          <span
            role="status"
            className={picked === null ? 'sr-only' : undefined}
          >
            {picked === null
              ? announcement
              : `Choose a position for ${detailLabels[sections[picked].id]}.`}
          </span>
          {storageFailed && (
            <p role="status">Couldn’t save these choices on this device.</p>
          )}
        </fieldset>
      )}
    </div>
  );
}
