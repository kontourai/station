import { useState } from 'react';
import { devicePaneStorage } from '../../workspace-panes/devicePaneStateStorage';
import { Button } from '../Button';
import { Checkbox } from '../Checkbox';
import { DisclosureToggle } from '../DisclosureToggle';
import { ArrowDownGlyph, ArrowUpGlyph } from '../icons/Glyph';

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
  const move = (index: number, offset: -1 | 1) => {
    const next = [...sections];
    [next[index], next[index + offset]] = [next[index + offset], next[index]];
    save(next);
  };

  return (
    <div className="chat-inspector__customization">
      <DisclosureToggle expanded={open} onToggle={() => setOpen(!open)}>
        Customize
      </DisclosureToggle>
      {open && (
        <fieldset className="chat-inspector__section-picker">
          <legend className="sr-only">Details sections</legend>
          {sections.map(({ id, shown }, index) => (
            <div className="chat-inspector__section-option" key={id}>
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
                size="sm"
                variant="ghost"
                aria-label={`Move ${detailLabels[id]} up`}
                disabled={index === 0}
                onClick={() => move(index, -1)}
              >
                <ArrowUpGlyph />
              </Button>
              <Button
                size="sm"
                variant="ghost"
                aria-label={`Move ${detailLabels[id]} down`}
                disabled={index === sections.length - 1}
                onClick={() => move(index, 1)}
              >
                <ArrowDownGlyph />
              </Button>
            </div>
          ))}
          {storageFailed && (
            <p role="status">Couldn’t save these choices on this device.</p>
          )}
        </fieldset>
      )}
    </div>
  );
}
