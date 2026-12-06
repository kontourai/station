import {
  applyReturnFocus,
  captureReturnFocus,
} from '@kontourai/station-shared/return-focus';
import { lazy, useEffect, useMemo } from 'react';
import { navigationStore } from '../contexts/navigation-store';
import { dropReturnIntent, expectReturnTo } from '../hooks/sectionFocusIntent';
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
  // Where New project was opened from, read when this route is entered (not
  // when the component first mounts: one instance serves the settings route and
  // the form): the entry just before this one, when this page load saw it. A
  // launcher that opened it from Automations (the sidebar, Ctrl+N) or from a
  // settings section gets that page back; a direct load of /projects/new has no
  // earlier entry and falls back to the outlet.
  // biome-ignore lint/correctness/useExhaustiveDependencies: read on entering a route type, not on every render.
  const returnTo = useMemo(() => {
    const previous = navigationStore.adjacentLocation(-1);
    return previous && previous.pathname !== '/projects/new' ? previous : null;
  }, [route.type]);
  // One instance serves the settings route and the form, and ends only when the
  // person leaves both: that ends a return intent the settings page never saw.
  useEffect(() => dropReturnIntent, []);
  // The control that opened this route, named while it is still on screen: a
  // card on Home leaves the document with Home, so the dialog (which captures
  // its opener only once it mounts, after that) finds nothing to return to and
  // lands on a landmark. A launcher that marks itself with `data-return-key`
  // gets focus back when this route ends, on the same control as Home draws it
  // again. The sidebar's own opener persists, and the dialog restores it.
  // biome-ignore lint/correctness/useExhaustiveDependencies: read on entering a route type, not on every render.
  const openerKey = useMemo(
    () =>
      captureReturnFocus()
        .map((node) => node.getAttribute('data-return-key'))
        .find((key) => key !== null) ?? null,
    [route.type],
  );
  useEffect(() => {
    if (!openerKey) return;
    return () => {
      // After this route's page has been replaced by the one it returned to.
      requestAnimationFrame(() => {
        const opener = document.querySelector<HTMLElement>(
          `[data-return-key="${CSS.escape(openerKey)}"]`,
        );
        if (opener) applyReturnFocus([opener]);
      });
    };
  }, [openerKey]);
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
        if (returnTo) {
          // The page it returns to may be a settings section, which would take
          // focus from the opener the dialog is about to return it to. Say which
          // return this is, so only it is left alone.
          expectReturnTo(returnTo);
          window.history.go(-1);
        } else onReturnToOutlet();
      }}
    />
  );
}
