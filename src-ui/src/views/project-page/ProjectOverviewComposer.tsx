import type { ProjectConfig } from '@kontourai/station-contracts/project';
import { useState } from 'react';
import { createPortal } from 'react-dom';
import { HomeStartComposer } from '../../components/home/HomeStartComposer';
import { InlineLink } from '../../components/InlineLink';
import { NavRow } from '../../components/NavRow';
import { PageSection } from '../../components/PageSection';
import '../../components/Segmented.css';
import { useNavigationActions } from '../../contexts/NavigationContext';
import { describeProjectChatDefault } from '../../hooks/useResolvedProjectChatDefault';
import { requestTaskShaping } from '../../lib/task-shaping';
import { ProjectDefaultsCard } from './ProjectDefaultsCard';
import { useProjectSearch } from './project-room-navigation';

export function ProjectOverviewComposer({
  project,
  ready,
  defaultsOutlet,
}: {
  project: ProjectConfig;
  ready: boolean;
  defaultsOutlet: HTMLElement | null;
}) {
  const search = new URLSearchParams(useProjectSearch());
  const taskRequested = search.get('compose') === 'task';
  const [pickedMode, setPickedMode] = useState<'chat' | 'task'>();
  const taskMode = pickedMode ? pickedMode === 'task' : taskRequested;
  const [focus, setFocus] = useState(0);
  const { navigate } = useNavigationActions();
  const projectPath = `/projects/${encodeURIComponent(project.slug)}`;
  const settings = `${projectPath}/settings`;

  function choose(next: 'chat' | 'task') {
    setPickedMode(next);
    setFocus((value) => value + 1);
  }

  return (
    <>
      <div>
        <fieldset className="segmented" aria-label="What to start">
          <button
            type="button"
            className="segmented__option"
            aria-pressed={!taskMode}
            onClick={() => choose('chat')}
          >
            Chat
          </button>
          <button
            type="button"
            className="segmented__option"
            aria-pressed={taskMode}
            onClick={() => choose('task')}
          >
            Task
          </button>
        </fieldset>
        <HomeStartComposer
          projectSlug={project.slug}
          compact
          projectPrompt={`What should we do in ${project.name}?`}
          projectFocus={focus || ready || taskRequested ? focus : undefined}
          onShapeTask={
            taskMode
              ? (initialPrompt) =>
                  requestTaskShaping({
                    projectSlug: project.slug,
                    initialPrompt,
                  })
              : undefined
          }
          renderProjectDefaults={
            defaultsOutlet
              ? (selection) =>
                  createPortal(
                    <ProjectDefaultsCard
                      defaults={describeProjectChatDefault(selection)}
                      onChange={() =>
                        navigate(settings, { section: 'new-chat' })
                      }
                    />,
                    defaultsOutlet,
                  )
              : undefined
          }
        />
      </div>
      {ready && (
        <PageSection title={`${project.name} is ready`}>
          <ul className="project-overview__next">
            <li>
              <NavRow label="Start a chat" onClick={() => choose('chat')} />
            </li>
            <li>
              <NavRow label="Plan a task" onClick={() => choose('task')} />
            </li>
            <li>
              <InlineLink
                className="nav-row project-overview__next-link"
                to={
                  project.workingDirectory
                    ? `${projectPath}/files`
                    : `${settings}?section=workspace`
                }
              >
                {project.workingDirectory ? 'Add files' : 'Choose a folder'}
              </InlineLink>
            </li>
          </ul>
        </PageSection>
      )}
    </>
  );
}
