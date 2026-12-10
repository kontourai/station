import type { ReactNode } from 'react';
import type { StationSection } from '../../types';
import { glyph } from '../customize/customize-glyphs';

/** Each Station section's mark, drawn like the Customize list's. */
export const STATION_SECTION_GLYPHS: Readonly<
  Record<StationSection, ReactNode>
> = {
  overview: glyph(
    <>
      <rect x="2" y="4" width="20" height="13" rx="2" />
      <path d="M8 21h8M12 17v4" />
    </>,
  ),
  fleet: glyph(
    <>
      <rect x="2" y="3" width="9" height="18" rx="2" />
      <rect x="15" y="7" width="7" height="14" rx="2" />
      <path d="M6.5 7h.01M18.5 11h.01" />
    </>,
  ),
  devices: glyph(
    <>
      <rect x="7" y="2" width="10" height="20" rx="2" />
      <path d="M11 18h2" />
    </>,
  ),
  people: glyph(
    <>
      <circle cx="12" cy="8" r="4" />
      <path d="M4 21a8 8 0 0 1 16 0" />
    </>,
  ),
  stations: glyph(
    <>
      <rect x="3" y="3" width="18" height="7" rx="2" />
      <rect x="3" y="14" width="18" height="7" rx="2" />
      <path d="M7 6.5h.01M7 17.5h.01" />
    </>,
  ),
  saved: glyph(
    <>
      <rect x="3" y="3" width="18" height="7" rx="2" />
      <rect x="3" y="14" width="18" height="7" rx="2" />
      <path d="M7 6.5h.01M7 17.5h.01" />
    </>,
  ),
};
