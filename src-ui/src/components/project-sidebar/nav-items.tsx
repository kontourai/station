import type { ReactNode } from 'react';
import type { DestinationIconId } from '../../app-shell/destination-registry';
import { MessageGlyph } from '../icons/Glyph';

/** One 15px stroke icon in the set every destination draws from. */
export function sidebarIcon(children: ReactNode): ReactNode {
  return (
    <svg
      aria-hidden="true"
      width="15"
      height="15"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {children}
    </svg>
  );
}

/**
 * The icons the sidebar draws itself, which load with the shell. A destination
 * with a `sidebar` row needs its icon here. The rest are in
 * `destination-icons.tsx`, which loads with the pages that draw them.
 */
export const SIDEBAR_ICONS = {
  // Apps: the grid of squares the Customize page's Overview row draws
  // (`customize-glyphs.tsx`), so Apps no longer shares Customize's mark.
  plugins: sidebarIcon(
    <>
      <rect x="3" y="3" width="7" height="7" rx="1" />
      <rect x="14" y="3" width="7" height="7" rx="1" />
      <rect x="3" y="14" width="7" height="7" rx="1" />
      <rect x="14" y="14" width="7" height="7" rx="1" />
    </>,
  ),
  chats: <MessageGlyph />,
  orbit: sidebarIcon(
    <g transform="rotate(-28 12 12)">
      <circle cx="12" cy="12" r="7" />
      <ellipse cx="12" cy="12" rx="12" ry="4" />
    </g>,
  ),
  customize: sidebarIcon(
    <>
      <path d="M12 2v4m0 12v4M2 12h4m12 0h4" />
      <circle cx="12" cy="12" r="3" />
    </>,
  ),
  schedule: sidebarIcon(
    <>
      <circle cx="12" cy="12" r="10" />
      <polyline points="12 6 12 12 16 14" />
    </>,
  ),
  settings: sidebarIcon(
    <>
      <circle cx="12" cy="12" r="3" />
      <path d="M19.4 15a1.7 1.7 0 0 0 .3 1.9l-2.8 2.8a1.7 1.7 0 0 0-1.9-.3A1.7 1.7 0 0 0 14 21h-4a1.7 1.7 0 0 0-1-1.6 1.7 1.7 0 0 0-1.9.3l-2.8-2.8a1.7 1.7 0 0 0 .3-1.9A1.7 1.7 0 0 0 3 14v-4a1.7 1.7 0 0 0 1.6-1 1.7 1.7 0 0 0-.3-1.9l2.8-2.8A1.7 1.7 0 0 0 9 4.6 1.7 1.7 0 0 0 10 3h4a1.7 1.7 0 0 0 1 1.6 1.7 1.7 0 0 0 1.9-.3l2.8 2.8a1.7 1.7 0 0 0-.3 1.9A1.7 1.7 0 0 0 21 10v4a1.7 1.7 0 0 0-1.6 1Z" />
    </>,
  ),
} satisfies Partial<Record<DestinationIconId, ReactNode>>;
