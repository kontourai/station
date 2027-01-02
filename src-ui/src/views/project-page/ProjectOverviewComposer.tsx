import type { ProjectConfig } from '@kontourai/station-contracts/project';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { HomeStartComposer } from '../../components/home/HomeStartComposer';
import { InlineLink } from '../../components/InlineLink';
import { NavRow } from '../../components/NavRow';
import { PageSection } from '../../components/PageSection';
import { StationPath } from '../../components/StationPath';
import { useIsMobile } from '../../hooks/useIsMobile';
import {
  describeProjectChatDefault,
  type ProjectStartDefaults,
} from '../../hooks/useResolvedProjectChatDefault';
import '../../components/Segmented.css';
import {
  afterInitialStartup,
  initialStartupIsActive,
} from '../../lib/startup-presentation';
import { requestTaskShaping } from '../../lib/task-shaping';
import { useProjectSearch } from './project-room-navigation';

export function ProjectOverviewComposer({
  project,
  ready,
  renderLayout,
}: {
  project: ProjectConfig;
  ready: boolean;
  renderLayout: (
    composer: ReactNode,
    defaults?: ProjectStartDefaults,
  ) => ReactNode;
}) {
  const search = new URLSearchParams(useProjectSearch());
  const taskRequested = search.get('compose') === 'task';
  const [pickedMode, setPickedMode] = useState<'chat' | 'task'>();
  const taskMode = pickedMode ? pickedMode === 'task' : taskRequested;
  const input = useRef<HTMLTextAreaElement>(null);
  const mobile = useIsMobile();
  const focusOnEntry = taskRequested || (ready && !mobile);
  useEffect(() => {
    if (!focusOnEntry) return;
    // The launch dialog makes the page inert. A late Project must still
    // leave someone who moved into the sidebar where they are.
    const focus = () => {
      if (document.activeElement === document.body)
        input.current?.focus({ preventScroll: true });
    };
    if (initialStartupIsActive()) return afterInitialStartup(focus);
    focus();
  }, [focusOnEntry]);
  const projectPath = `/projects/${encodeURIComponent(project.slug)}`;
  const settings = `${projectPath}/settings`;

  function choose(next: 'chat' | 'task') {
    setPickedMode(next);
    input.current?.focus({ preventScroll: true });
  }

  return (
    <HomeStartComposer
      projectSlug={project.slug}
      compact
      projectPrompt={`What should we do in ${project.name}?`}
      projectInputRef={input}
      onShapeTask={
        taskMode
          ? (initialPrompt) =>
              requestTaskShaping({
                projectSlug: project.slug,
                initialPrompt,
              })
          : undefined
      }
      renderProjectLayout={(composer, selection) =>
        renderLayout(
          <>
            <div className="project-overview__start">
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
              {composer}
            </div>
            {ready && (
              <PageSection
                title={`${project.name} is ready`}
                // Also when Station had to take another name than it had said.
                description={
                  project.workingDirectory && (
                    <>
                      In <StationPath path={project.workingDirectory} short />
                    </>
                  )
                }
              >
                <ul className="project-overview__next">
                  <li>
                    <NavRow
                      label="Start a chat"
                      onClick={() => choose('chat')}
                    />
                  </li>
                  <li>
                    <NavRow
                      label="Plan a task"
                      onClick={() => choose('task')}
                    />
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
                      {project.workingDirectory
                        ? 'Add files'
                        : 'Choose a folder'}
                    </InlineLink>
                  </li>
                </ul>
              </PageSection>
            )}
          </>,
          selection && describeProjectChatDefault(selection),
        )
      }
    />
  );
}
