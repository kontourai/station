import { type ReactNode, useState } from 'react';
import { Button } from '../Button';
import { ArrowLeftGlyph, ArrowRightGlyph } from '../icons/Glyph';
import '../../views/page-layout.css';

const pageSize = 5;

interface Column<Row> {
  label: string;
  cell: (row: Row) => ReactNode;
  hidden?: boolean;
  wide?: boolean;
}

/** Keep the same cells and column associations when a narrow pane stacks rows. */
export function UsageTable<Row>({
  label,
  caption,
  rows,
  rowKey,
  heading,
  columns,
}: {
  label: string;
  caption?: boolean;
  rows: readonly Row[];
  rowKey: (row: Row) => string;
  heading: Column<Row>;
  columns: readonly Column<Row>[];
}) {
  const [page, setPage] = useState(0);
  const last = Math.max(0, Math.ceil(rows.length / pageSize) - 1);
  const current = Math.min(last, page);
  const start = current * pageSize;
  const visible = columns.filter((column) => !column.hidden);
  return (
    <div className="page-data-table">
      {last > 0 && (
        <div className="page-data-table__pages">
          <span aria-live="polite">
            {start + 1}–{Math.min(rows.length, start + pageSize)} of{' '}
            {rows.length}
          </span>
          <Button
            variant="ghost"
            aria-label={`Previous rows in ${label}`}
            disabled={!current}
            onClick={() => setPage(current - 1)}
          >
            <ArrowLeftGlyph />
          </Button>
          <Button
            variant="ghost"
            aria-label={`Next rows in ${label}`}
            disabled={current === last}
            onClick={() => setPage(current + 1)}
          >
            <ArrowRightGlyph />
          </Button>
        </div>
      )}
      <table aria-label={caption ? undefined : label}>
        {caption && <caption>{label}</caption>}
        <thead>
          <tr>
            <th scope="col">{heading.label}</th>
            {visible.map(({ label }) => (
              <th key={label} scope="col">
                {label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.slice(start, start + pageSize).map((row) => (
            <tr key={rowKey(row)}>
              <th scope="row">{heading.cell(row)}</th>
              {visible.map(({ label, cell, wide }) => (
                <td key={label} data-wide={wide || undefined}>
                  <span aria-hidden="true" data-label={label} />
                  <div>{cell(row)}</div>
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
