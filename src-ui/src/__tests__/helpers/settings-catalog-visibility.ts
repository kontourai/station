import { SETTINGS_CATALOG } from '../../views/settings/settings-catalog';

/**
 * The catalog ids a Settings view should render for one host, derived from
 * each entry's `conditional` alone. It is the completeness oracle: kept apart
 * from the view's own filtering so the rendered set is checked against an
 * independent answer rather than against itself.
 */
export function visibleCatalogIds(options: {
  isMobile: boolean;
  isDesktop: boolean;
  /** Absent reads as "not the operator" — the fail-closed direction (#2067). */
  isOperator?: boolean;
  developerToolsEnabled?: boolean;
  experimentalTrustEnabled?: boolean;
  experimentalStationRoutesEnabled?: boolean;
  chatWorkspaceEnabled?: boolean;
  projectSharingSettingEnabled?: boolean;
}) {
  return SETTINGS_CATALOG.filter((entry) => {
    // A target that needs Developer tools as well as its own condition.
    if (entry.requiresDeveloperTools && options.developerToolsEnabled !== true)
      return false;
    if (entry.conditional === 'mobile') return options.isMobile;
    if (entry.conditional === 'desktop') return options.isDesktop;
    if (entry.conditional === 'developer')
      return options.developerToolsEnabled === true;
    if (entry.conditional === 'experimental-trust')
      return options.experimentalTrustEnabled === true;
    if (entry.conditional === 'experimental-station-routes')
      return options.experimentalStationRoutesEnabled === true;
    if (entry.conditional === 'chat-workspace')
      return options.chatWorkspaceEnabled === true;
    // Shown only with a host authority (AccountSharingSection).
    if (entry.id === 'project-sharing')
      return options.projectSharingSettingEnabled === true;
    if (entry.conditional === 'operator') return options.isOperator === true;
    return true;
  }).map((entry) => entry.id);
}
