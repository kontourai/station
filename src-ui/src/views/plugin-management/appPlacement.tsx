import {
  isWorkspacePaneAppScreen,
  parseWorkspacePaneDescriptor,
} from '@kontourai/station-contracts/workspace-pane';
import {
  useAddPluginLayoutAppMutation,
  useAddPluginPaneAppMutation,
  useAddProjectLayoutFromPluginMutation,
  usePluginLayoutAppsCapability,
  usePluginPaneAppsCapability,
} from '@kontourai/station-sdk';
import { Field, Select } from '@kontourai/ui/react';
import { useEffect, useState } from 'react';
import { Checkbox } from '../../components/Checkbox';
import { useProjects } from '../../contexts/ProjectsContext';
import { useSurfaceVisibilityFlags } from '../../hooks/useSurfaceVisibilityFlags';
import { describeStationFailure } from '../../utils/stationFailure';
import type { PreviewData } from './types';

/** The screen an install review can put in the sidebar as one Apps row. */
export type SidebarTarget =
  | { kind: 'layout'; layoutSlug: string }
  | { kind: 'pane'; paneId: string };

/** Where the person chose to put the app, sent with the confirm. */
export interface AppPlacement {
  sidebar: SidebarTarget | null;
  /** A project to add the app's layout to, as a view. */
  project: { slug: string; name: string } | null;
}

/**
 * The app's screen the review would put in the sidebar: its layout, or else
 * its first pane that needs no project. Skipped components are not offered.
 */
function sidebarTarget(
  preview: PreviewData,
  skips: ReadonlySet<string>,
): SidebarTarget | null {
  const manifest = preview.manifest;
  if (!manifest) return null;
  const layout = preview.components.find(
    (component) => component.type === 'layout',
  );
  if (
    layout &&
    manifest.layout?.slug &&
    !skips.has(`${layout.type}:${layout.id}`)
  )
    return { kind: 'layout', layoutSlug: manifest.layout.slug };
  for (const pane of manifest.workspacePanes ?? []) {
    if (skips.has(`pane:${pane.id}`)) continue;
    const descriptor = parseWorkspacePaneDescriptor(pane);
    if (
      descriptor &&
      descriptor.provenance.pluginId === manifest.name &&
      isWorkspacePaneAppScreen(descriptor)
    )
      return { kind: 'pane', paneId: descriptor.id };
  }
  return null;
}

/** Whether the app has a screen the review could place: a layout or a pane. */
export function offersPlacement(
  preview: PreviewData,
  skips: ReadonlySet<string>,
): boolean {
  return (
    sidebarTarget(preview, skips) !== null ||
    preview.components.some(
      (component) =>
        component.type === 'layout' &&
        !skips.has(`${component.type}:${component.id}`),
    )
  );
}

/**
 * "Where it goes" in the install review (#5462, `apps-05` change 1): the
 * sidebar, only for you, when the Plugin apps preview is on and the host can
 * add this kind of screen; and a project, as a view, when the app has a
 * layout. Reports the choice through `onChange`; with the preview off it
 * reports nothing, so the caller keeps its own flow.
 */
