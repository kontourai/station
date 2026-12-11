import type { ReactNode } from 'react';
import './CustomizeDetailTitle.css';

/**
 * The title of a Customize item's own page: its mark, its name, its state and
 * its tag on one line. A provider's page, a subscription's page and an
 * engine's page all draw it, so pages of one family never read as products.
 */
export function CustomizeDetailTitle({
  icon,
  name,
  status,
  tag,
}: {
  icon: ReactNode;
  name: ReactNode;
  /** The state pill. */
  status?: ReactNode;
  tag?: ReactNode;
}) {
  return (
    <span className="customize-detail-title">
      <span className="customize-detail-title__tile" aria-hidden="true">
        {icon}
      </span>
      {name}
      {status}
      {tag}
    </span>
  );
}
