import {
  ORBIT_PATCHES,
  type StandingAgentRecord,
} from '@kontourai/station-contracts/standing-agents';
import { type KeyboardEvent, type ReactNode, useId } from 'react';

export function patchVariant(agent: Pick<StandingAgentRecord, 'id' | 'patch'>) {
  return agent.patch
    ? ORBIT_PATCHES.indexOf(agent.patch)
    : agent.id.charCodeAt(0) % ORBIT_PATCHES.length;
}

export type OrbitRunTrigger = 'manual' | 'schedule' | 'webhook' | 'unknown';

interface OrbitPatchRun {
  label: string;
  trigger: OrbitRunTrigger;
  failed: boolean;
}

interface OrbitPatchProps {
  name: string;
  variant: number;
  /** Chronological, oldest first. The patch shows the latest 24. */
  runs?: readonly OrbitPatchRun[];
  /** Index into `runs`. */
  selected?: number;
  onSelect?: (index: number) => void;
  compact?: boolean;
}

const INK = '#101e32';
const BONE = '#fff0cb';
const FAILED = '#ff724e';
const THREADS = ['#ffad51', '#7edac5', '#baa9ff', '#ff907e'] as const;

const SLOTS = 24;
const NAME_ARC = 268;
const NAME_MAX_CHARS = 36;
const TRIGGER_NAMES: Record<OrbitRunTrigger, string> = {
  manual: 'Manual',
  schedule: 'Schedule',
  webhook: 'Webhook routine',
  unknown: '',
};

