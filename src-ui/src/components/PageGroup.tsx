import { type ReactNode, useId } from 'react';
import './PageGroup.css';

/**
 * A named group on a page: a heading with its description inline and muted
 * (wrapping below it on a phone), then the group's cards or rows. The Customize
 * landing and the Providers page share it, so the groups read the same.
 */
export function PageGroup({
  label,
  description,
  id,
  children,
}: {
  label: ReactNode;
  description?: ReactNode;
  /** Names the heading, so a page can link to or test a group by it. */
  id?: string;
  children: ReactNode;
}) {
  const generated = useId();
  const headingId = id ?? generated;
  return (
    <section className="page-group" aria-labelledby={headingId}>
      <h2 id={headingId} className="page-group__heading">
        {label}
        {description && (
          <span className="page-group__description">{description}</span>
        )}
      </h2>
      {children}
    </section>
  );
}

/** The rows of a group, in the panel the landing's cards use. */
export function PageGroupList({
  as: List = 'div',
  children,
}: {
  as?: 'div' | 'ul';
  children: ReactNode;
}) {
  return <List className="page-group__list">{children}</List>;
}
