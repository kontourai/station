import type { PersonalBoardDefinition } from '@kontourai/station-contracts/personal-board';
import { useState } from 'react';
import { Button } from '../../components/Button';
import { DisclosureToggle } from '../../components/DisclosureToggle';
import { SectionLayoutEditor } from '../../components/SectionLayoutEditor';
import { BoardSectionEditor } from './BoardSectionEditor';
import { newBoardSection, SECTION_KINDS } from './board-templates';

export function BoardEditor({
  definition,
  update,
  pending,
  projects,
  validationError,
}: {
  definition: PersonalBoardDefinition;
  update: (definition: PersonalBoardDefinition) => void;
  pending: boolean;
  projects: { slug: string; name: string }[];
  validationError?: string;
}) {
  const [adding, setAdding] = useState(!definition.sections.length);
  const [expanded, setExpanded] = useState<string[]>([]);
  const collapse = (id: string) =>
    setExpanded((open) => open.filter((key) => key !== id));
  return (
    <section
      className="personal-board__editor page-frame__body-inset"
      aria-label="Edit Board"
    >
      <fieldset disabled={pending}>
        <div className="personal-board__identity-fields">
          <label>
            Board name
            <input
              value={definition.name}
              maxLength={120}
              onChange={(event) =>
                update({ ...definition, name: event.target.value })
              }
            />
          </label>
          <label>
            Description
            <textarea
              rows={2}
              maxLength={1000}
              value={definition.description}
              onChange={(event) =>
                update({
                  ...definition,
                  description: event.target.value,
                })
              }
            />
          </label>
        </div>
        {definition.sections.length > 0 && (
          <div className="personal-board__arrange">
            <h2>Sections</h2>
            <SectionLayoutEditor
              items={definition.sections}
              describe={(section) => ({
                id: section.id,
                label: section.title.trim() || section.kind,
                preview: section.width,
                editor: {
                  expanded: expanded.includes(section.id),
                  toggle: () =>
                    expanded.includes(section.id)
                      ? collapse(section.id)
                      : setExpanded([...expanded, section.id]),
                  content: (
                    <BoardSectionEditor
                      section={section}
                      projects={projects}
                      onChange={(next) =>
                        update({
                          ...definition,
                          sections: definition.sections.map((item) =>
                            item.id === next.id ? next : item,
                          ),
                        })
                      }
                      onRemove={() => {
                        collapse(section.id);
                        update({
                          ...definition,
                          sections: definition.sections.filter(
                            (item) => item.id !== section.id,
                          ),
                        });
                      }}
                    />
                  ),
                },
              })}
              onReorder={(sections) => update({ ...definition, sections })}
            />
          </div>
        )}
        <div className="personal-board__add">
          <DisclosureToggle
            expanded={adding}
            onToggle={() => setAdding(!adding)}
          >
            Add a section
          </DisclosureToggle>
          {adding && (
            <div>
              {SECTION_KINDS.map((entry) => (
                <Button
                  key={entry.kind}
                  disabled={definition.sections.length >= 24}
                  title={entry.description}
                  onClick={() => {
                    const section = newBoardSection(entry.kind);
                    setExpanded([...expanded, section.id]);
                    setAdding(false);
                    update({
                      ...definition,
                      sections: [...definition.sections, section],
                    });
                  }}
                >
                  {entry.label}
                </Button>
              ))}
            </div>
          )}
        </div>
        {validationError && <p role="alert">{validationError}</p>}
      </fieldset>
    </section>
  );
}