function useSvgId(): string {
  return `orbit${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
}

function Star() {
  return <path d="M0-15 3-3 14 0 3 3 0 15-3 3-14 0-3-3Z" fill={BONE} />;
}

function Emblem({ variant, thread }: { variant: number; thread: string }) {
  if (variant === 1) {
    return (
      <>
        <g fill="none" stroke={thread} strokeWidth="3">
          <circle r="15" />
          <circle r="31" />
          <circle r="47" />
          <circle r="63" />
          <path d="M0-76V76M-76 0H76" strokeDasharray="2 7" />
        </g>
        <path d="M0 0 26-58A65 65 0 0 1 58-26Z" fill={thread} />
        <path d="M0 0 54-54" stroke={BONE} strokeWidth="4" />
        <g transform="translate(53 -53)">
          <Star />
        </g>
        <circle cx="-32" cy="13" r="7" fill={BONE} />
        <circle r="6" fill={BONE} />
      </>
    );
  }
  if (variant === 2) {
    return (
      <>
        <path d="M-65 11a65 65 0 0 1 130 0" fill={thread} />
        {[0, 1, 2, 3, 4, 5, 6].map((band) => (
          <path
            key={band}
            d={`M-70 ${9 - band * 7}h140`}
            stroke={INK}
            strokeWidth={4 - band * 0.5}
          />
        ))}
        <path
          d="M-79 18H79M-61 29H61M-47 40H47M-30 51H30M-16 62H16"
          stroke={BONE}
          strokeWidth="5"
        />
        <g transform="translate(55 -53)">
          <Star />
        </g>
      </>
    );
  }
  if (variant === 3) {
    return (
      <>
        <g transform="rotate(28)">
          {[0, 1, 2, 3].map((bar) => (
            <rect
              key={bar}
              x={-63 + bar * 31}
              y="-61"
              rx="14"
              width="24"
              height="122"
              fill={bar === 1 ? BONE : thread}
            />
          ))}
        </g>
        <g transform="translate(-57 -48)">
          <Star />
        </g>
      </>
    );
  }
  return (
    <>
      <g transform="rotate(-27)">
        <ellipse rx="82" ry="31" stroke={thread} strokeWidth="3" fill="none" />
        <circle r="46" fill={BONE} />
        <path d="M-46 0a46 46 0 0 0 92 0" fill={thread} />
        <path
          d="M-81 3C-78 38 73 42 82 0"
          fill="none"
          stroke={INK}
          strokeWidth="12"
        />
        <path
          d="M-81 3C-78 38 73 42 82 0"
          fill="none"
          stroke={thread}
          strokeWidth="3"
        />
        <path d="M-41 10h82M-35 17h70M-18 37h36" stroke={INK} strokeWidth="2" />
        <g transform="translate(70 -16) rotate(27)">
          <Star />
        </g>
      </g>
      <g transform="translate(-52 -44) scale(.55)">
        <Star />
      </g>
    </>
  );
}

function Stitch({ run }: { run: OrbitPatchRun }) {
  let shape: ReactNode;
  if (run.failed) {
    shape = <path d="M-2-7V-3M2 2V7" />;
  } else if (run.trigger === 'webhook') {
    shape = <path d="M-4-5 4 5M4-5-4 5" />;
  } else if (run.trigger === 'schedule') {
    shape = (
      <>
        <path d="M0-7V2" />
        <circle cy="7" r="2.1" stroke="none" fill={BONE} />
      </>
    );
  } else if (run.trigger === 'manual') {
    shape = <path d="M0-6V6" />;
  } else {
    shape = <path d="M0-2.5V2.5" />;
  }
  return (
    <g
      fill="none"
      strokeLinecap="round"
      stroke={run.failed ? FAILED : BONE}
      strokeWidth="3.2"
    >
      {shape}
    </g>
  );
}

function describeRun(run: OrbitPatchRun): string {
  return [run.label, TRIGGER_NAMES[run.trigger], run.failed ? 'Failed' : '']
    .filter(Boolean)
    .join(' · ');
}

function fitName(name: string) {
  const all = Array.from(name.trim().toUpperCase());
  const chars =
    all.length > NAME_MAX_CHARS
      ? [...all.slice(0, NAME_MAX_CHARS - 1), '…']
      : all;
  const spacing = chars.length > 11 ? 1 : 3;
  // Wide scripts (CJK and beyond) set close to a full em; Latin capitals do not.
  const ems = chars.reduce(
    (sum, char) => sum + ((char.codePointAt(0) ?? 0) >= 0x2e80 ? 1.05 : 0.7),
    0,
  );
  const size = Math.max(
    7,
    Math.min(23, (NAME_ARC - chars.length * spacing) / Math.max(ems, 1)),
  );
  return { text: chars.join(''), size, spacing };
}

function focusNeighbour(event: KeyboardEvent<SVGGElement>, step: -1 | 1) {
  const neighbour =
    step < 0
      ? event.currentTarget.previousElementSibling
      : event.currentTarget.nextElementSibling;
  if (neighbour instanceof SVGElement && neighbour.dataset.runIndex) {
    event.preventDefault();
    neighbour.focus();
  }
}

export function OrbitPatch({
  name,
  variant,
  runs,
  selected,
  onSelect,
  compact = false,
}: OrbitPatchProps) {
  const id = useSvgId();
  const art = Number.isFinite(variant)
    ? ((Math.trunc(variant) % THREADS.length) + THREADS.length) % THREADS.length
    : 0;
  const thread = THREADS[art];

  const trim = (
    <>
      <circle r="155" cy="2" fill="#080f1c" stroke="#0f1826" strokeWidth="2" />
      <circle r="151" fill={INK} stroke={thread} strokeWidth="9" />
      <circle
        r="151"
        fill="none"
        stroke="#0e1a2b"
        opacity=".55"
        strokeDasharray="1.2 2.6"
        strokeWidth="10"
      />
      <circle
        r="144"
        fill="none"
        stroke={thread}
        opacity=".58"
        strokeWidth="1"
      />
    </>
  );

  if (compact) {
    return (
      <svg
        xmlns="http://www.w3.org/2000/svg"
        viewBox="-161 -161 322 322"
        className="orbit-patch orbit-patch--compact"
        data-variant={art}
        aria-hidden="true"
      >
        {trim}
        <circle
          r="127"
          fill="none"
          stroke={thread}
          strokeDasharray="3 8"
          strokeWidth="5"
        />
        <g transform="scale(1.42)">
          <Emblem variant={art} thread={thread} />
        </g>
      </svg>
    );
  }

  const total = runs?.length ?? 0;
  const offset = Math.max(0, total - SLOTS);
  const tabStop =
    selected !== undefined && selected >= offset && selected < total
      ? selected
      : total - 1;
  const title = fitName(name);
  const tally =
    runs === undefined
      ? ''
      : total === 0
        ? 'NO RECENT RUNS'
        : `${total} RUN${total === 1 ? '' : 'S'}`;

  const ring = Array.from({ length: SLOTS }, (_, slot) => {
    const index = offset + slot;
    const run = runs?.[index];
    const transform = `rotate(${(slot * 360) / SLOTS}) translate(0 -131)`;
    if (!run) {
      return (
        <g key={slot} transform={transform} className="orbit-patch-hole">
          <circle r="2.5" fill={BONE} opacity=".32" />
        </g>
      );
    }
    const active = index === selected;
    const body = (
      <>
        <title>{describeRun(run)}</title>
        <circle
          className="orbit-patch-pin"
          r="15"
          stroke={active ? thread : 'none'}
          strokeWidth="1.8"
          fill={active ? '#344456' : 'transparent'}
        />
        <Stitch run={run} />
      </>
    );
    if (!onSelect) {
      return (
        <g
          key={slot}
          transform={transform}
          className="orbit-patch-stitch"
          data-selected={active || undefined}
          data-failed={run.failed || undefined}
        >
          {body}
        </g>
      );
    }
    return (
      // biome-ignore lint/a11y/useSemanticElements: an SVG stitch cannot be an HTML button
      <g
        key={slot}
        transform={transform}
        className="orbit-patch-stitch orbit-patch-stitch--action"
        data-run-index={index}
        data-selected={active || undefined}
        data-failed={run.failed || undefined}
        role="button"
        aria-label={describeRun(run)}
        aria-pressed={active}
        tabIndex={index === tabStop ? 0 : -1}
        onClick={() => onSelect(index)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            onSelect(index);
          } else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
            focusNeighbour(event, -1);
          } else if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
            focusNeighbour(event, 1);
          }
        }}
      >
        {body}
      </g>
    );
  });

  const label = [name.trim(), tally ? tally.toLowerCase() : ''].filter(Boolean);

  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="-161 -161 322 322"
      className="orbit-patch"
      data-variant={art}
      role={onSelect ? 'group' : 'img'}
      aria-label={label.join(', ')}
    >
      <defs>
        <path id={`${id}a`} d="M-94 0a94 94 0 0 1 188 0" />
        <path id={`${id}b`} d="M-107 0a107 107 0 0 0 214 0" />
      </defs>
      {trim}
      <g className="orbit-patch-ring">{ring}</g>
      <circle
        r="116"
        fill="none"
        stroke={thread}
        strokeWidth="1"
        opacity=".6"
      />
      <g textAnchor="middle" fill={BONE}>
        <text
          className="orbit-patch-name"
          fontFamily="system-ui, sans-serif"
          fontWeight="750"
          fontSize={title.size}
          letterSpacing={title.spacing}
        >
          <textPath href={`#${id}a`} startOffset="50%">
            {title.text}
          </textPath>
        </text>
        {tally ? (
          <text
            className="orbit-patch-tally"
            fontFamily="ui-monospace, monospace"
            fontWeight="600"
            fontSize="12"
            letterSpacing="2.1"
          >
            <textPath href={`#${id}b`} startOffset="50%">
              {tally}
            </textPath>
          </text>
        ) : null}
      </g>
      <path d="M-105 0h12M93 0h12" stroke={thread} strokeWidth="3" />
      <Emblem variant={art} thread={thread} />
    </svg>
  );
}

