import { lazy, useState } from 'react';
import { navigationStore } from '../contexts/navigation-store';
import type { NavigationView } from '../types';

const NewProjectModal = lazy(() =>
  import('../components/modals/NewProjectModal').then((module) => ({
    default: module.NewProjectModal,
  })),
);
const ProjectSettingsView = lazy(() =>
  import('../views/ProjectSettingsView').then((module) => ({
    default: module.ProjectSettingsView,
  })),
);

export function ProjectAdminRoute({
  route,
  onReturnToOutlet,
}: {
  route: Extract<NavigationView, { type: 'project-new' | 'project-edit' }>;
  onReturnToOutlet: () => void;
}) {
  // Where New project was opened from, read once when the route is entered:
  // the entry just before this one, when this page load saw it. A launcher
  // that opened it from Automations (the sidebar, Ctrl+N) gets Automations
  // back; a direct load of /projects/new has no earlier entry and falls back to
  // the outlet.
  const [returnTo] = useState(() => {
    const previous = navigationStore.adjacentLocation(-1);
    return previous && previous.pathname !== '/projects/new' ? previous : null;
  });
  if (route.type === 'project-edit')
    return <ProjectSettingsView slug={route.slug} />;
  return (
    <NewProjectModal
      isOpen
      onClose={() => {
        if (window.location.pathname !== '/projects/new') return;
        // Travel back past the form's own entry rather than pushing a copy of
        // the page it came from: a push would leave the form one Back away.
        // The dialog folds its own history layer on close, which is its own
        // single step back; this is the form's.
        if (returnTo) window.history.go(-1);
        else onReturnToOutlet();
      }}
    />
  );
}
