import type { CSSProperties, ReactNode } from 'react';
import { useId, useState } from 'react';
import { Button } from '../../../components/Button';
import { HOME_LIST_ROWS } from '../home-card-sizes';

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

/** The height of so many rows, until the read that fills them has answered. */
export const roomFor = (rows: number) =>
  ({
    '--home-rows': Math.min(rows, HOME_LIST_ROWS),
    '--home-more': rows > HOME_LIST_ROWS ? 1 : 0,
  }) as CSSProperties;

/** The first rows of a list and, past them, the way to the rest in place. */
export function HomeRows<Row>({
  rows,
  children,
  all,
}: {
  rows: readonly Row[];
  children: (row: Row) => ReactNode;
  /** The button for the rest, given how many there are. */
  all: (total: number) => string;
}) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const shown = open ? rows : rows.slice(0, HOME_LIST_ROWS);
  return (
    <>
      <ul id={id}>{shown.map(children)}</ul>
      {rows.length > HOME_LIST_ROWS && (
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
