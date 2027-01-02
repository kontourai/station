import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import {
  inspectSource,
  inspectTranslation,
  untranslatedByFile,
} from '../check-ui-messages';

test('a file the build step cannot take is reported by name', () => {
  expect(
    inspectSource(
      'export function Page() { return <p title={__stationText}>Hello there</p>; }',
      'Page.tsx',
    ).problems,
  ).toEqual(['Page.tsx: Reserved translation identifier in Page.tsx']);
  expect(
    inspectSource('export function Page() { return <p>Hello</p; }', 'Bad.tsx')
      .problems[0],
  ).toMatch(/^Bad\.tsx: the translated code does not parse/);
  expect(
    inspectSource('export function Page() { return <p>Hello</p>; }', 'Ok.tsx'),
  ).toEqual({ messages: ['Hello'], problems: [] });
});

test('missing and unused sentences are counted, broken ones are problems', () => {
  const result = inspectTranslation(
    'es',
    {
      messages: { 'route.chunk.description': 'Sin nombre' },
      interface: { 'Open {0}': 'Abrir', Gone: 'Ya no está', Save: ' ' },
    },
    new Set(['Open {0}', 'Save', 'Close']),
  );
  expect(result.missing).toEqual(['Close']);
  expect(result.unused).toEqual(['Gone']);
  expect(result.problems).toEqual([
    'es: "route.chunk.description" changes its placeholders',
    'es: "Open {0}" changes its placeholders',
    'es: "Save" is empty',
  ]);
});

test('only changed files are named, with the sentences a language lacks', () => {
  const sentences = new Map([
    ['A.tsx', ['Save', 'Close', 'Close']],
    ['B.tsx', ['Close']],
    ['C.tsx', ['Save']],
  ]);
  const translations = [
    { messages: {}, interface: { Save: 'Guardar', Close: 'Cerrar' } },
    { messages: {}, interface: { Save: '保存' } },
  ];
  expect(
    untranslatedByFile(sentences, new Set(['A.tsx', 'C.tsx']), translations),
  ).toEqual([{ file: 'A.tsx', missing: ['Close'] }]);
});

test.each([
  [
    'components/engine-sign-in/EngineAccountSignInSheet.tsx',
    [
      'Approve access on the sign-in page {0} opened, then paste the code here. This window closes when {1} confirms you’re signed in.',
    ],
  ],
  [
    'components/home/EngineChoice.tsx',
    [
      'Station uses coding engines, but none are on {0} yet.',
      'Station can’t offer this install on {0} right now.',
      'Use your Claude subscription or an Anthropic API key.',
      'Use your ChatGPT plan or an OpenAI API key.',
    ],
  ],
  [
    'components/home/HomeStartComposer.tsx',
    [
      'Choose an engine above to start',
      'No project',
      'No engine is ready here.',
    ],
  ],
  [
    'components/chat-start/StartComposer.tsx',
    ['Tell Station what you want done…'],
  ],
  [
    'pages/AppearancePage.tsx',
    [
      'Previews show light mode.',
      'Previews show dark mode.',
      'Light',
      'Reduced',
      'Compact',
      'Narrow',
    ],
  ],
  [
    'components/chat-dock/ClosedChatsSummary.tsx',
    ['Chats', '{0} needs you', '{0} need you', '{0} working', '{0} unread'],
  ],
  [
    'components/header/utils.ts',
    ['Appearance', 'My account', 'Session board', 'Customize'],
  ],
  [
    'views/settings/settings-catalog.ts',
    ['Language', 'Settings: {target}', 'Use device languages'],
  ],
  [
    'components/chat-dock/ReviewChats.tsx',
    ['Mark {0} done', '{0} of {1} selected', 'Choose excerpts · {0}'],
  ],
  [
    'utils/modelRouteFailure.ts',
    ['Provider limit reached', 'Provider access rejected'],
  ],
  [
    'utils/chatErrorTranslation.ts',
    [
      'OpenCode connection failed',
      'Wait for the limit to reset or choose another model, then try again.',
      'Ask its administrator to check provider access in OpenCode, then try again.',
      'Ask the operator to check provider access, then try again.',
    ],
  ],
  ['views/settings/SettingsScopeBadge.tsx', ['Saved only on this device.']],
  ['components/header/section-crumbs.ts', ['Agents', 'Tools', 'Tool servers']],
  ['app-shell/destination-registry.ts', ['Chats', 'Automations']],
  ['app-shell/page-frame-registry.ts', ['Appearance']],
  [
    'lib/appearance-scenes.ts',
    ['River valley', 'Beacon coast', 'Moonlit dunes'],
  ],
  ['lib/font-preferences.ts', ['System', 'Humanist', 'Serif']],
  [
    'components/host-action/host-action-copy.ts',
    ['this computer', 'the computer Station runs on'],
  ],
] as const)('includes the complete messages on %s', (relative, expected) => {
  const file = `src-ui/src/${relative}`;
  const { messages, problems } = inspectSource(
    readFileSync(file, 'utf8'),
    file,
  );
  expect(problems).toEqual([]);
  expect(messages).toEqual(expect.arrayContaining([...expected]));
  expect(messages).not.toContain(
    'Station uses coding engines, but none are on',
  );
  expect(messages).not.toContain('Previews show {0} mode.');
});
