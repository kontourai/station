import type {
  AnchorHTMLAttributes,
  ButtonHTMLAttributes,
  ReactNode,
} from 'react';
import { useLocale } from '../i18n/LocaleContext';
import { Count } from './Count';
import './NavRow.css';

interface NavRowBase {
  icon?: ReactNode;
  label: ReactNode;
  /** This row is the page the person is on. A parent whose child is current is not. */
  current?: boolean;
  /** `location` for an in-page section; a page otherwise. */
  currentKind?: 'page' | 'location';
  /** Something here needs the person: a warning dot beside the label. */
  attention?: boolean;
  /** A number beside the label, drawn as a quiet `Count`. */
  count?: number | string | null;
  /** Between the label and the dot, such as a pin mark. */
  accessory?: ReactNode;
  /** After everything else, such as a pending spinner. */
  trailing?: ReactNode;
  className?: string;
}

type NavRowLinkProps = NavRowBase &
  Omit<AnchorHTMLAttributes<HTMLAnchorElement>, 'children' | 'className'> & {
    href: string;
  };
type NavRowButtonProps = NavRowBase &
  Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children' | 'className'> & {
    href?: undefined;
  };

/**
 * One row of a navigation list: the sidebar's destinations, Customize's items
 * and every sub-nav. A row with an `href` is a link and any other is a button.
 * The dot and the count join the accessible name, because neither says
 * anything to assistive technology alone.
 */
export function NavRow(props: NavRowLinkProps | NavRowButtonProps) {
  const {
    icon,
    label,
    current = false,
    currentKind = 'page',
    attention = false,
    count = null,
    accessory,
    trailing,
    className,
    ...rest
  } = props;
  const locale = useLocale();
  const classes = ['nav-row', className].filter(Boolean).join(' ');
  const content = (
    <>
      {icon ?? null}
      <span className="nav-row__label">{label}</span>
      {accessory}
      {attention ? <span className="nav-row__dot" aria-hidden="true" /> : null}
      {/* The spaces keep the accessible name "Engines 5", not "Engines5";
          a flex row does not render them. */}
      {count !== null ? (
        <>
          {' '}
          <Count value={count} quiet className="nav-row__count" />
        </>
      ) : null}
      {attention ? (
        <span className="sr-only">{locale.ui(', needs attention')}</span>
      ) : null}
      {trailing}
    </>
  );
  if (props.href !== undefined) {
    const anchor = rest as AnchorHTMLAttributes<HTMLAnchorElement>;
    return (
      <a
        {...anchor}
        className={classes}
        aria-current={current ? currentKind : undefined}
      >
        {content}
      </a>
    );
  }
  const button = rest as ButtonHTMLAttributes<HTMLButtonElement>;
  return (
    <button
      type="button"
      {...button}
      className={classes}
      aria-current={current ? currentKind : undefined}
    >
      {content}
    </button>
  );
}

export function PaneChooserRow({
  name,
  icon,
  state,
  detail,
  onSelect,
  menuitem,
  disabled,
}: {
  name: string;
  icon?: ReactNode;
  state?: string;
  detail?: string | null;
  onSelect?: () => void;
  menuitem?: boolean;
  disabled?: boolean;
}) {
  // The row is named by the words it shows, in order ("Files Add", or a
  // closed row's name and reason). The spaces keep the words apart in that
  // name; the flex layout draws none of them.
  return (
    <button
      type="button"
      role={menuitem ? 'menuitem' : undefined}
      className="menu-row region-chooser__row"
      aria-disabled={disabled || undefined}
      onClick={(event) => {
        event.stopPropagation();
        if (!disabled) onSelect?.();
      }}
    >
      {icon && (
        <span className="menu-row__glyph" aria-hidden="true">
          {icon}
        </span>
      )}
      <span className="region-chooser__text">
        <span className="region-chooser__title">{name}</span>
        {detail && (
          <>
            {' '}
            <span className="region-chooser__detail">{detail}</span>
          </>
        )}
      </span>
      {state && (
        <>
          {' '}
          <span className="region-chooser__state">{state}</span>
        </>
      )}
    </button>
  );
}
