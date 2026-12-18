import { useId } from 'react';

/**
 * Each scene's subject: the span of its 1440-wide drawing a narrow window
 * keeps in view. On a tall, narrow window the scene is drawn larger and
 * cropped at the sides, never stretched, and it stops growing where this
 * span would no longer fit (StationLandscape.css).
 */
export const SCENE_SUBJECT = {
  // The river's bend to the sun.
  valley: [554, 1284],
  // The sun to the lighthouse.
  coast: [279, 1234],
  // The tall cactus to the moon.
  dunes: [218, 1148],
} as const;

/** Original foregrounds for StationLandscape's shared sky and theme palette. */
export function BeaconCoast() {
  const beam = useId();
  return (
    <>
      <g fill="var(--sun)">
        <circle cx="365" cy="174" r="124" opacity=".07" />
        <circle cx="365" cy="174" r="99" opacity=".13" />
        <circle cx="365" cy="174" r="78" data-subject="sun" />
      </g>
      <path
        fill="var(--mist)"
        d="M0 114h370l-71-8q-26-27-63-7-58-35-113 5zm361 27h248l-87-9q-34-25-70-1zm446-16h217l-81-8q-28-18-55 0z"
      />
      <path
        fill="none"
        stroke="var(--ridge)"
        strokeWidth="3"
        strokeLinecap="round"
        d="M617 75q14-3 23 9 6-13 22-14m29 33q8-1 15 7 5-9 16-10m-150 18q6 0 11 6 4-8 14-8"
      />
      <path
        fill="var(--far)"
        d="M0 135l96 9 64 32 93 12 62 26H0zm569 79 83-18 48-2 47-22 94 5 42-20 77 9 105 48z"
      />
      <path fill="var(--middle)" d="M0 206h1440v194H0z" />
      <path
        fill="var(--water)"
        opacity=".7"
        d="M187 208h343l-182 5 114 3-58 5-116-1 68-6zm68 21 139-3 77 5-149 3zm75 12h91l-52 5zm-92 18 218-6-48 8zm22 22 110-8 118 6-185 5zm90 17h117l-56 5zm-119 30 171-12 94 9-172 7z"
      />
      <path
        fill="var(--mist)"
        d="M543 225h171l-63 3zm-427 10h101l-60 4zm624 26h165l-126 5zm-300 29h247l-179 6zm158 30h147l-79 5zm-355 34h488l-170 8z"
        opacity=".55"
      />
      <path
        fill="var(--ridge)"
        d="M0 166l134 21 30 23 48 6 15 16H0zm1440 9-117-32-104 33-100-2-63 30-74 10-61 22 519 12z"
      />
      <defs>
        <linearGradient id={beam}>
          <stop stopColor="var(--sun)" stopOpacity="0" />
          <stop offset="1" stopColor="var(--sun)" stopOpacity=".32" />
        </linearGradient>
      </defs>
      <path fill={`url(#${beam})`} d="M1184 83 585 2v156l599-66z" />
      <g fill="var(--forest)">
        <path
          data-subject="lighthouse"
          d="M1181 98h33l12 114h-58zm-10-1h53v8h-53zm5-21h43v20h-43zm-7-1 28-18 29 18zm27-19V36h3v20zm-78 156v-39h40v39zm-8-39 27-20 29 20z"
        />
        <path
          fill="var(--sun)"
          d="M1180 79h10v14h-10zm14 0h9v14h-9zm13 0h8v14h-8zm-83 101h9v10h-9zm15 0h10v10h-10z"
        />
        <path fill="var(--mist)" d="M1183 106h15v99h-26z" />
        <path d="M1177 137h40v21h-44zM1440 142l-64-12-71 47-80 20-95 4-72 35-59 9-27 27-80 9-32 32 580 23z" />
      </g>
      <path
        fill="var(--near)"
        d="M0 260l102 34 35 42 117 35 62 29H0zm1440-85-123 41-43 29-143 13-23 36-99 18-34 33-142 15-80 40h687zM667 254l17-30v30zm20-19 12 19h-12zm-24 22h41l-9 6h-26z"
      />
    </>
  );
}

export function MoonlitDunes() {
  return (
    <>
      <circle
        cx="1046"
        cy="102"
        r="94"
        fill="var(--sun)"
        opacity=".08"
        data-subject="moon"
      />
      <path
        fill="var(--sun)"
        d="M1067 39a67 67 0 1 0 45 76 59 59 0 0 1-45-76Z"
      />
      <path
        fill="var(--water)"
        d="m886 48 3 12 11 3-11 3-3 12-3-12-11-3 11-3zm271 42 2 9 9 2-9 2-2 9-2-9-9-2 9-2zM760 131l2 7 7 2-7 2-2 7-2-7-7-2 7-2z"
      />
      <path
        fill="var(--far)"
        d="M0 165Q145 102 312 183T698 214Q852 168 1016 204T1440 119V400H0Z"
      />
      <path
        fill="var(--middle)"
        d="M0 88Q117 54 261 148T645 263L1440 227V400H0Z"
      />
      <path
        fill="var(--mist)"
        opacity=".5"
        d="M23 82Q122 45 261 148T645 263Q408 261 245 149T23 82"
      />
      <path
        fill="var(--ridge)"
        d="M0 315C336 198 457 303 807 232S1172 93 1440 124V400H0Z"
      />
      <path
        fill="var(--far)"
        d="M1440 124C1172 93 1157 161 807 232Q1019 219 1199 170T1440 124Z"
      />
      <path
        fill="var(--forest)"
        d="M0 151C263 172 342 295 735 309S1136 235 1440 263V400H0Z"
      />
      <path
        fill="var(--middle)"
        d="M0 151C263 172 342 295 735 309Q431 318 202 215Q0 112 0 151Z"
      />
      <g fill="var(--near)">
        <path d="M0 215Q186 256 334 327T693 400H0ZM566 400Q884 363 1150 268T1440 231V400Z" />
        <path
          data-subject="cactus"
          d="M272 330V150a12 12 0 0 1 24 0v67h9q10 0 10-12v-26a8 8 0 0 1 16 0v30q0 24-24 24h-11v98ZM274 242h-10q-20 0-20-18v-33a9 9 0 0 0-18 0v33q0 36 37 36h11z"
        />
        <path d="M169 286v-82a6 6 0 0 1 12 0v45h8q5 0 5-6v-17a4 4 0 0 1 8 0v17q0 15-14 15h-7v32zm1037-29 4-63q8-12 14 0l-1 62zm15-32q21-15 30-10-1 20-30 17zm-12-10q-23 5-26-19 17 0 26 19Z" />
      </g>
      <path
        fill="none"
        stroke="var(--ridge)"
        strokeWidth="3"
        d="M811 382q159-22 331-94t277-51M968 373q216-102 411-111M35 263q104 21 223 64M46 285q58 10 142 46"
        opacity=".75"
      />
    </>
  );
}
