import { useId } from 'react';
import { SegmentedChoice } from '../SegmentedChoice';
import { usagePeriods } from './usage-view-model';

type Days = (typeof usagePeriods)[number];

export function UsagePeriod({
  value,
  onChange,
}: {
  value: Days;
  onChange: (value: Days) => void;
}) {
  return (
    <SegmentedChoice
      name={useId()}
      label="Period"
      value={value}
      options={usagePeriods.map((value) => ({ value, label: `${value} days` }))}
      onChange={onChange}
    />
  );
}
