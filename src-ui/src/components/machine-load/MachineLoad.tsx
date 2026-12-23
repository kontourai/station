import {
  type MachineLoadLevel,
  type MachineLoad as MachineLoadReading,
  type MachineLoadSpace,
  worstMachineLoadLevel,
} from '@kontourai/station-contracts/system-status';
import { type ReactNode, useId } from 'react';
import { formatBytes } from '../../utils/formatBytes';
import { StatusChip } from '../StatusChip';
import '../AllowanceMeter.css';
import './MachineLoad.css';

const TONES = {
  fine: 'positive',
  elevated: 'caution',
  severe: 'negative',
} as const satisfies Record<MachineLoadLevel, string>;

const BARS = {
  fine: '',
  elevated: ' allowance-meter--low',
  severe: ' allowance-meter--critical',
} as const satisfies Record<MachineLoadLevel, string>;

const OVERALL = {
  fine: 'Running well',
  elevated: 'Under strain',
  severe: 'Overloaded',
} as const satisfies Record<MachineLoadLevel, string>;

/** Why a resource is not fine, in place of a color alone. */
const WAITING = {
  elevated: 'Some work is waiting',
  severe: 'Work is stalling',
} as const;
const SHORT = {
  elevated: 'Running low',
  severe: 'Almost full',
} as const;

function Row({
  label,
  level,
  usedPercent,
  value,
  problem,
}: {
  label: string;
  level: MachineLoadLevel;
  usedPercent: number;
  value: string;
  problem: { elevated: string; severe: string };
}) {
  const trouble = level === 'fine' ? undefined : problem[level];
  return (
    <div className="machine-load__row" data-level={level}>
      <dt>{label}</dt>
      <dd>
        <meter
          className={`allowance-meter${BARS[level]}`}
          min={0}
          max={100}
          value={usedPercent}
          aria-label={`${label} in use`}
          aria-valuetext={trouble ? `${value}. ${trouble}` : value}
        />
        <span className="machine-load__value">{value}</span>
        {trouble && <span className="machine-load__trouble">{trouble}</span>}
      </dd>
    </div>
  );
}

function spaceRow(
  label: string,
  space: MachineLoadSpace | undefined,
  problem: { elevated: string; severe: string },
) {
  if (!space) return null;
  return (
    <Row
      label={label}
      level={space.level}
      usedPercent={Math.round(
        100 * (1 - space.availableBytes / space.totalBytes),
      )}
      value={`${formatBytes(space.availableBytes)} free of ${formatBytes(space.totalBytes)}`}
      problem={problem}
    />
  );
}

/**
 * How a machine is coping: a level first, then the numbers behind it. A
 * resource that was not read or is not shared has no row.
 */
export function MachineLoad({
  load,
  note,
}: {
  load: MachineLoadReading;
  note?: ReactNode;
}) {
  const heading = useId();
  const level = worstMachineLoadLevel(load);
  if (!level) return null;
  return (
    <section className="machine-load" aria-labelledby={heading}>
      <div className="machine-load__header">
        <h4 id={heading}>Machine load</h4>
        <StatusChip tone={TONES[level]}>{OVERALL[level]}</StatusChip>
      </div>
      <dl>
        {load.cpu && (
          <Row
            label="CPU"
            level={load.cpu.level}
            usedPercent={load.cpu.busyPercent}
            value={`${Math.round(load.cpu.busyPercent)}% of ${load.cpu.cpuCount} ${load.cpu.cpuCount === 1 ? 'core' : 'cores'}`}
            problem={WAITING}
          />
        )}
        {spaceRow('Memory', load.memory, WAITING)}
        {spaceRow('Disk', load.storage, SHORT)}
      </dl>
      {note}
    </section>
  );
}
