import './SectionPreview.css';

// Wireframes show the shape of each section without inventing usage or live results.
const sketches = {
  comfortable: ['M6 13H40M6 22H29', 'M6 4H35'],
  compact: ['M6 12H40M6 17H29M6 22H36', 'M6 7H35'],
  narrow: ['M15 13H33M15 20H26', 'M15 6H33'],
  wide: ['M9 13H39M9 20H29', 'M9 6H39'],
  edge: ['M3 13H45M3 20H31', 'M3 6H45'],
  bars: ['M5 22H43', 'M10 17V13M19 17V6M28 17V10M37 17V4'],
  comparison: ['M6 9H42M6 18H42', 'M6 9H36M6 18H22'],
  identity: ['M20 10H41M20 17H32', 'M13 13a4 4 0 1 1-8 0a4 4 0 1 1 8 0'],
  timeline: ['M9 6V20M16 7H31M16 19H40', 'M8 7H10M8 19H10'],
  meter: ['M6 9H21M6 18H41', 'M6 18H29'],
  checklist: ['M17 8H41M17 19H35', 'M6 7l2 2 4-4M6 18l2 2 4-4'],
  text: ['M6 13H41M6 19H28', 'M6 7H34'],
  schedule: ['M8 6H40V21H8ZM8 11H40', 'M15 5V8M33 5V8M15 16H20'],
  half: ['M27 6H42V21H27Z', 'M6 6H21V21H6Z'],
  full: ['M11 11H31M11 16H22', 'M6 6H42V21H6Z'],
} as const;

export type SectionSketch = keyof typeof sketches;

export function SectionPreview({ preview }: { preview: SectionSketch }) {
  const [lines, accent] = sketches[preview];
  return (
    <svg
      className="section-layout__preview"
      aria-hidden="true"
      viewBox="0 0 48 27"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      fill="none"
    >
      <path d={lines} opacity=".45" />
      <path d={accent} />
    </svg>
  );
}
