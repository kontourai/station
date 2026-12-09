/**
 * Which of a person's Boards **Add to my apps** made from a plugin pane, and
 * whether each is still as it was made (#6086).
 *
 * `POST /api/me/layouts/from-plugin-pane` (#6000) writes `config.paneApp` on
 * the Board it creates. Nothing else writes it: a copy of a Board drops it
 * (`PersonalLayoutService.clone`). Removing the plugin takes away the Boards
 * that are unchanged; a Board the person has since renamed or given more
 * tabs is theirs, and is kept.
 *
 * A Board made before this record existed carries none, so it is never
 * counted, and it stays the way every Board naming a removed plugin stays.
 */
import type { LayoutConfig } from '@kontourai/station-contracts/layout';

/** What a Board made from a plugin pane records about how it was made. */
export interface PluginPaneAppProvenance {
  plugin: string;
  paneId: string;
  /** The pane's `plugin-component` renderer name, the Board's one tab. */
  component: string;
  /** The Board's name when it was made. */
  name: string;
}

/** The `config` key {@link PluginPaneAppProvenance} is stored under. */
export const PLUGIN_PANE_APP_CONFIG_KEY = 'paneApp';

export function readPluginPaneAppProvenance(
  layout: Pick<LayoutConfig, 'config'>,
): PluginPaneAppProvenance | undefined {
  const value = layout.config[PLUGIN_PANE_APP_CONFIG_KEY];
  if (typeof value !== 'object' || value === null) return undefined;
  const { plugin, paneId, component, name } = value as Record<string, unknown>;
  if (
    typeof plugin !== 'string' ||
    typeof paneId !== 'string' ||
    typeof component !== 'string' ||
    typeof name !== 'string'
  )
    return undefined;
  return { plugin, paneId, component, name };
}

/**
 * `undefined`: not a Board made from this plugin's pane. `unchanged`: it
 * still has its name and its one tab rendering the pane. `changed`: the
 * person renamed it, changed its tabs or built a dashboard on it.
 */
export function pluginPaneAppBoardState(
  layout: Pick<LayoutConfig, 'name' | 'config'>,
  plugin: string,
): 'unchanged' | 'changed' | undefined {
  const made = readPluginPaneAppProvenance(layout);
  if (!made || made.plugin !== plugin) return undefined;
  const { config } = layout;
  const tabs = config.tabs;
  const only = Array.isArray(tabs) && tabs.length === 1 ? tabs[0] : undefined;
  const component =
    typeof only === 'object' && only !== null
      ? (only as { component?: unknown }).component
      : undefined;
  const unchanged =
    layout.name === made.name &&
    config.plugin === plugin &&
    config.dashboard === undefined &&
    config.dashboardProposal === undefined &&
    typeof component === 'object' &&
    component !== null &&
    (component as { kind?: unknown }).kind === 'plugin-component' &&
    (component as { name?: unknown }).name === made.component;
  return unchanged ? 'unchanged' : 'changed';
}

/** A Board named in the remove question. */
export interface PluginPaneAppBoardRef {
  slug: string;
  name: string;
}

/**
 * The caller's Boards made from `plugin`'s panes: `remove` lists the
 * unchanged ones removing the plugin takes away, `keep` the changed ones it
 * leaves.
 */
export function pluginPaneAppBoards(
  boards: readonly LayoutConfig[],
  plugin: string,
): { remove: PluginPaneAppBoardRef[]; keep: PluginPaneAppBoardRef[] } {
  const remove: PluginPaneAppBoardRef[] = [];
  const keep: PluginPaneAppBoardRef[] = [];
  for (const board of boards) {
    const state = pluginPaneAppBoardState(board, plugin);
    if (state === undefined) continue;
    (state === 'unchanged' ? remove : keep).push({
      slug: board.slug,
      name: board.name,
    });
  }
  return { remove, keep };
}
