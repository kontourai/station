import {
  setShowEstimatedCosts,
  useShowEstimatedCosts,
} from '../../lib/cost-formatting';

export function EstimatedCostsSetting() {
  const checked = useShowEstimatedCosts();
  return (
    <label>
      <input
        type="checkbox"
        role="switch"
        aria-checked={checked}
        aria-label="Show estimated costs"
        checked={checked}
        onChange={(event) => setShowEstimatedCosts(event.target.checked)}
      />{' '}
      Show estimates
    </label>
  );
}
