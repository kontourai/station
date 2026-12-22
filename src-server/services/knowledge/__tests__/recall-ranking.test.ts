import type { KitRecord } from '@kontourai/station-contracts/knowledge-store';
import { expect, test } from 'vitest';
import {
  matchRootRecords,
  rankMatches,
  recallQuery,
} from '../recall-ranking.js';

function rankedPassages(
  query: string,
  bodies: string[],
  splitAt = bodies.length,
) {
  const records = bodies.map(
    (body, index): KitRecord => ({
      id: `record-${index}`,
      type: 'raw',
      title: `Note ${index}`,
      category: 'notes',
      body,
      provenance: { agent: 'writer' },
      created_at: '2026-01-01T00:00:00Z',
      updated_at: '2026-01-01T00:00:00Z',
    }),
  );
  const plan = recallQuery(query);
  return rankMatches(
    [
      ...matchRootRecords('r', records.slice(0, splitAt), plan),
      ...matchRootRecords('other', records.slice(splitAt), plan),
    ],
    plan,
    records.length,
    bodies.join('').length,
  )
    .sort((a, b) => b.hit.score - a.hit.score)
    .map(({ hit }) => hit.excerpt);
}

test('a noun finds its corresponding action without matching arbitrary prefixes or numbered names', () => {
  const procedure = 'Escalate the refund to finance.';
  expect(
    rankedPassages('How does the refund escalation work?', [
      'Refunds normally arrive within a week.',
      'Ask for a refund at the escalator.',
      'The refund queue is called Escalate2.',
      procedure,
    ]),
  ).toEqual([procedure]);
});

test('a distinctive subject can outweigh several routine words in a longer search', () => {
  const subject = 'Snowflake changes.';
  expect(
    rankedPassages('logs rotation audit snowflake', [
      'Logs audit rotation.',
      subject,
      'Audit rotation.',
      'Audit logs.',
      'Logs rotation.',
    ])[0],
  ).toBe(subject);
});

test('a descriptive sentence can find a differently worded quantity while lookups and references stay strict', () => {
  const note =
    'One in a thousand users reported connectivity issues. See OPS-150 and #150.';
  const search = (query: string) => rankedPassages(query, [note]);
  expect(search('1/1000 users reported connectivity issues.')).toEqual([note]);
  expect(search('Which 1/1000 users reported connectivity issues?')).toEqual(
    [],
  );
  expect(search('connectivity issues 15.')).toEqual([]);
  expect(search('users reported connectivity issues #15.')).toEqual([]);
  expect(search('users reported connectivity issues OPS-15.')).toEqual([]);
});

test('questions distinguish answer values from references, unrelated measurements and other subjects', () => {
  const missing = 'ZZ-221 is awaiting approval for version review.';
  for (const query of [
    'Which version of ZZ-221 is supported?',
    'How many seats does ZZ-221 have?',
    'What date was ZZ-221 approved?',
  ])
    expect(rankedPassages(query, [missing])).toEqual([]);
  expect(
    rankedPassages('What date was ZZ-221 approved?', [
      'ZZ-221 needs v3.5.7 and costs 12.50 euros.',
    ]),
  ).toEqual([]);
  expect(
    rankedPassages('How many visitors were at the concert?', [
      'The concert lasted 25 minutes. Visitors queued outside.',
    ]),
  ).toEqual([]);
  expect(
    rankedPassages('What is the Station release schedule?', [
      'The state release schedule is weekly.',
    ]),
  ).toEqual([]);
  expect(
    rankedPassages('server incident report number 16.', [
      'Server incident report number 18.',
    ]),
  ).toEqual([]);
});

test.each([
  ['What time zone does the server use?', 'Our server time zone is UTC.'],
  ['What version control do we use?', 'Git for version control.'],
  ['How long is the walking trail?', 'The walking trail is three miles.'],
  ['What date was ZZ-221 approved?', 'ZZ-221 was approved on 2026-01-15.'],
  ['Which version of ZZ-221 is supported?', 'ZZ-221 supports version 3.1.'],
  ['How many seats does ZZ-221 have?', 'ZZ-221 has twenty seats.'],
  ['How much does the ferry cost?', 'The ferry is free.'],
  [
    'What is the Station release schedule?',
    'The Station release schedule is weekly.',
  ],
])('retains a supported answer for %s', (query, answer) => {
  expect(rankedPassages(query, [answer])).toEqual([answer]);
});

