import { resolveConfig } from 'vite';
import { expect, test } from 'vitest';
import { compileUiMessages, uiMessages } from '../ui-messages';

test('the translator inventory includes display copy and substitutions, excluding identifiers, code and supplied text', () => {
  const messages: string[] = [];
  compileUiMessages(
    `
    const Example = ({ project, status }) => (
      <div id="Untitled" data-title="Draft">
        <button title={status === 'pending' ? 'Cancel' : 'Start'} aria-label={\`Open \${project}\`}>
          Open &amp; review
        </button>
        <p>{project}</p>
        <code>git status</code>
        <span translate="no"><strong>main</strong></span>
        <option>internal-name</option>
        <option value="auto">Automatic</option>
        <input placeholder="Name" value="Project" />
        <textarea aria-label="Message" placeholder="Write here">Kept draft</textarea>
        <textarea placeholder="Type here" value="Another draft" />
      </div>
    );
  `,
    'example.tsx',
    (k) => messages.push(k),
  );
  expect(messages).toEqual([
    'Cancel',
    'Start',
    'Open {0}',
    'Open & review',
    'Automatic',
    'Name',
    'Message',
    'Write here',
    'Type here',
  ]);
});

test('translates editor labels without translating configuration or identifiers', () => {
  const messages: string[] = [];
  const source = `function Editor() {
    return <>
      <textarea aria-label="Raw configuration" placeholder='{"project":["hooks"]}' />
      <input placeholder={token ? 'TOKEN_NAME' : 'acme.atlassian.net'} />
      <span title={name ?? 'factory.yaml'}>Inspect factory.yaml</span>
    </>;
  }`;
  const result = compileUiMessages(source, 'editor.tsx', (key) =>
    messages.push(key),
  );
  expect(messages).toEqual(['Raw configuration', 'Inspect factory.yaml']);
  expect(result?.code).toContain(`placeholder='{"project":["hooks"]}'`);
  expect(result?.code).toContain("token ? 'TOKEN_NAME' : 'acme.atlassian.net'");
});

test('keeps the translation hook unconditional and invalidates memoized UI on a language change', () => {
  const result = compileUiMessages(
    `
   const Row = memo(({hidden}) => {
     const title = useMemo(() => <span>New project</span>, []);
     if(hidden) return null;
     return <button onClick={()=>toastStore.show('Saved')}>{title}</button>;
   });
 `,
    'row.tsx',
  );
  expect(result?.code).toContain(
    '{const __stationText=__useStationMessages();',
  );
  expect(result?.code).toContain('[__stationText,]');
  expect(result?.code).toContain('toastStore.show(__stationText("Saved"))');
  expect(result?.code.match(/__useStationMessages\(\)/g)).toHaveLength(1);
});

test('supports a concise component with a tagged template and leaves explicit language choices alone', () => {
  const messages: string[] = [];
  const result = compileUiMessages(
    `const Row = ({name}) => <p dir="auto">{\`Open \${name}\`}<span lang="en">English</span></p>`,
    'row.tsx',
    (k) => messages.push(k),
  );
  expect(messages).toEqual(['Open {0}']);
  expect(result?.code).toContain(
    `return (<p dir="auto">{__stationText\`Open \${name}\`}`,
  );
});

test('sets direction for complete interpolated sentences without changing attribute-only labels', () => {
  const result = compileUiMessages(
    `function Page({name}) { return <><p>{\`Open \${name}\`}</p><span title="Project">{name}</span></> }`,
    'page.tsx',
  );
  expect(result?.code).toContain('<p dir={__stationText.direction}>');
  expect(result?.code).toContain('<span title={__stationText("Project")}>');
});

test('collects both count phrases and keeps subsequent interpolations stable', () => {
  const keys: string[] = [];
  const result = compileUiMessages(
    `function Totals(){return <p>{\`Move \${n} file\${n===1?'':'s'} to \${name}\`}</p>}`,
    'totals.tsx',
    (key) => keys.push(key),
  );
  expect(keys).toEqual(['Move {0} file to {2}', 'Move {0} files to {2}']);
  expect(result?.code).toContain('__stationText.withSuffix(1)');
});

test('keeps offline error discriminators stable while translating error sentences', () => {
  const messages: string[] = [];
  const result = compileUiMessages(
    `function Copies() {
      function fail() { setError('read'); setError('clear'); setError('Could not save.'); }
      return <button onClick={fail}>Retry</button>;
    }`,
    'copies.tsx',
    (key) => messages.push(key),
  );
  expect(messages).toEqual(['Could not save.', 'Retry']);
  expect(result?.code).toContain("setError('read'); setError('clear');");
  expect(result?.code).toContain('setError(__stationText("Could not save."))');
});

test.each([
  ['build', false, false],
  ['build', 'hidden', true],
  ['serve', false, true],
] as const)(
  'translation source maps for %s with sourcemap=%s',
  async (command, sourcemap, enabled) => {
    const plugin = uiMessages('/station');
    await resolveConfig(
      { configFile: false, plugins: [plugin], build: { sourcemap } },
      command,
    );
    const source = 'export function Page() { return <p>New chat</p>; }';
    const result = plugin.transform(source, '/station/src-ui/src/Page.tsx');
    expect(result?.code).toContain('__stationText("New chat")');
    if (enabled) {
      expect(result?.map?.sourcesContent).toEqual([source]);
      expect(result?.map?.mappings).toBeTruthy();
    } else {
      expect(result?.map).toBeNull();
    }
  },
);
