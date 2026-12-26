import type { CSSProperties, ReactNode } from 'react';
import { useId, useState } from 'react';
import { Button } from '../../../components/Button';
import { HOME_LIST_ROWS } from '../home-card-sizes';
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
}: {
  fit: Fit;
  opened: boolean;
  onToggle: () => void;
}) {
  return fit.rest === undefined ? null : (
    <Button
      variant="ghost"
      tone="link"
      className="home-board__link"
      aria-expanded={opened}
      onClick={onToggle}
    >
      {opened ? 'Show fewer' : `Show all ${fit.rest}`}
    </Button>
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
  limit,
  children,
  all,
}: {
  rows: readonly Row[];
  /** As many as there is room for; the heading then leads to the rest. */
  limit?: number;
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
        : rows.slice(0, HOME_LIST_ROWS);
  return (
    <>
      <ul id={id}>{shown.map(children)}</ul>
      {limit === undefined && rows.length > HOME_LIST_ROWS && (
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
