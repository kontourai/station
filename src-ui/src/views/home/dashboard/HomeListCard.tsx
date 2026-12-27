import type { ReactNode } from 'react';
import { useId, useState } from 'react';
import { Button } from '../../../components/Button';
import { rowsShown } from '../home-card-sizes';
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

/** The way to the rows that came after their list had its room. */
export function HomeRest({
  fit,
  opened,
  onToggle,
  all = (total) => `Show all ${total}`,
}: {
  fit: Fit;
  opened: boolean;
  onToggle: () => void;
  all?: (total: number) => string;
}) {
  return fit.rest === undefined ? null : (
    <Button
      variant="ghost"
      tone="link"
      className="home-board__link"
      aria-expanded={opened}
      onClick={onToggle}
    >
      {opened ? 'Show fewer' : all(fit.rest)}
    </Button>
  );
}

/** The first rows of a list and, past them, the way to the rest in place. */
export function HomeRows<Row>({
  rows,
  fit: { limit, usual },
  children,
  all,
}: {
  rows: readonly Row[];
  /** With a `limit` the heading leads to the rest. */
  fit: Fit;
  children: (row: Row) => ReactNode;
  /** The button for the rest, given how many there are. */
  all: (total: number) => string;
}) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const shown =
    limit !== undefined
      ? rows.slice(0, limit)
      : open
        ? rows
        : rows.slice(0, rowsShown(rows.length, usual));
  return (
    <>
      <ul id={id}>{shown.map(children)}</ul>
      {limit === undefined && rows.length > usual + 1 && (
        <Button
          variant="ghost"
          tone="link"
          className="home-board__all"
          aria-expanded={open}
          aria-controls={id}
          onClick={() => setOpen(!open)}
        >
          {open ? 'Show fewer' : all(rows.length)}
        </Button>
      )}
    </>
  );
}