export function WhereItGoes({
  preview,
  skips,
  disabled,
  onChange,
}: {
  preview: PreviewData;
  skips: ReadonlySet<string>;
  disabled: boolean;
  onChange: (placement: AppPlacement | undefined) => void;
}) {
  const previewOn = useSurfaceVisibilityFlags().has('pane-apps');
  const target = previewOn ? sidebarTarget(preview, skips) : null;
  const layoutApps = usePluginLayoutAppsCapability(target?.kind === 'layout');
  const paneApps = usePluginPaneAppsCapability(target?.kind === 'pane');
  // Only Station's own "no" takes the sidebar away. Before it has answered, or
  // when it couldn't, the choice stands.
  const outdated =
    (target?.kind === 'pane' ? paneApps : layoutApps).data === false;
  const offersProject =
    previewOn &&
    preview.components.some(
      (component) =>
        component.type === 'layout' &&
        !skips.has(`${component.type}:${component.id}`),
    );
  const [toSidebar, setToSidebar] = useState(true);
  const [chosenProject, setChosenProject] = useState<{
    slug: string;
    name: string;
  } | null>(null);
  const sidebar = !outdated && toSidebar ? target : null;
  const project = offersProject ? chosenProject : null;
  const sidebarKey = sidebar
    ? sidebar.kind === 'layout'
      ? `layout:${sidebar.layoutSlug}`
      : `pane:${sidebar.paneId}`
    : '';
  // biome-ignore lint/correctness/useExhaustiveDependencies: keyed by value
  useEffect(() => {
    onChange(previewOn ? { sidebar, project } : undefined);
  }, [previewOn, sidebarKey, project?.slug, onChange]);
  if (!previewOn) return null;
  return (
    <section
      className="plugins__preview-placement"
      aria-labelledby="install-preview-placement"
    >
      <h4 id="install-preview-placement" className="plugins__preview-heading">
        Where it goes
      </h4>
      {target && !outdated ? (
        <Checkbox
          checked={toSidebar}
          disabled={disabled}
          onChange={setToSidebar}
        >
          Your sidebar, under Apps · only you
        </Checkbox>
      ) : target ? (
        <p className="plugins__preview-note">
          Update Station to add it to your sidebar.
        </p>
      ) : null}
      {offersProject && (
        <ProjectViewChoice
          value={chosenProject?.slug ?? ''}
          disabled={disabled}
          onChange={setChosenProject}
        />
      )}
    </section>
  );
}

/** "A project, as a view": read only when the review offers it. */
function ProjectViewChoice({
  value,
  disabled,
  onChange,
}: {
  value: string;
  disabled: boolean;
  onChange: (project: { slug: string; name: string } | null) => void;
}) {
  const { projects } = useProjects();
  if (projects.length === 0) return null;
  return (
    <Field label="A project, as a view" htmlFor="install-preview-project">
      <Select
        id="install-preview-project"
        value={value}
        disabled={disabled}
        onChange={(event) => {
          const project = projects.find(
            (option) => option.slug === event.target.value,
          );
          onChange(project ? { slug: project.slug, name: project.name } : null);
        }}
      >
        <option value="">Not now</option>
        {projects.map((option) => (
          <option key={option.slug} value={option.slug}>
            {option.name}
          </option>
        ))}
      </Select>
    </Field>
  );
}

/**
 * Puts a just-installed app where the review said. Answers the failures in
 * plain words, one per placement that did not happen; the install itself
 * has already succeeded and is not undone.
 */
export function usePlaceInstalledApp() {
  const addLayoutApp = useAddPluginLayoutAppMutation();
  const addPaneApp = useAddPluginPaneAppMutation();
  const addToProject = useAddProjectLayoutFromPluginMutation();
  return async (
    pluginName: string,
    displayName: string,
    placement: AppPlacement,
  ): Promise<string[]> => {
    const failures: string[] = [];
    const target = placement.sidebar;
    if (target) {
      try {
        if (target.kind === 'layout')
          await addLayoutApp.mutateAsync({
            plugin: pluginName,
            layoutSlug: target.layoutSlug,
          });
        else
          await addPaneApp.mutateAsync({
            plugin: pluginName,
            paneId: target.paneId,
          });
      } catch (error) {
        failures.push(
          `${displayName} is installed but not in your sidebar: ${describeStationFailure(error as Error).body}`,
        );
      }
    }
    if (placement.project) {
      try {
        await addToProject.mutateAsync({
          projectSlug: placement.project.slug,
          plugin: pluginName,
        });
      } catch (error) {
        failures.push(
          `${displayName} is installed but not in ${placement.project.name}: ${describeStationFailure(error as Error).body}`,
        );
      }
    }
    return failures;
  };
}
