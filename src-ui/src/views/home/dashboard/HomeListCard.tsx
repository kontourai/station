import type { ReactNode } from 'react';
import { Button } from '../../../components/Button';
import type { Fit } from './useStanding';

/** The heading of a part of Home: its name, how many, and what is wrong. */
export function HomeHeading({
  id,
  title,
  count = 0,
  notice,
  children,
}: {
  id: string;
  title: string;
  count?: number;
  /** Beside the name, where there is always room for it. */
  notice?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className="home-board__heading">
      <h2 id={id} tabIndex={-1}>
        {title}
        {count > 0 && (
          <>
            {' '}
            <span className="home-board__count">{count.toLocaleString()}</span>
          </>
        )}
      </h2>
      {notice}
      {children && (
        <div className="home-board__heading-actions">{children}</div>
      )}
    </div>
  );
}

/** The way to the rows a list does not show, at its heading. */
export function HomeRest({
  opened,
  onToggle,
}: {
  opened: boolean;
  onToggle: () => void;
}) {
  return (
    <Button
      variant="ghost"
      tone="link"
      className="home-board__link"
      aria-expanded={opened}
      onClick={onToggle}
    >
      {opened ? 'Show fewer' : 'Show all'}
    </Button>
  );
}

/** The rows of a list that are shown; its heading leads to the others. */
export function HomeRows<Row>({
  rows,
  fit,
  children,
}: {
  rows: readonly Row[];
  fit: Fit;
  children: (row: Row) => ReactNode;
}) {
  return <ul>{rows.slice(0, fit.limit).map(children)}</ul>;
}
