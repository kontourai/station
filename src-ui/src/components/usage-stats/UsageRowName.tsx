import type { UsageRollupRow } from '@kontourai/station-contracts/usage-rollup';
import { InfoTip } from '../InfoTip';
import type { UsageGroup } from './usage-view-model';

/** A table row's name. A bill names a model by its exact ID, so that is one press away. */
export function UsageRowName({
  row,
  group,
  name,
}: {
  row: UsageRollupRow;
  group: UsageGroup;
  name: string;
}) {
  const id = group === 'model' ? row.key.slice('model:'.length) : '';
  if (!id || name === 'Unattributed' || name.includes(id)) return name;
  return (
    <>
      {name}
      <InfoTip label={name}>
        Model ID: <code>{id}</code>
      </InfoTip>
    </>
  );
}
