import type { ProjectSharedTaskSummary } from '@kontourai/station-contracts/project-shared-task';
import { taskStatusLabel } from '@kontourai/station-contracts/task-graph';
import { Button } from '../Button';
import { ProjectIcon } from '../icons/ProjectIcon';
import '../needs/row-words.css';
import './SharedProjects.css';

/** A Project somebody shares with this person, as one block of rows. */
export interface SharedProject {
  id: string;
  slug: string;
  name: string;
  icon?: string;
  /** One line under its name, such as where something is new. */
  detail?: string;
  /** Something in it is new; `detail` says what. */
  isNew?: boolean;
  /** The Tasks to show under it. */
  tasks?: readonly ProjectSharedTaskSummary[];
  /** How many are shared in all, when more than are shown. */
  allTasks?: number;
}

/**
 * What is shared with an invited person. The page that shows it says where a
 * Project or a Task opens.
 */
export function SharedProjects({
  projects,
  label,
  onOpen,
  onOpenTask,
  onOpenTasks,
}: {
  projects: readonly SharedProject[];
  label: string;
  onOpen: (project: SharedProject) => void;
  onOpenTask?: (project: SharedProject, task: ProjectSharedTaskSummary) => void;
  onOpenTasks?: (project: SharedProject) => void;
}) {
  return (
    <ul className="shared-projects" aria-label={label}>
      {projects.map((project) => (
        <li key={project.id} className="shared-projects__project">
          <div className="shared-projects__row">
            <span className="shared-projects__icon">
              <ProjectIcon project={project} size={24} fallback="initials" />
            </span>
            <span className="shared-projects__words">
              <span className="need-row__title">{project.name}</span>
              {project.detail && (
                <span className="need-row__detail">{project.detail}</span>
              )}
            </span>
            {project.isNew && (
              <span className="shared-projects__new">
                <span className="sr-only">unread</span>
              </span>
            )}
            <Button
              size="sm"
              aria-label={`Open ${project.name}`}
              onClick={() => onOpen(project)}
            >
              Open
            </Button>
          </div>
          {project.tasks && project.tasks.length > 0 && (
            <ul aria-label={`Shared Tasks in ${project.name}`}>
              {project.tasks.map((task) => (
                <li key={task.shareId}>
                  <button
                    type="button"
                    className="shared-projects__task"
                    onClick={() => onOpenTask?.(project, task)}
                  >
                    <span className="need-row__title">{task.task.title}</span>{' '}
                    <span className="need-row__time">
                      {taskStatusLabel(task.task.status)}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          {project.allTasks !== undefined && (
            <button
              type="button"
              className="shared-projects__task shared-projects__all"
              onClick={() => onOpenTasks?.(project)}
            >
              All {project.allTasks.toLocaleString()} Tasks
              <span className="sr-only"> in {project.name}</span>
            </button>
          )}
        </li>
      ))}
    </ul>
  );
}
