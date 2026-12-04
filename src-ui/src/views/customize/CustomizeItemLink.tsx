import type { MouseEvent, ReactNode } from 'react';
import { Count } from '../../components/Count';
import { useNavigation } from '../../contexts/NavigationContext';
import { PinMark } from './pin-mark';
import type { CustomizeItem } from './useCustomizeGroups';

/**
 * One Customize item as a link: icon, name, a pin glyph when it is pinned to
 * the sidebar, then its count and attention dot. The dot's meaning joins the link's accessible name, because a dot
 * alone says nothing to assistive technology.
 */
export function CustomizeItemLink({
  item,
  current = false,
  pinned = false,
  className,
  trailing,
}: {
  item: CustomizeItem;
  current?: boolean;
  pinned?: boolean;
  className: string;
  trailing?: ReactNode;
}) {
  const { navigate } = useNavigation();
  const onClick = (event: MouseEvent<HTMLAnchorElement>) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)
      return;
    event.preventDefault();
    navigate(item.route);
  };
  return (
    <a
      href={item.route}
      className={className}
      aria-current={current ? 'page' : undefined}
      onClick={onClick}
    >
      {item.icon ?? null}
      <span className="customize-item__label">{item.label}</span>
      {pinned ? (
        <>
          <span className="customize-item__pin" aria-hidden="true">
            <PinMark />
          </span>
          <span className="sr-only">, pinned</span>
        </>
      ) : null}
      {item.needsAttention ? (
        <span className="customize-item__dot" aria-hidden="true" />
      ) : null}
      {/* The spaces keep the accessible name "Engines 5", not "Engines5";
          a flex row does not render them. */}
      {item.count !== null ? (
        <>
          {' '}
          <Count value={item.count} quiet className="customize-item__count" />
        </>
      ) : null}
      {item.needsAttention ? (
        <span className="sr-only">, needs attention</span>
      ) : null}
      {trailing}
    </a>
  );
}
