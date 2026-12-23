import type { CustomAppearanceVisual } from '@kontourai/station-contracts/custom-appearance';
import { type CSSProperties, useId } from 'react';
import { BeaconCoast, MoonlitDunes, SCENE_SUBJECT } from './StationScenes';
import './StationLandscape.css';

/** The river in Station's mark continues through the valley. */
export function StationLandscape({
  scene,
}: {
  scene?: CustomAppearanceVisual['scene'];
}) {
  const id = useId();
  const [from, to] = SCENE_SUBJECT[scene ?? 'valley'];

  return (
    <span
      className="station-sky"
      data-scene={scene ?? 'valley'}
      aria-hidden="true"
    >
      <svg width="100%" height="100%" aria-hidden="true">
        <defs>
          <linearGradient id={`${id}-sky`} x2="0" y2="1">
            <stop stopColor="var(--zenith)" />
            <stop offset=".55" stopColor="var(--sky)" />
            <stop offset=".82" stopColor="var(--horizon)" />
          </linearGradient>
        </defs>
        <rect width="100%" height="100%" fill={`url(#${id}-sky)`} />
      </svg>
      {/* Its own box, so a window's layer can keep it to open sky. */}
      <svg
        className="station-sky__stars"
        width="100%"
        height="100%"
        aria-hidden="true"
        focusable="false"
      >
        <g fill="var(--water)" opacity=".8">
          <circle cx="11%" cy="31%" r="1" />
          <circle cx="27%" cy="24%" r=".8" />
          <circle cx="19%" cy="15%" r="1.5" />
          <circle cx="23%" cy="46%" r="1" />
          <circle cx="35%" cy="10%" r="1" />
          <circle cx="78%" cy="38%" r="1.5" />
          <circle cx="93%" cy="24%" r="1" />
          <circle cx="75%" cy="14%" r=".8" />
          <circle cx="69%" cy="21%" r="1" />
        </g>
      </svg>
      <svg
        aria-hidden="true"
        focusable="false"
        className="station-landscape"
        viewBox="0 0 1440 400"
        // The stylesheet keeps the box at the drawing's own proportions.
        preserveAspectRatio="none"
        style={
          {
            '--scene-span': to - from,
            '--scene-focus': (from + to) / 2 / 1440,
          } as CSSProperties
        }
      >
        {scene === 'coast' ? (
          <BeaconCoast />
        ) : scene === 'dunes' ? (
          <MoonlitDunes />
        ) : (
          <RiverValley id={id} />
        )}
      </svg>
    </span>
  );
}