test('an explicit time matches the same instant on either clock and rejects a different shift', () => {
  const morning = 'The warehouse shift starts at 03:15.';
  const afternoon = 'The warehouse shift starts at 15:15.';
  const notes = [morning, afternoon, 'The warehouse shift starts at 3:15 pm.'];
  expect(
    rankedPassages('Who starts the warehouse shift at 3:15 pm?', notes).sort(),
  ).toEqual(notes.slice(1).sort());
  expect(
    rankedPassages('Who starts the warehouse shift at 3:15 am?', notes),
  ).toEqual([morning]);
});

test('a date rule, a localized name and a short acronym can identify a note without literal values', () => {
  for (const [question, note] of [
    [
      'Which date determines the license term?',
      'The license term begins on the installation date.',
    ],
    [
      'Who reviews the Brazilian Portuguese translations?',
      'Sofia reviews the pt-BR translations.',
    ],
    ['Where did I put the USB cable?', 'USB charger in the top drawer.'],
  ])
    expect(rankedPassages(question, [note])).toEqual([note]);
});

test.each([
  [
    'What is the dashboard URL?',
    'The dashboard URL is forthcoming.',
    'Dashboard URL is https://example.org/status.',
  ],
  [
    'What pressure do the tires need?',
    'Tires need regular pressure checks.',
    'Tires should be at 32 psi.',
  ],
  [
    'Dashboard dimensions in pixels',
    'Dashboard thumbnails limited to 10 MB.',
    'Dashboard thumbnails are 240 x 320.',
  ],
])('looks for supporting text for %s', (query, missing, present) => {
  expect(rankedPassages(query, [missing, present])).toEqual([present]);
});

test('a split word can start with a single letter or a whole word', () => {
  expect(
    rankedPassages('email server migration', [
      'E-mail server instructions.',
      'Server handbook.',
    ]),
  ).toEqual(['E-mail server instructions.']);
  expect(
    rankedPassages('backup server migration', [
      'Back up the server.',
      'Server handbook.',
    ]),
  ).toEqual(['Back up the server.']);
});

test.each([
  [
    'How many market stalls opened?',
    'Market stalls opened on May 8. See permit GF-202.',
    'We opened 16 market stalls.',
  ],
  [
    'What is the frame rate of monitor B?',
    'Monitor C runs at a frame rate of 75 fps.',
    'Monitor B supports 60 frames per second.',
  ],
  [
    'What changed in the firmware r12?',
    'The firmware r120 changed the bootloader.',
    'Firmware r12 changed the keyboard layout.',
  ],
  [
    'How much elevation does the creek trail gain?',
    'The creek trail has two lookout decks.',
    'The creek trail gains 120 meters.',
  ],
  [
    'How many riders joined the cycle tour?',
    'The cycle tour riders met on May 18, 2025 at 4 pm. We booked six vans.',
    'The cycle tour had eleven local riders.',
  ],
  [
    'How many tickets were sold for the concert?',
    'Concert tickets cost $16 and sold for two weeks.',
    'Concert sales reached 52 tickets.',
  ],
  [
    'How many miles is the canyon trail?',
    'The canyon trail is open six days a week.',
    'The canyon trail runs for three miles.',
  ],
  [
    'How much water does the tank hold?',
    'The water tank needs cleaning every two weeks.',
    'The water tank holds 30 litres.',
  ],
  [
    'What does a day pass cost?',
    'Day pass orders close at noon.',
    'A day pass costs €10.',
  ],
  [
    'How much does a Lake View shuttle pass cost?',
    'An airport shuttle pass costs $14.',
    'The Lake shuttle pass costs $8.',
  ],
  [
    'What is the loyalty discount?',
    'Loyalty members spend $5 per visit.',
    'Loyalty members save 15%.',
  ],
  [
    'When did the art studio open?',
    'Plans to open the art studio await approval.',
    'The art studio opened last spring.',
  ],
  [
    'How big is ledger.csv?',
    'Keep two copies of ledger.csv.',
    'The export ledger.csv occupies 1.2 MB.',
  ],
  [
    'Which release includes the fix for UI-49?',
    'UI-49 appears on browser 15 with three tabs.',
    'UI-49 was fixed in v6.',
  ],
  [
    'Which version fixed UI-49?',
    'UI-49 affects browser 15 with three tabs.',
    'UI-49 shipped in 2.1.0.',
  ],
  [
    'What is the printer serial number?',
    'Printer serial number pending. Ordered two printers.',
    'The printer serial number is AX478B.',
  ],
  [
    'Which platform does the airport train leave from?',
    'The airport train leaves at 16:30.',
    'The airport train leaves from track 6B.',
  ],
  [
    'What sample rate is used for narration?',
    'Narration needs 16 bits per sample.',
    'Record narration at a sample rate of 48 kHz.',
  ],
])(
  'keeps the requested value and rejects a related note for %s',
  (query, missing, answer) => {
    expect(rankedPassages(query, [missing, answer])).toEqual([answer]);
  },
);

