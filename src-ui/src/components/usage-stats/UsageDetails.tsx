import { type ReactNode, useId, useState } from 'react';
import { DisclosureToggle } from '../DisclosureToggle';

export function UsageDetails({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  const id = useId();
  const [expanded, setExpanded] = useState(false);
  return (
    <div className="usage-details">
      <DisclosureToggle
        expanded={expanded}
        controls={id}
        onToggle={() => setExpanded((value) => !value)}
      >
        {label}
      </DisclosureToggle>
      <div id={id} hidden={!expanded}>
        {expanded && children}
      </div>
    </div>
  );
}

export function TokenCostDetails({
  children,
  hasCost,
}: {
  children: ReactNode;
  hasCost: boolean;
}) {
  return (
    <UsageDetails label="Tokens & costs">
      <p>
        A dash (—) means not reported.{' '}
        {hasCost
          ? 'Engine costs can be partial.'
          : 'No engine reported cost for these rows.'}
      </p>
      {children}
      <p>
        Check your provider account for actual charges, subscription fees and
        quota use.
      </p>
    </UsageDetails>
  );
}
