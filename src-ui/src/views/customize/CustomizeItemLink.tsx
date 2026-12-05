import type { MouseEvent } from 'react';
import { NavRow } from '../../components/NavRow';
import { useNavigation } from '../../contexts/NavigationContext';
import { PinMark } from './pin-mark';
import type { CustomizeItem } from './useCustomizeGroups';

/**
 * One Customize item as a NavRow: icon, name, a pin glyph when it is pinned to
 * the sidebar, then its attention dot and count. The dot's meaning joins the
 * link's accessible name, because a dot alone says nothing to assistive
 * technology.
 */
export function CustomizeItemLink({
  item,
  current = false,
  pinned = false,
}: {
  item: CustomizeItem;
  current?: boolean;
  pinned?: boolean;
}) {
  const { navigate } = useNavigation();
  const onClick = (event: MouseEvent<HTMLAnchorElement>) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)
      return;
    event.preventDefault();
    navigate(item.route);
  };
  return (
    <NavRow
      href={item.route}
      icon={item.icon ?? null}
      label={item.label}
      current={current}
      attention={item.needsAttention}
      // "Providers 0" is noise beside "No providers added yet": a zero is not shown.
      count={item.count ? item.count : null}
      accessory={
        pinned ? (
          <>
            <span className="customize-item__pin" aria-hidden="true">
              <PinMark />
            </span>
            <span className="sr-only">, pinned</span>
          </>
        ) : null
      }
      onClick={onClick}
    />
  );
}
