import { type RegionId, regionLabel } from '../regions/region-model';

/** Where a tab goes, in the words of every panel menu, Chat's own included. */
export const moveToPanelLabel = (region: RegionId) =>
  region === 'main'
    ? 'Move to the main area'
    : `Move to the ${regionLabel(region).toLowerCase()} panel`;

/** The bottom panel's: whether it keeps a bar while it is closed. */
export interface ClosedBarChoice {
  shown: boolean;
  onChange: (shown: boolean) => void;
}

export const closedBarAction = ({ shown, onChange }: ClosedBarChoice) => ({
  key: 'region-closed-bar',
  label: shown
    ? 'Hide this bar when the panel is closed'
    : 'Show this bar when the panel is closed',
  onSelect: () => onChange(!shown),
});
