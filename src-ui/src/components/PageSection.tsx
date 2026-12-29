import type { ElementType, ReactNode } from 'react';
import { useId } from 'react';
// PageSection owns its classes, so it brings their stylesheet rather than
// relying on a parent view to have loaded it.
import '../views/page-layout.css';

interface PageSectionProps {
  id?: string;
  eyebrow?: ReactNode;
  title?: ReactNode;
  /** At the end of the title's line: how old the rows are (`HeldReadNote`). */
  note?: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
  bodyClassName?: string;
  headingAs?: ElementType;
  tone?: 'default' | 'danger';
  /** Names the section as a region by its own title, for a screen reader. */
  region?: boolean;
}

function classes(...values: Array<string | false | undefined>) {
  return values.filter(Boolean).join(' ');
}

/** A settings group inside a section, with shared heading size and separation. */
export function PageSectionGroup({
  title,
  description,
  children,
}: {
  title: ReactNode;
  description?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="page-section-group">
      <div className="page-section-group__heading">
        <h3 className="page-section__title">{title}</h3>
        {description && (
          <p className="page-section__description">{description}</p>
        )}
      </div>
      {children}
    </section>
  );
}

/** A domain-neutral boundary for a bounded group of page content. */
export function PageSection({
  id,
  eyebrow,
  title,
  note,
  description,
  actions,
  children,
  className,
  bodyClassName,
  headingAs: Heading = 'h2',
  tone = 'default',
  region = false,
}: PageSectionProps) {
  const titleId = useId();
  const heading = title && (
    <Heading id={titleId} className="page-section__title">
      {title}
    </Heading>
  );
  const hasHeader = eyebrow || title || description || actions;

  return (
    <section
      id={id}
      className={classes(
        'page-section',
        tone === 'danger' && 'page-section--danger',
        className,
      )}
      data-page-section
      aria-labelledby={region && title ? titleId : undefined}
      tabIndex={-1}
    >
      {hasHeader && (
        <div className="page-section__header">
          <div className="page-section__heading">
            {eyebrow && <div className="page-section__eyebrow">{eyebrow}</div>}
            {title && note ? (
              <div className="page-section__title-line">
                {heading}
                {note}
              </div>
            ) : (
              heading
            )}
            {description && (
              <p className="page-section__description">{description}</p>
            )}
          </div>
          {actions && <div className="page-section__actions">{actions}</div>}
        </div>
      )}
      <div className={classes('page-section__body', bodyClassName)}>
        {children}
      </div>
    </section>
  );
}
