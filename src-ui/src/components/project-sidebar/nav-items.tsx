import type { ReactNode } from 'react';
import type { DestinationIconId } from '../../app-shell/destination-registry';
import { MessageGlyph } from '../icons/Glyph';

function sidebarIcon(children: ReactNode): ReactNode {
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

const CUSTOMIZE_ICON = sidebarIcon(
  <>
    <path d="M12 2v4m0 12v4M2 12h4m12 0h4" />
    <circle cx="12" cy="12" r="3" />
  </>,
);

const DESTINATION_ICONS: Readonly<Record<DestinationIconId, ReactNode>> = {
  chats: <MessageGlyph />,
  orbit: sidebarIcon(
    <g transform="rotate(-28 12 12)">
      <circle cx="12" cy="12" r="7" />
      <ellipse cx="12" cy="12" rx="12" ry="4" />
    </g>,
  ),
  agents: sidebarIcon(
    <>
      <circle cx="12" cy="8" r="4" />
      <path d="M4 20c0-4 3.6-7 8-7s8 3 8 7" />
    </>,
  ),
  // Half-filled circle: the same mark Settings' Appearance section uses (◐).
  appearance: sidebarIcon(
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 3a9 9 0 0 0 0 18Z" fill="currentColor" />
    </>,
  ),
  guidance: sidebarIcon(
    <>
      <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z" />
      <path d="M14 2v6h6M16 13H8M16 17H8M10 9H8" />
    </>,
  ),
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
  // The same mark the sidebar footer's Customize button has always shown.
  customize: CUSTOMIZE_ICON,
  notifications: sidebarIcon(
    <>
      <path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9" />
      <path d="M13.73 21a2 2 0 0 1-3.46 0" />
    </>,
  ),
  schedule: sidebarIcon(
    <>
      <circle cx="12" cy="12" r="10" />
      <polyline points="12 6 12 12 16 14" />
    </>,
  ),
  activity: sidebarIcon(
    <>
      <path d="M5 7v3m0 4v3M11 5h10M11 12h8M11 19h10" />
      <circle cx="5" cy="5" r="2" />
      <circle cx="5" cy="12" r="2" />
      <circle cx="5" cy="19" r="2" />
    </>,
  ),
  developer: sidebarIcon(<path d="M5 4v16m5-12 4 4-4 4" />),
  settings: sidebarIcon(
    <>
      <circle cx="12" cy="12" r="3" />
      <path d="M19.4 15a1.7 1.7 0 0 0 .3 1.9l-2.8 2.8a1.7 1.7 0 0 0-1.9-.3A1.7 1.7 0 0 0 14 21h-4a1.7 1.7 0 0 0-1-1.6 1.7 1.7 0 0 0-1.9.3l-2.8-2.8a1.7 1.7 0 0 0 .3-1.9A1.7 1.7 0 0 0 3 14v-4a1.7 1.7 0 0 0 1.6-1 1.7 1.7 0 0 0-.3-1.9l2.8-2.8A1.7 1.7 0 0 0 9 4.6 1.7 1.7 0 0 0 10 3h4a1.7 1.7 0 0 0 1 1.6 1.7 1.7 0 0 0 1.9-.3l2.8 2.8a1.7 1.7 0 0 0-.3 1.9A1.7 1.7 0 0 0 21 10v4a1.7 1.7 0 0 0-1.6 1Z" />
    </>,
  ),
};

export function destinationIcon(icon: DestinationIconId): ReactNode {
  return DESTINATION_ICONS[icon];
}
