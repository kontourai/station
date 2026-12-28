import { useRef, useState } from 'react';
import { devicePaneStorage } from '../../workspace-panes/devicePaneStateStorage';
import { DisclosureToggle } from '../DisclosureToggle';
import { SettingsGlyph } from '../icons/Glyph';
import { SectionLayoutEditor } from '../SectionLayoutEditor';

const previews = {
  running: 'identity',
  lineage: 'timeline',
  usage: 'meter',
  checks: 'checklist',
} as const;
const STORAGE_KEY = 'station.chat-inspector.sections';
export const detailLabels = {
  running: 'Now running',
  // What a person reads; the id `lineage` stays, so saved choices hold.
  lineage: 'Where it came from',
  usage: 'Usage',
  checks: 'Checks',
} as const;
export type DetailSectionId = keyof typeof detailLabels;
type SectionPreference = { id: DetailSectionId; shown: boolean };
const defaults: SectionPreference[] = [
  { id: 'running', shown: true },
  { id: 'checks', shown: true },
  { id: 'lineage', shown: true },
  { id: 'usage', shown: true },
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
  const group = useRef<HTMLFieldSetElement>(null);

  return (
    <div className="chat-inspector__customization">
      <DisclosureToggle
        expanded={open}
        onToggle={() => {
          setOpen(!open);
          if (!open)
            requestAnimationFrame(() =>
              group.current?.scrollIntoView?.({ block: 'nearest' }),
            );
        }}
      >
        <SettingsGlyph /> Customize
      </DisclosureToggle>
      {open && (
        <fieldset ref={group} className="chat-inspector__section-picker">
          <legend className="sr-only">Details sections</legend>
          <SectionLayoutEditor
            items={sections}
            describe={({ id, shown }) => ({
              id,
              shown,
              label: detailLabels[id],
              preview: previews[id],
            })}
            onReorder={save}
            onToggle={({ id }, shown) =>
              save(
                sections.map((section) =>
                  section.id === id ? { id, shown } : section,
                ),
              )
            }
          />
          {storageFailed && (
            <p role="status">Couldn’t save these choices on this device.</p>
          )}
        </fieldset>
      )}
    </div>
  );
}
