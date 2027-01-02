import {
  setShowEstimatedCosts,
  useShowEstimatedCosts,
} from '../../lib/cost-formatting';
import { Toggle } from '../Toggle';

export function EstimatedCostsSetting() {
  const checked = useShowEstimatedCosts();
  return (
    <Toggle
      label="Show estimated costs"
      checked={checked}
      onChange={setShowEstimatedCosts}
    >
      Show estimates
    </Toggle>
  );
}
