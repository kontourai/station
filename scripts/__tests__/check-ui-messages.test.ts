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
      '{0} opened its sign-in page. Approve access there, then paste the code it shows. This closes by itself once {1} says you’re signed in.',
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
  ['app-shell/destination-registry.ts', ['Chats', 'Automations']],
  ['app-shell/page-frame-registry.ts', ['Appearance']],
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
