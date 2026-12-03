import type { ReactNode } from 'react';
import './ProviderHeading.css';

/**
 * The title of a provider's page: its mark, its name, its state and its tag on
 * one line. The key page and the subscription page both draw it, so two pages
 * of one family never read as two products.
 */
export function ProviderHeading({
  icon,
  name,
  pill,
  tag,
}: {
  icon: ReactNode;
  name: string;
  pill: ReactNode;
  tag?: ReactNode;
}) {
  return (
    <span className="provider-heading">
      <span className="provider-heading__tile" aria-hidden="true">
        {icon}
      </span>
      {name}
      {pill}
      {tag}
    </span>
  );
}