export function OrbitMark() {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 40 40"
      className="orbit-mark"
      aria-hidden="true"
    >
      <g
        transform="rotate(-28 20 20)"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.6"
      >
        <circle cx="20" cy="20" r="12.3" />
        <ellipse cx="20" cy="20" rx="20.1" ry="6.8" />
        <circle cx="34" cy="15" r="2.7" fill="currentColor" />
      </g>
    </svg>
  );
}

/**
 * Decorative needle and loose thread. The thread draws in `currentColor` and
 * leaves the frame at its top-right end, which is the end to tuck behind a patch.
 */
export function OrbitThread() {
  const id = useSvgId();
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="14 294 526 76"
      className="orbit-thread"
      aria-hidden="true"
    >
      <defs>
        <linearGradient id={`${id}m`}>
          <stop stopColor="#949b9c" />
          <stop offset=".6" stopColor="#fbfffa" />
          <stop offset="1" stopColor="#7f8789" />
        </linearGradient>
      </defs>
      <path
        d="M526 294Q534 361 399 343C342 333 346 293 388 305C431 318 384 370 300 350S178 331 88 350"
        stroke="currentColor"
        strokeWidth="2.1"
        fill="none"
        strokeLinecap="round"
      />
      <g transform="translate(88 350) rotate(-11)">
        <path d="M-69 0Q4-4 5 0Q4 4-69 0Z" fill={`url(#${id}m)`} />
        <ellipse
          className="orbit-thread-eye"
          cx="-2"
          rx="4.4"
          ry="1"
          fill="#131e2e"
        />
      </g>
    </svg>
  );
}