function RiverValley({ id }: { id: string }) {
  const grove = `#${id}-grove`;
  return (
    <>
      <defs>
        <path
          id={id}
          d="M0 0 -5 17 -3 16 -10 31 -6 29 -14 46 -8 43 -18 61 -10 59 -20 78 -2 74 -2 86 2 86 2 74 20 78 10 59 18 61 8 43 14 46 6 29 10 31 3 16 5 17Z"
        />
        <g id={`${id}-grove`}>
          <use href={`#${id}`} transform="translate(0 38) scale(.58)" />
          <use href={`#${id}`} transform="translate(16 3) scale(.95)" />
          <use href={`#${id}`} transform="translate(32 21) scale(.76)" />
          <use href={`#${id}`} transform="translate(47 48) scale(.46)" />
          <use href={`#${id}`} transform="translate(60 31) scale(.65)" />
        </g>
      </defs>
      <g fill="var(--sun)">
        <circle cx="1220" cy="120" r="56" data-subject="sun" />
        <circle cx="1220" cy="120" r="72" opacity=".12" />
        <circle cx="1220" cy="120" r="90" opacity=".07" />
      </g>
      <g fill="var(--mist)">
        <path d="M1060 126q38-4 52-10t30-2q24-8 43 2t67 10zm181-32q33-4 43-11t25-3q9-4 22 1t56 13zM92 109q49-7 78-19t63 6l79 13Z" />
        <path d="M996 154h163l-119 4zm296-49h98l-68 3z" />
      </g>
      <path
        fill="none"
        stroke="var(--ridge)"
        strokeWidth="2.5"
        strokeLinecap="round"
        d="M278 61q9-1 14 6 5-9 17-11m24 27q6-1 10 4 3-6 11-7M233 77q5 0 9 4 3-5 10-6"
      />
      <path
        fill="var(--far)"
        d="M0 81 50 106 99 86 194 159 244 128 288 155 313 152 421 215 531 200 634 249 814 236 909 189 946 202 1021 165 1058 175 1118 133 1177 179 1216 153 1235 160 1334 88 1369 117 1440 76V400H0Z"
      />
      <path
        fill="var(--mist)"
        opacity=".65"
        d="m1334 88-67 69 42-21 8 7 19-26 28 8zm-216 45-32 35 21-9 8 2 5-12 26 6zM99 86l-41 35 27-9 11 9 5-16 37 13z"
      />
      <path
        fill="var(--middle)"
        d="M0 129q83 15 171 49l59 29 119-32 61 33 84 21 137 33 164-9 185-35 73-32 135 28 134-52 41-32 77-3v273H0Z"
      />
      <path
        fill="var(--ridge)"
        d="M0 161q149 35 210 72l113-10 191 34 142 18 214-4 177-36 127-3 158-29 108-35v232H0Z"
      />
      <path
        fill="var(--water)"
        data-subject="river"
        d="M749 264c-203 12 123 19 7 26-103 6-265 7-159 31 89 20 233 30 10 79h302c151-99-342-76-228-92 72-10 282-17 92-29-96-6-48-10 0-15Z"
      />
      <path
        fill="var(--mist)"
        opacity=".55"
        d="M641 313q61 14 130 13l-90-10zm208 64-65 12 91-5zm-90-91 63 4-22-4z"
      />
      <g fill="var(--forest)">
        <path d="M0 195q147 0 256 52l147 9q114 31 190 39-132 7-53 22l164 32-104 51H0Zm1440 24q-151-15-257 28l-153 22-147 24 58 5-108 16q225 8 128 86h479Z" />
        {[0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map((i) => (
          <use
            key={i}
            href={grove}
            transform={`translate(${1433 - i * 38} ${195 + i * 7}) scale(-.55 .55)`}
          />
        ))}
        <path d="M147 218l17-94h6l19 97h-7l-15-85-14 83zM139 124h56v5h-56zm5-29h46v28h-46zm-10 0 33-17 33 17Zm32-18V49h2v28Z" />
        <path
          fill="var(--sun)"
          d="M148 99h9v12h-9zm13 0h10v12h-10zm14 0h11v12h-11z"
        />
        <path
          stroke="var(--forest)"
          strokeWidth="3"
          fill="none"
          d="m161 153 15 19-22 27m19-46-15 19 22 27m-41-75v-8h56v8"
        />
        <circle cx="167" cy="49" r="4" fill="var(--sun)" />
        <use href={grove} transform="translate(45 125)" />
        <use href={grove} transform="translate(192 183) scale(.75)" />
        <use href={grove} transform="translate(255 218) scale(.5)" />
      </g>
      <g fill="var(--near)">
        <path d="M0 245q124 4 245 63t313 92H0Zm1440 10-152 44-112 48-224 53h488Z" />
        <use href={grove} transform="translate(22 132) scale(1.85)" />
        <use href={grove} transform="translate(124 229) scale(.88)" />
        <use href={grove} transform="translate(213 269) scale(.9)" />
        <use href={grove} transform="translate(309 315) scale(.55)" />
        <use href={grove} transform="translate(1413 134) scale(-2.25 2.25)" />
        <use href={grove} transform="translate(1297 230) scale(-1.45 1.45)" />
        <use href={grove} transform="translate(1192 284) scale(-1.1 1.1)" />
        <use href={grove} transform="translate(1090 330) scale(-.75 .75)" />
      </g>
    </>
  );
}
