import type { PersonalBoardDefinition } from '@kontourai/station-contracts/personal-board';
import { useState } from 'react';
import { BoardProjectChoice } from './BoardProjectChoice';
import { BOARD_TEMPLATES, boardFromTemplate } from './board-templates';
export function BoardSetup({
  name,
  projects,
  onChoose,
}: {
  name: string;
  projects: { slug: string; name: string }[];
  onChoose: (definition: PersonalBoardDefinition) => void;
}) {
  const [projectSlug, setProjectSlug] = useState('');
  return (
    <section className="personal-board__setup page-frame__body-inset">
      <BoardProjectChoice
        setup
        projects={projects}
        value={projectSlug}
        onChange={setProjectSlug}
      />
      <div className="personal-board__templates">
        {BOARD_TEMPLATES.map((template) => (
          <button
            key={template.id}
            type="button"
            disabled={
              template.id === 'project' &&
              !projects.some((project) => project.slug === projectSlug)
            }
            onClick={() =>
              onChoose(
                boardFromTemplate(
                  template.id,
                  name === 'Untitled Board' ? template.name : name,
                  template.id === 'project' ? projectSlug : undefined,
                ),
              )
            }
          >
            <strong>{template.name}</strong>
            <span>{template.description}</span>
          </button>
        ))}
      </div>
    </section>
  );
}
