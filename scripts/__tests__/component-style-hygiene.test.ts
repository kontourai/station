import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { trackTempDirs } from '../../src-server/__test-utils__/temp-dirs.js';
import {
  compareComponentStyle,
  inspectComponentStyle,
} from '../component-style-hygiene.mjs';
import { spawnSyncBounded } from '../lib/bounded-capture.mjs';

const GATE = resolve(__dirname, '../component-style-hygiene.mjs');

describe('component and style policy', () => {
  it('finds messages inserted into the page by a condition', () => {
    const kinds = (jsx: string, file = 'src-ui/src/views/Example.tsx') =>
      inspectComponentStyle(file, `const view = <div>${jsx}</div>;`)
        .map((finding) => `${finding.kind}:${finding.key}`)
        .filter((key) => /^(?:loose-message|inserted-notice)/.test(key));
    expect(kinds('{notice && <p>{notice}</p>}')).toEqual(['loose-message:p']);
    expect(kinds('{saveFailed && <span>Not saved</span>}')).toEqual([
      'loose-message:span',
    ]);
    expect(kinds('{open ? <div role="status">Done</div> : null}')).toEqual([
      'loose-message:div',
    ]);
    expect(
      kinds('{query.isError && (<ErrorState title="It failed" />)}'),
    ).toEqual(['inserted-notice:ErrorState']);
    // Home's line in StartComposer, and New agent's error inside a wrapper.
    expect(kinds('{note && <p className="note">{note}</p>}')).toEqual([
      'loose-message:p',
    ]);
    expect(
      kinds('{nameError && <div><ErrorState title={nameError} /></div>}'),
    ).toEqual(['inserted-notice:ErrorState']);
    // A wrapper's own conditional child is counted once, where it is inserted.
    expect(
      kinds('{open && <div>{failed && <p role="alert">Failed</p>}</div>}'),
    ).toEqual(['loose-message:p']);
    // Replacing content, permanent text, screen-reader text, a layout flag
    // whose name merely contains a word, and the shared pieces are fine.
    for (const allowed of [
      '{failed ? <ErrorState title="It failed" /> : <List />}',
      '<p>Notices are kept for a week.</p>',
      '{notice && <span className="sr-only">{notice}</span>}',
      '{hasUnsavedLayout && <p>Two columns</p>}',
      '<LastingState>{failed && <p>This link expired.</p>}</LastingState>',
      '{failed && <LastingState><p>This link expired.</p></LastingState>}',
      '<AttachedNotice notice={notice}>Runs here</AttachedNotice>',
    ])
      expect(kinds(allowed)).toEqual([]);
    expect(
      kinds(
        '{notice && <p>{notice}</p>}',
        'src-ui/src/components/state/AttachedNotice.tsx',
      ),
    ).toEqual([]);
  });

  it('catches the kit native picker through aliases without blocking unrelated Select components', () => {
    const source = `
      import { Select as Picker } from '@kontourai/ui/react';
      import * as Kit from '@kontourai/ui/react';
      import { Select } from './Searchable';
      const Alias = Picker;
      function Other(Picker) { return <Picker /> }
      const fields = <><Select /><Alias /><Kit.Select /><Picker /></>;
    `;
    expect(
      inspectComponentStyle('src-ui/src/pages/Editor.tsx', source),
    ).toEqual([
      { kind: 'kit-select', key: 'Select' },
      { kind: 'kit-select', key: 'Select' },
      { kind: 'kit-select', key: 'Select' },
    ]);
    expect(
      inspectComponentStyle('packages/board-pane/src/Editor.tsx', source),
    ).toEqual([]);
  });

  it('flags new shell checkbox inputs while allowing the shared owner and other fields', () => {
    const field = '<input type="checkbox" />';
    const file = 'src-ui/src/views/Checkbox.tsx';
    const findings = inspectComponentStyle(
      file,
      `<>${field}<input type={many ? 'checkBox' : 'text'} /><input type="radio" /><Checkbox /><Toggle /></>`,
    );
    expect(findings).toEqual([
      { kind: 'raw-checkbox', key: 'input' },
      { kind: 'raw-checkbox', key: 'input' },
    ]);
    expect(
      inspectComponentStyle('src-ui/src/components/Checkbox.tsx', field),
    ).toEqual([]);
    expect(
      inspectComponentStyle('packages/board-pane/src/view.tsx', field),
    ).toEqual([]);
  });

  it('refuses a native button in a row, wherever it stands in the control', () => {
    const row = (control: string) =>
      `const view = <PageRow label="A" control={${control}} />;`;
    const inspect = (control: string, file = 'src-ui/src/views/view.tsx') =>
      inspectComponentStyle(file, row(control));
    const found = [{ kind: 'raw-row-button', key: 'button' }];
    expect(inspect('<button type="button">Change</button>')).toEqual(found);
    expect(
      inspect('open && <div><button className="mine">Change</button></div>'),
    ).toEqual(found);
    for (const control of [
      '<Button variant="secondary" size="sm">Change</Button>',
      '<button role="switch" aria-checked={on} />',
      '<div className="segmented"><button className="segmented__option">On</button></div>',
      '<Toggle checked={on} />',
    ])
      expect(inspect(control)).toEqual([]);
    // Only a row's control: its text may hold a disclosure of its own.
    expect(
      inspectComponentStyle(
        'src-ui/src/views/view.tsx',
        'const view = <PageRow label="A"><button>More</button></PageRow>;',
      ),
    ).toEqual([]);
  });

  it('allows only the SDK package dialog panel in the frame file', () => {
    const file = 'packages/sdk/src/components/PackageDialog.tsx';
    const panel =
      '<div ref={panel} role="dialog" aria-modal="true" aria-labelledby={titleId} />';
    const frame = `function PackageDialog() { return ${panel}; }`;
    expect(inspectComponentStyle(file, frame)).toEqual([]);

    const secondPanel = `function PackageDialog() { return <>${panel}${panel}</>; }`;
    const other = 'const Other = () => <aside role="alertdialog" />;';
    expect(inspectComponentStyle(file, secondPanel + other)).toEqual([
      { kind: 'bespoke-dialog', key: 'div' },
      { kind: 'bespoke-dialog', key: 'aside' },
    ]);
  });

  it('finds standard-action and dialog bypasses while allowing composite controls and canonical components', () => {
    expect(
      inspectComponentStyle(
        'panel.tsx',
        '<button className="item__action item--primary">Save</button>',
      ),
    ).toEqual([
      { kind: 'bespoke-action', key: '"item__action item--primary"' },
    ]);
    expect(inspectComponentStyle('panel.tsx', '<div role="dialog" />')).toEqual(
      [{ kind: 'bespoke-dialog', key: 'div' }],
    );
    for (const source of [
      '<dialog open />',
      '<div role={"dialog"} />',
      '<aside role={`alertdialog`} />',
    ]) {
      expect(inspectComponentStyle('panel.tsx', source)).toHaveLength(1);
    }
    expect(
      inspectComponentStyle(
        'panel.tsx',
        '<><button role="switch" className="toggle" /><Button variant="primary">Save</Button><Dialog title="Edit" /></>',
      ),
    ).toEqual([]);
    expect(
      inspectComponentStyle(
        'panel.tsx',
        'const example = \'<div role="dialog">\';',
      ),
    ).toEqual([]);
  });
  it('sends a browser-drawn time or date to its shared field', () => {
    const source =
      '<><input type="time" /><Input type={late ? "datetime-local" : "date"} /><input type="text" /></>';
    expect(inspectComponentStyle('src-ui/src/views/Form.tsx', source)).toEqual(
      ['time', 'datetime-local', 'date'].map((key) => ({
        kind: 'raw-picker',
        key,
      })),
    );
    expect(
      inspectComponentStyle('src-ui/src/components/TimeField.tsx', source),
    ).toEqual([]);
  });
  it('allows the shared dialog form only at the owner path and still checks its controls', () => {
    const source = '<form role="alertdialog"><select /></form>';
    expect(
      inspectComponentStyle(
        'src-ui/src/components/ResponsiveDialogSurface.tsx',
        source,
      ),
    ).toEqual([{ kind: 'raw-select', key: 'select' }]);
    expect(
      inspectComponentStyle(
        'src-ui/src/feature/ResponsiveDialogSurface.tsx',
        source,
      ),
    ).toEqual([
      { kind: 'bespoke-dialog', key: 'form' },
      { kind: 'raw-select', key: 'select' },
    ]);
  });
  it('reports legacy token references, permits geometry and canonical tokens, and attributes growth per file and signature', () => {
    expect(
      inspectComponentStyle(
        'panel.css',
        '.item { padding: var(--space-4); color: var(--k-text); min-height: 44px; }',
      ),
    ).toEqual([{ kind: 'legacy-token', key: '--space-4' }]);
    expect(
      inspectComponentStyle(
        'panel.css',
        '/* var(--space-4) */ .item { content: "var(--space-4)"; padding: var(--k-space-4); }',
      ),
    ).toEqual([]);
    expect(
      compareComponentStyle(
        { 'old.css': { 'legacy-token:--space-4': 1 } },
        { 'old.css': { 'legacy-token:--space-4': 2 } },
      ),
    ).toEqual([]);
    expect(
      compareComponentStyle(
        { 'new.css': { 'legacy-token:--space-4': 1 } },
        { 'old.css': { 'legacy-token:--space-4': 1 } },
      ),
    ).toEqual([{ file: 'new.css', key: 'legacy-token:--space-4', added: 1 }]);
  });
  it('counts the pre-k status and shadow families, but not Station role tokens or component properties', () => {
    expect(
      inspectComponentStyle(
        'panel.css',
        '.x { color: var(--error-text); border-color: var(--warning-border); background: var(--success-bg); box-shadow: var(--shadow-md); }',
      ).map(({ key }) => key),
    ).toEqual([
      '--error-text',
      '--warning-border',
      '--success-bg',
      '--shadow-md',
    ]);
    expect(
      inspectComponentStyle(
        'panel.css',
        '.x { z-index: var(--layer-dialog); transition: opacity var(--motion-fast) var(--ease-out); padding: var(--panel-gap); color: var(--k-negative); }',
      ),
    ).toEqual([]);
  });
  it('refuses malformed inventories instead of accepting missing debt limits', () => {
    for (const baseline of [
      null,
      [],
      { 'a.css': null },
      { 'a.css': { token: -1 } },
      { 'a.css': { token: '1' } },
    ]) {
      expect(() => compareComponentStyle({}, baseline)).toThrow();
    }
  });
  it('flags a role="alert" surface that carries its own action, and nothing that ErrorState already owns', () => {
    const inspectActionAlerts = (file: string, source: string) =>
      inspectComponentStyle(file, source).filter(
        ({ kind }) => kind === 'alert-with-action',
      );
    expect(
      inspectActionAlerts(
        'pane.tsx',
        '<p role="alert">Subtasks unavailable. <Button onClick={retry}>Retry</Button></p>',
      ),
    ).toEqual([{ kind: 'alert-with-action', key: 'p' }]);
    expect(
      inspectActionAlerts(
        'pane.tsx',
        '<div role={"alert"}><span>Failed.<button type="button">Retry</button></span></div>',
      ),
    ).toEqual([{ kind: 'alert-with-action', key: 'div' }]);
    // ActionControl is the package-side Button the UI brief names.
    expect(
      inspectActionAlerts(
        'pane.tsx',
        '<p role="alert">Failed <ActionControl onClick={r}>Retry</ActionControl></p>',
      ),
    ).toEqual([{ kind: 'alert-with-action', key: 'p' }]);
    // An action belongs to its nearest alert: nesting around one action is
    // one finding (the innermost), while an independent inner alert with its
    // own action still counts beside an outer alert that has one.
    expect(
      inspectActionAlerts(
        'pane.tsx',
        '<section role="alert"><p role="alert">Failed <Button>Retry</Button></p></section>',
      ),
    ).toEqual([{ kind: 'alert-with-action', key: 'p' }]);
    expect(
      inspectActionAlerts(
        'pane.tsx',
        '<section role="alert"><Button>Dismiss</Button><p role="alert">x<Button>Retry</Button></p></section>',
      ),
    ).toEqual([
      { kind: 'alert-with-action', key: 'p' },
      { kind: 'alert-with-action', key: 'section' },
    ]);
    for (const source of [
      '<p role="alert">Subtasks unavailable.</p>',
      '<p role="status">Saved. <Button>Undo</Button></p>',
      '<><p role="alert">Failed.</p><Button>Retry</Button></>',
      '<ErrorState variant="compact" title="Failed" action={<Button>Retry</Button>} />',
      'const example = \'<p role="alert"><button /></p>\';',
    ]) {
      expect(inspectActionAlerts('pane.tsx', source)).toEqual([]);
    }
  });
  it('counts nested literals and exempts the SDK owner', () => {
    const source = '<section role="alert"><p role={"alert"} /></section>';
    expect(inspectComponentStyle('src-ui/src/ErrorState.tsx', source)).toEqual([
      { kind: 'literal-alert', key: 'section' },
      { kind: 'literal-alert', key: 'p' },
    ]);
    expect(
      inspectComponentStyle(
        'packages/sdk/src/components/ErrorState.tsx',
        source,
      ),
    ).toEqual([]);
  });
  it('flags the kit state badge in the shell and the retired Button variants, and nothing StatusChip or a current variant', () => {
    expect(
      inspectComponentStyle(
        'src-ui/src/views/Panel.tsx',
        '<><Badge value="Off" tone="neutral" /><StatusBadge status="Failed" tone="negative" /></>',
      ),
    ).toEqual([
      { kind: 'state-badge', key: 'Badge' },
      { kind: 'state-badge', key: 'StatusBadge' },
    ]);
    // A pane imports published packages only, so it keeps the kit's badge.
    expect(
      inspectComponentStyle(
        'packages/basis-pane/src/Pane.tsx',
        '<StatusBadge status="Failed" tone="negative" />',
      ),
    ).toEqual([]);
    expect(
      inspectComponentStyle(
        'src-ui/src/views/Panel.tsx',
        '<><Button variant="link">Edit</Button><Button variant={"danger-outline"}>Remove</Button><ActionControl variant="success" size="lg" /></>',
      ),
    ).toEqual([
      { kind: 'retired-button', key: 'variant="link"' },
      { kind: 'retired-button', key: 'variant="danger-outline"' },
      { kind: 'retired-button', key: 'variant="success"' },
      { kind: 'retired-button', key: 'size="lg"' },
    ]);
    for (const source of [
      '<StatusChip tone="positive">Signed in</StatusChip>',
      '<Tag>Local</Tag>',
      '<Button variant="ghost" tone="link" size="sm">Edit</Button>',
      '<Button variant="danger">Remove</Button>',
      '<Dialog title="x" size="lg" />',
      '<AgentIcon size="large" />',
    ]) {
      expect(
        inspectComponentStyle('src-ui/src/views/Panel.tsx', source),
      ).toEqual([]);
    }
  });
  it('flags a native select, and nothing the shared Select or a trigger renders', () => {
    expect(
      inspectComponentStyle(
        'src-ui/src/views/Panel.tsx',
        '<><select value={v} onChange={set}><option>a</option></select><select /></>',
      ),
    ).toEqual([
      { kind: 'raw-select', key: 'select' },
      { kind: 'raw-select', key: 'select' },
    ]);
    for (const source of [
      '<Select value={v} onChange={set} options={options} />',
      '<Kit.Select value={v} />',
      '<button type="button" className="choice-trigger">Model</button>',
      'const note = "<select>";',
    ]) {
      expect(
        inspectComponentStyle('src-ui/src/views/Panel.tsx', source),
      ).toEqual([]);
    }
  });
  it('flags a solid fill that reads the kit action token, and not the accent role or a soft tint of another token', () => {
    expect(
      inspectComponentStyle(
        'src-ui/src/views/Panel.css',
        [
          '.a { background: var(--k-action); color: var(--k-action-contrast); }',
          '.b { background: color-mix(in srgb, var(--k-action) 12%, var(--k-panel)); }',
          '.c { fill: var(--k-action, var(--k-brand)); }',
        ].join(' '),
      ),
    ).toEqual([
      { kind: 'kit-accent-fill', key: '--k-action' },
      { kind: 'kit-accent-fill', key: '--k-action' },
      { kind: 'kit-accent-fill', key: '--k-action' },
    ]);
    for (const css of [
      '.a { background: var(--st-accent); color: var(--st-on-accent); }',
      '.b { background: var(--k-action-soft); }',
      '.c { color: var(--k-action); border-color: var(--k-action); }',
      '.d { /* background: var(--k-action); */ }',
    ])
      expect(inspectComponentStyle('src-ui/src/views/Panel.css', css)).toEqual(
        [],
      );
  });
  it('flags a callout whose action is a primary button or holds a second control, and not one link', () => {
    const file = 'src-ui/src/views/Panel.tsx';
    expect(
      inspectComponentStyle(
        file,
        '<PageCallout calloutId="a" action={<><Button variant="primary">Open</Button><InlineLink to="/x">More</InlineLink></>} />',
      ),
    ).toEqual([
      { kind: 'callout-action', key: 'PageCallout:primary' },
      { kind: 'callout-action', key: 'PageCallout:extra' },
    ]);
    expect(
      inspectComponentStyle(
        file,
        '<PageCallout calloutId="a" action={<Button variant="primary">Start</Button>} />',
      ),
    ).toEqual([{ kind: 'callout-action', key: 'PageCallout:primary' }]);
    for (const source of [
      '<PageCallout calloutId="a" action={<Button variant="ghost" tone="link">Open</Button>} />',
      '<PageCallout calloutId="a" action={<InlineLink to="/x">Open</InlineLink>} />',
      '<PageCallout calloutId="a">Nothing to do.</PageCallout>',
      '<Panel action={<><Button variant="primary">A</Button><Button>B</Button></>} />',
    ])
      expect(inspectComponentStyle(file, source)).toEqual([]);
  });
  it('a baselined callout that gains a control fails: the inherited primary does not absorb it', () => {
    // The real baselined site: the automation callout's one filled primary.
    const file = 'src-ui/src/views/schedule/AutomationFacts.tsx';
    const baseline = JSON.parse(
      readFileSync('scripts/component-style-hygiene-baseline.json', 'utf8'),
    ).files;
    expect(baseline[file]['callout-action:PageCallout:primary']).toBe(1);
    const source = (action: string) =>
      `<PageCallout calloutId="a" action={${action}} />`;
    const inventoryOf = (action: string) => {
      const counts: Record<string, number> = {};
      for (const { kind, key } of inspectComponentStyle(file, source(action)))
        counts[`${kind}:${key}`] = (counts[`${kind}:${key}`] ?? 0) + 1;
      return { [file]: counts };
    };
    // Today's shape matches the baseline: nothing new.
    expect(
      compareComponentStyle(
        inventoryOf('<Button variant="primary">Go</Button>'),
        baseline,
      ),
    ).toEqual([]);
    // A second, then a third control: each is a new finding, though the
    // primary is the one the baseline already holds.
    for (const [extra, added] of [
      ['<Button>More</Button>', 1],
      ['<Button>More</Button><Button>Again</Button>', 2],
    ] as const)
      expect(
        compareComponentStyle(
          inventoryOf(`<><Button variant="primary">Go</Button>${extra}</>`),
          baseline,
        ),
      ).toEqual([{ file, key: 'callout-action:PageCallout:extra', added }]);
  });
  it('reads the kit badge and the retired Button props through an import alias, a namespace import and a conditional', () => {
    const file = 'src-ui/src/views/Panel.tsx';
    expect(
      inspectComponentStyle(
        file,
        `import { Badge as StateMarker, StatusBadge as Marker } from '@kontourai/ui/react';
import { Button as Action } from '../components/Button';
const row = <><StateMarker value="Off" tone="neutral" /><Marker status="x" /><Action variant="link" /></>;`,
      ),
    ).toEqual([
      { kind: 'state-badge', key: 'Badge' },
      { kind: 'state-badge', key: 'StatusBadge' },
      { kind: 'retired-button', key: 'variant="link"' },
    ]);
    expect(
      inspectComponentStyle(
        file,
        `import * as Kit from '@kontourai/ui/react';
import { Button } from '../components/Button';
const Marker = Kit.Badge;
const Edit = Button;
const row = <><Kit.Badge value="Off" /><Kit.StatusBadge status="x" /><Marker value="y" /><Edit size="lg" /></>;`,
      ),
    ).toEqual([
      { kind: 'state-badge', key: 'Badge' },
      { kind: 'state-badge', key: 'StatusBadge' },
      { kind: 'state-badge', key: 'Badge' },
      { kind: 'retired-button', key: 'size="lg"' },
    ]);
    // A retired value behind a conditional, `||`, a cast or a template literal.
    expect(
      inspectComponentStyle(
        file,
        '<><Button variant={open ? "danger-outline" : "ghost"} /><Button variant={(mode || "link") as ButtonVariant} /><Button variant={`success`} /></>',
      ),
    ).toEqual([
      { kind: 'retired-button', key: 'variant="danger-outline"' },
      { kind: 'retired-button', key: 'variant="link"' },
      { kind: 'retired-button', key: 'variant="success"' },
    ]);
    // A namespace import of a Button owner and an alias written inside a
    // function are read like the top-level forms.
    expect(
      inspectComponentStyle(
        file,
        `import * as UI from '../components/Button';
import * as Sdk from '@kontourai/station-sdk/action-control';
import { Button } from '../components/Button';
export function Row() {
  const Edit = Button;
  const Remove = UI.Button;
  return <><UI.Button variant="link" /><Sdk.ActionControl size="lg" /><Edit variant="danger-outline" /><Remove variant="success" /></>;
}`,
      ),
    ).toEqual([
      { kind: 'retired-button', key: 'variant="link"' },
      { kind: 'retired-button', key: 'size="lg"' },
      { kind: 'retired-button', key: 'variant="danger-outline"' },
      { kind: 'retired-button', key: 'variant="success"' },
    ]);
    // An alias is read from the syntax tree, so spacing around the dot does not
    // hide it, and a kit namespace alias reads the same way.
    expect(
      inspectComponentStyle(
        file,
        `import * as UI from '../components/Button';
import * as Kit from '@kontourai/ui/react';
const Action = UI . Button;
const Marker = Kit
  .Badge;
const row = <><Action variant="link" /><Marker value="x" /></>;`,
      ),
    ).toEqual([
      { kind: 'retired-button', key: 'variant="link"' },
      { kind: 'state-badge', key: 'Badge' },
    ]);
    // An alias belongs to the scope that declares it: the same name as a
    // parameter, a local or a callback parameter elsewhere is not the Button,
    // and an inner declaration hides an outer alias.
    expect(
      inspectComponentStyle(
        file,
        `import { Button } from '../components/Button';
export function Row() {
  const Edit = Button;
  return <Edit size="sm" />;
}
export function Other({ Edit }: { Edit: Component }) {
  return <Edit size="lg" variant="link" />;
}
export function Third(Edit: Component) {
  return <Edit size="lg" />;
}
export function Fourth() {
  const Edit = Local;
  return <Edit variant="link" />;
}
export function Fifth() {
  return items.map((Edit) => <Edit size="lg" />);
}`,
      ),
    ).toEqual([]);
    // An outer alias still reaches an inner function that does not redeclare it.
    expect(
      inspectComponentStyle(
        file,
        `import { Button } from '../components/Button';
const Edit = Button;
export function Row() {
  return items.map((item) => <Edit key={item} size="lg" />);
}
export function Shadow(Edit: Component) {
  return <Edit size="lg" />;
}`,
      ),
    ).toEqual([{ kind: 'retired-button', key: 'size="lg"' }]);
    // A `var` belongs to its function, not to the block it is written in: it
    // hides an outer alias for the code after that block too.
    expect(
      inspectComponentStyle(
        file,
        `import { Button } from '../components/Button';
const Edit = Button;
export function Row({ ok }: { ok: boolean }) {
  if (ok) {
    var Edit = Local;
  }
  return <Edit size="lg" />;
}`,
      ),
    ).toEqual([]);
    // Only an undeclared name is matched by its spelling. A name the file
    // declares as a parameter, a destructured binding, a local function or a
    // local class is not the shared Button, whatever it is called.
    expect(
      inspectComponentStyle(
        file,
        `export function Param(Button: Component) {
  return <Button variant="link" />;
}
export function Destructured({ Button }: { Button: Component }) {
  return <Button size="lg" />;
}
export function Local() {
  function Button() {
    return null;
  }
  return <Button variant="danger-outline" />;
}
class Badge {}
const row = <Badge value="x" />;`,
      ),
    ).toEqual([]);
    // A default import is the Button when its module owns one, and not when it
    // does not; an undeclared Button is still read by its spelling.
    expect(
      inspectComponentStyle(
        file,
        `import Button from '../components/Button';
const row = <Button variant="link" />;`,
      ),
    ).toEqual([{ kind: 'retired-button', key: 'variant="link"' }]);
    expect(
      inspectComponentStyle(
        file,
        `import Button from '../forms/Field';
const row = <Button variant="link" />;`,
      ),
    ).toEqual([]);
    expect(inspectComponentStyle(file, '<Button variant="link" />')).toEqual([
      { kind: 'retired-button', key: 'variant="link"' },
    ]);
    // Only an expression that can supply the prop value counts: the guard of
    // `&&`, a comparison and a conditional's condition never become it.
    expect(
      inspectComponentStyle(
        file,
        `<><Button variant={mode === "link" && "primary"} /><Button variant={mode === "link" ? "primary" : "ghost"} /><Button size={size === "lg" ? "md" : "sm"} /><Button variant={"link" && variant} /></>`,
      ),
    ).toEqual([]);
    // The right of `&&`, both sides of `||` and `??`, and a comma's last value
    // can supply it.
    expect(
      inspectComponentStyle(
        file,
        `<><Button variant={open && "link"} /><Button variant={mode ?? "danger-outline"} /><Button variant={"success" || mode} /><Button variant={(touch(), "link")} /></>`,
      ),
    ).toEqual([
      { kind: 'retired-button', key: 'variant="link"' },
      { kind: 'retired-button', key: 'variant="danger-outline"' },
      { kind: 'retired-button', key: 'variant="success"' },
      { kind: 'retired-button', key: 'variant="link"' },
    ]);
    // A Button from a namespace that is not a Button owner, or from a name the
    // file never imported, is not this component.
    expect(
      inspectComponentStyle(
        file,
        `import * as Forms from '../forms';
const Edit = Forms.Button;
const row = <><Forms.Button variant="link" /><Edit size="lg" /></>;`,
      ),
    ).toEqual([]);
    // A renamed Badge that is not the kit's, and a current variant behind a
    // conditional, stay clean.
    for (const source of [
      `import { Badge as Marker } from './Local';
const row = <Marker />;`,
      `import { Button as Action } from '../components/Button';
const row = <Action variant={open ? "ghost" : "danger"} size="sm" />;`,
    ])
      expect(inspectComponentStyle(file, source), source).toEqual([]);
  });
  it('resolves a named import by its imported symbol and module, not by the local name', () => {
    const file = 'src-ui/src/example.tsx';
    // `Field as Button` is a Field, whatever it is called here.
    expect(
      inspectComponentStyle(
        file,
        `import { Field as Button } from '../forms/Field';
const row = <Button variant="link" size="lg" />;`,
      ),
    ).toEqual([]);
    // `Button` from a module that does not own one is not the shared Button.
    expect(
      inspectComponentStyle(
        file,
        `import { Button } from 'some-other-ui';
const row = <Button variant="link" />;`,
      ),
    ).toEqual([]);
    // The shared Button under another name still is.
    expect(
      inspectComponentStyle(
        file,
        `import { Button as Action } from '../components/Button';
const row = <Action variant="link" />;`,
      ),
    ).toEqual([{ kind: 'retired-button', key: 'variant="link"' }]);
  });
  it('follows a variable that is declared bare and assigned the shared Button later', () => {
    const file = 'src-ui/src/example.tsx';
    const assigned = (body: string) =>
      inspectComponentStyle(
        file,
        `import { Button } from '../components/Button';
export function Row({ ok }: { ok: boolean }) {
${body}
}`,
      );
    expect(
      assigned(`  var Action;
  Action = Button;
  return <Action variant="link" />;`),
    ).toEqual([{ kind: 'retired-button', key: 'variant="link"' }]);
    // The `var` is the function's, so the assignment may sit in a nested block.
    expect(
      assigned(`  if (ok) {
    var Action;
  }
  Action = Button;
  return <Action size="lg" />;`),
    ).toEqual([{ kind: 'retired-button', key: 'size="lg"' }]);
    // A value that is not the shared Button, and a same-named variable in
    // another function, are not it.
    expect(
      assigned(`  var Action;
  Action = Local;
  return <Action variant="link" />;`),
    ).toEqual([]);
    expect(
      inspectComponentStyle(
        file,
        `import { Button } from '../components/Button';
export function A() {
  var Action;
  Action = Button;
  return <Action size="sm" />;
}
export function B() {
  var Action;
  Action = Local;
  return <Action variant="link" />;
}`,
      ),
    ).toEqual([]);
  });
  it('resolves a write by the binding it reaches, and follows an initialized variable assigned the Button later', () => {
    const file = 'src-ui/src/example.tsx';
    const assigned = (body: string) =>
      inspectComponentStyle(
        file,
        `import { Button } from '../components/Button';
export function Row({ ok }: { ok: boolean }) {
${body}
}`,
      );
    // A write to a `let` of the same name in a nested block is that block's
    // variable, not the outer `var`.
    expect(
      assigned(`  var Action;
  {
    let Action;
    Action = Button;
  }
  return <Action variant="link" />;`),
    ).toEqual([]);
    // The same in a nested function.
    expect(
      assigned(`  var Action;
  const swap = () => {
    let Action;
    Action = Button;
    return Action;
  };
  return <Action variant="link" />;`),
    ).toEqual([]);
    // A write that reaches the outer variable still counts.
    expect(
      assigned(`  var Action;
  {
    Action = Button;
  }
  return <Action variant="link" />;`),
    ).toEqual([{ kind: 'retired-button', key: 'variant="link"' }]);
    // An initialized alias later assigned the Button is read as the Button.
    expect(
      assigned(`  let Action = Local;
  if (ok) Action = Button;
  return <Action size="lg" />;`),
    ).toEqual([{ kind: 'retired-button', key: 'size="lg"' }]);
    // One only ever assigned something else is not.
    expect(
      assigned(`  let Action = Local;
  if (ok) Action = Other;
  return <Action size="lg" />;`),
    ).toEqual([]);
  });
  it('reads a local component that passes its props to the shared Button as the Button', () => {
    const file = 'src-ui/src/example.tsx';
    const forwarded = (declaration: string, use: string) =>
      inspectComponentStyle(
        file,
        `import { Button as SharedButton } from '../components/Button';
${declaration}
export const row = ${use};`,
      );
    expect(
      forwarded(
        `function Button(props: Props) {
  return <SharedButton {...props} />;
}`,
        '<Button variant="link" />',
      ),
    ).toEqual([{ kind: 'retired-button', key: 'variant="link"' }]);
    expect(
      forwarded(
        `const Button = ({ label, ...rest }: Props) => (
  <SharedButton {...rest}>{label}</SharedButton>
);`,
        '<Button size="lg" />',
      ),
    ).toEqual([{ kind: 'retired-button', key: 'size="lg"' }]);
    // Passing a prop on by name is forwarding it, as a spread is.
    expect(
      forwarded(
        `function Button(props: Props) {
  return <SharedButton variant={props.variant}>{props.label}</SharedButton>;
}`,
        '<Button variant="link" />',
      ),
    ).toEqual([{ kind: 'retired-button', key: 'variant="link"' }]);
    expect(
      forwarded(
        `const Button = ({ variant, label }: Props) => (
  <SharedButton variant={variant}>{label}</SharedButton>
);`,
        '<Button size="lg" />',
      ),
    ).toEqual([{ kind: 'retired-button', key: 'size="lg"' }]);
    // A quoted key is read by its value, like a bare one.
    expect(
      forwarded(
        `const Button = ({ "variant": choice, label }: Props) => (
  <SharedButton variant={choice}>{label}</SharedButton>
);`,
        '<Button variant="link" />',
      ),
    ).toEqual([{ kind: 'retired-button', key: 'variant="link"' }]);
    // A local that shadows the parameter is another value: the inner Button
    // always gets "secondary", so the wrapper forwards nothing.
    expect(
      forwarded(
        `function Button(props: Props) {
  {
    const props = { variant: 'secondary' };
    return <SharedButton variant={props.variant}>Go</SharedButton>;
  }
}`,
        '<Button variant="link" />',
      ),
    ).toEqual([]);
    // A different prop passed by name is not the forwarding of this one.
    expect(
      forwarded(
        `function Button(props: Props) {
  return <SharedButton variant={props.tone}>{props.label}</SharedButton>;
}`,
        '<Button variant="link" />',
      ),
    ).toEqual([]);
    // One that does not forward its props, or renders something else, is not.
    expect(
      forwarded(
        `function Button(props: Props) {
  return <SharedButton size="sm">{props.label}</SharedButton>;
}`,
        '<Button variant="link" />',
      ),
    ).toEqual([]);
    expect(
      forwarded(
        `function Button(props: Props) {
  return <button {...props} />;
}`,
        '<Button variant="link" />',
      ),
    ).toEqual([]);
  });
  it("reads a Button destructured from a namespace import as that namespace's Button", () => {
    const file = 'src-ui/src/example.tsx';
    expect(
      inspectComponentStyle(
        file,
        `import * as UI from '../components';
const { Button } = UI;
const row = <Button variant="link" />;`,
      ),
    ).toEqual([{ kind: 'retired-button', key: 'variant="link"' }]);
    expect(
      inspectComponentStyle(
        file,
        `import * as UI from '../components';
export function Row() {
  const { Button: Action } = UI;
  return <Action size="lg" />;
}`,
      ),
    ).toEqual([{ kind: 'retired-button', key: 'size="lg"' }]);
    // A namespace that does not own a Button, and a member that is not one.
    expect(
      inspectComponentStyle(
        file,
        `import * as Forms from '../forms';
import * as UI from '../components';
const { Button } = Forms;
const { Field: Action } = UI;
const row = <><Button variant="link" /><Action size="lg" /></>;`,
      ),
    ).toEqual([]);
  });
  describe('as a child process against a disposable repository', () => {
    const makeTempDir = trackTempDirs({ lifetime: 'test' });
    const runGate = (
      files: Record<string, string>,
      baseline: Record<string, Record<string, number>>,
    ) => {
      const root = makeTempDir('component-style-gate-');
      execFileSync('git', ['init', '-q'], { cwd: root, windowsHide: true });
      const write = (file: string, content: string) => {
        mkdirSync(dirname(join(root, file)), { recursive: true });
        writeFileSync(join(root, file), content);
      };
      for (const [file, content] of Object.entries(files)) write(file, content);
      write(
        'scripts/component-style-hygiene-baseline.json',
        `${JSON.stringify({ version: 1, files: baseline }, null, 2)}\n`,
      );
      return spawnSyncBounded(process.execPath, [GATE], {
        cwd: root,
        encoding: 'utf8',
        windowsHide: true,
      });
    };
    const alert = (label: string) =>
      `export const View = () => <p role="alert">${label} unavailable. <Button onClick={retry}>Retry</Button></p>;\n`;
    const inherited = {
      'src-ui/src/Inherited.tsx': {
        'alert-with-action:p': 2,
        'literal-alert:p': 2,
      },
    };

    it('rejects a new alert-with-action in a pane package and names it', () => {
      const result = runGate(
        {
          'src-ui/src/Inherited.tsx': alert('Old') + alert('Older'),
          'packages/board-pane/src/NewPane.tsx': alert('Board'),
        },
        inherited,
      );
      expect(result.error).toBeUndefined();
      expect(result.status).toBe(1);
      expect(result.stderr).toContain(
        'packages/board-pane/src/NewPane.tsx: alert-with-action:p (+1)',
      );
      expect(result.stderr).toContain(
        'use ErrorState with an action (variant="compact" inline)',
      );
      expect(result.stderr).toContain('baseline it with a reason in the PR');
      expect(result.stderr).not.toContain('NoticeAction');
      expect(result.stderr).not.toContain('Inherited.tsx');
    });

    it('accepts the inherited baseline and any shrink of it, including a removed file', () => {
      const unchanged = runGate(
        { 'src-ui/src/Inherited.tsx': alert('Old') + alert('Older') },
        inherited,
      );
      expect(unchanged.status, unchanged.stderr).toBe(0);
      expect(unchanged.stdout).toContain('0 new');
      const shrunk = runGate(
        {
          'src-ui/src/Inherited.tsx': alert('Old'),
          'src-ui/src/Clean.tsx': 'export const Clean = () => null;\n',
        },
        {
          ...inherited,
          'packages/basis-pane/src/Fixed.tsx': {
            'alert-with-action:p': 1,
            'literal-alert:p': 1,
          },
        },
      );
      expect(shrunk.status, shrunk.stderr).toBe(0);
    });
  });
});
