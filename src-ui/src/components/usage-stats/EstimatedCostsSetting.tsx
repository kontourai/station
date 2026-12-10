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
        checked={checked}
        onChange={(event) => setShowEstimatedCosts(event.target.checked)}
      />{' '}
      Show estimated costs
    </label>
  );
}