test.each([
  [
    'How many clients attended the workshop?',
    'Workshop attendance totaled twelve customers.',
  ],
  ['What version of Python is installed?', 'Python 3 is installed.'],
  [
    'How do I change the file size limit?',
    'Change the file size limit under Settings.',
  ],
  ['Where is the serial number?', 'The serial number is under the battery.'],
])('keeps paraphrases and procedural lookups for %s', (query, answer) => {
  expect(rankedPassages(query, [answer])).toEqual([answer]);
});

test.each([
  [
    'Who handles volunteer registration?',
    'Volunteer registration starts next Friday.',
    'Volunteer registration goes through Janice.',
  ],
  [
    'Who repaired the rear gate?',
    'The rear gate was repaired last month.',
    'The rear gate was repaired by the grounds team.',
  ],
  [
    'Who is leading the orchard expansion?',
    'Orchard expansion timeline. The nursery owner is Lou.',
    'Orchard expansion. Lead: Priya.',
  ],
  [
    'Who reported the login issue for WEB-786?',
    'WEB-786 login issue. The report opens in a separate window.',
    'WEB-786 login issue. Reporter: @jj.',
  ],
  [
    'Who approved the building permit?',
    'The building permit is awaiting approval.',
    'The safety committee approved the building permit.',
  ],
  [
    'Who composed the movie theme?',
    'The movie theme needs clearance. Nora is editing the credits.',
    'The movie theme was written by Alejandro.',
  ],
  [
    'What is the name of my driving instructor?',
    'My driving instructor expects me on Tuesday.',
    'My driving instructor is Élodie.',
  ],
  [
    'Who won the regional finals?',
    'The regional finals start at 7:15 on 2025-06-03.',
    'The Eagles took first place at the regional finals.',
  ],
])(
  'distinguishes actors and outcomes from plans for %s',
  (query, missing, answer) => {
    expect(rankedPassages(query, [missing, answer])).toEqual([answer]);
  },
);

test('a second passage can share a vehicle identifier only inside the same source and one step away', () => {
  const query = 'Which dock serves the Summit shuttle?';
  const schedule = 'The Summit shuttle uses vehicle BT-87.';
  const vehicle = 'Vehicle BT-87 departs from dock six. Backup is BT-88.';
  const backup = 'Vehicle BT-88 departs from dock nine.';
  const notes = [schedule, vehicle, backup];
  expect(rankedPassages(query, notes).sort()).toEqual(
    [schedule, vehicle].sort(),
  );
  expect(rankedPassages(query, notes, 1)).toEqual([schedule]);
});

test('a second passage must match more than the shared object name', () => {
  const query = 'Where is the signed guide for the Palma access token?';
  const policy = 'Palma access uses a Marlin token.';
  const guide = 'Marlin token handover. Find the signed guide in the vault.';
  expect(
    rankedPassages(query, [
      policy,
      guide,
      'Marlin token expires monthly.',
    ]).sort(),
  ).toEqual([policy, guide].sort());
});

test('the action alone does not answer a question about a different subject', () => {
  const booked = 'Book a blue cabin by the lake.';
  const allowed = 'Bring a camping stove.';
  expect(rankedPassages('Which dentist did I book?', [booked])).toEqual([]);
  expect(
    rankedPassages('Can I bring a dog on the night train?', [allowed]),
  ).toEqual([]);
  expect(rankedPassages('Which cabin did I book?', [booked])).toEqual([booked]);
  expect(rankedPassages('Can I bring a camping stove?', [allowed])).toEqual([
    allowed,
  ]);
  expect(rankedPassages('book', [booked])).toEqual([booked]);
});
