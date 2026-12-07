import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import ts from 'typescript-api';
import { describe, expect, test } from 'vitest';

/**
 * A dialog names itself with its title. An eyebrow above it either restates
 * that title in capitals ("ACTIVE WORK" over "Changed files") or names a
 * category nobody asked for, so the eyebrow is for a child page that names its
 * parent, never for a dialog.
 *
 * The files below still pass one and are not this change's to edit: the
 * connections hub belongs to the delivery program, and the device reproduction
 * picker's line is a description ("Includes a screenshot and app logs"), which
 * has no other slot yet. The list only shrinks: add no file to it.
 *
 * A child page's section eyebrow (`PageSection`, a page spec) is allowed: the
 * ratchet looks only at the attributes of a dialog's own JSX tag.
 */
const SRC = resolve(import.meta.dirname, '..');
const DIALOG_TAGS = new Set(['Dialog', 'ConfirmModal', 'TaskPicker']);
const STILL_PASSING = new Set([
  'views/connections-hub/AddMachineModal.tsx',
  'views/connections-hub/BrowserRelayEnrollmentDialog.tsx',
  'views/connections-hub/BrowserRelayRoutes.tsx',
  'views/connections-hub/RelayOperatorPanel.tsx',
  'views/connections-hub/RelayRouteProfileDialog.tsx',
  'views/connections-hub/SshComputerCreatorDialog.tsx',
  // The shared Task picker only forwards the prop its one remaining caller sets.
  'components/chat/TaskPicker.tsx',
  'workspace-panes/device/DeviceReproductionPicker.tsx',
]);

/**
 * Whether a dialog tag's own JSX attributes set an eyebrow. The source is read
 * as a syntax tree, so the opening tag's real attributes are what is checked:
 * legal whitespace around `=` still counts, and the word inside a string, a
 * comment, a nested component's props or another prop's value does not.
 */
function passesDialogEyebrow(text: string): boolean {
  const source = ts.createSourceFile(
    'dialog.tsx',
    text,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  );
  let found = false;
  const visit = (node: ts.Node) => {
    if (found) return;
    if (
      (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) &&
      DIALOG_TAGS.has(node.tagName.getText(source)) &&
      node.attributes.properties.some(
        (attribute) =>
          ts.isJsxAttribute(attribute) &&
          attribute.name.getText(source) === 'eyebrow',
      )
    ) {
      found = true;
      return;
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

function sourceFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      return entry.name === '__tests__' || entry.name === 'node_modules'
        ? []
        : sourceFiles(path);
    }
    return /\.(tsx|css)$/.test(entry.name) ? [path] : [];
  });
}

describe('the dialog eyebrow matcher', () => {
  test('catches an eyebrow written on its own line of the tag', () => {
    expect(
      passesDialogEyebrow(
        '<Dialog\n  title="Run output"\n  eyebrow="Automations"\n  onClose={close}\n>x</Dialog>',
      ),
    ).toBe(true);
  });

  test('catches an eyebrow written inline on the tag line', () => {
    expect(
      passesDialogEyebrow(
        '<Dialog eyebrow="Active work" title="Files">x</Dialog>',
      ),
    ).toBe(true);
    expect(
      passesDialogEyebrow('<ConfirmModal title="Delete" eyebrow={label} />'),
    ).toBe(true);
  });

  test('catches an eyebrow after a prop whose value holds an arrow function', () => {
    expect(
      passesDialogEyebrow(
        '<Dialog onClose={() => setOpen(false)} eyebrow="x" title="y">z</Dialog>',
      ),
    ).toBe(true);
  });

  test('allows a child page eyebrow', () => {
    expect(
      passesDialogEyebrow(
        '<PageSection id="usage" eyebrow="Index health" title="Usage">x</PageSection>',
      ),
    ).toBe(false);
    expect(
      passesDialogEyebrow('<PageFrame spec={{ eyebrow: "Schedule" }} />'),
    ).toBe(false);
  });

  test('does not read an eyebrow from another component inside a dialog', () => {
    expect(
      passesDialogEyebrow(
        '<Dialog title="Share"><PageSection eyebrow="Link" /></Dialog>',
      ),
    ).toBe(false);
  });

  test('does not read an eyebrow inside a prop value or a string', () => {
    expect(
      passesDialogEyebrow(
        '<Dialog title="eyebrow=nothing" footer={<Hint eyebrow="x" />}>z</Dialog>',
      ),
    ).toBe(false);
  });

  test('catches an eyebrow with whitespace or a line break before the equals sign', () => {
    expect(
      passesDialogEyebrow(
        '<Dialog eyebrow ="Active work" title="Files">x</Dialog>',
      ),
    ).toBe(true);
    expect(
      passesDialogEyebrow(
        '<Dialog\n  eyebrow\n  = "Active work"\n  title="Files"\n>x</Dialog>',
      ),
    ).toBe(true);
  });

  test('ignores the word inside a string, a comment or a JSX comment', () => {
    expect(
      passesDialogEyebrow(`const html = '<Dialog eyebrow="x" title="y">';`),
    ).toBe(false);
    expect(
      passesDialogEyebrow('// <Dialog eyebrow="x" title="y">\nconst a = 1;'),
    ).toBe(false);
    expect(
      passesDialogEyebrow(
        'const a = <div>{/* <Dialog eyebrow="x" title="y" /> */}<Dialog title="y">z</Dialog></div>;',
      ),
    ).toBe(false);
    expect(
      passesDialogEyebrow('const a = <Dialog title="y">eyebrow="x"</Dialog>;'),
    ).toBe(false);
  });

  test('a dialog with no eyebrow passes', () => {
    expect(passesDialogEyebrow('<Dialog title="Run output">z</Dialog>')).toBe(
      false,
    );
  });
});

describe('dialog eyebrows', () => {
  const files = sourceFiles(SRC).map((path) => ({
    path: relative(SRC, path).replaceAll('\\', '/'),
    text: readFileSync(path, 'utf8'),
  }));
  const passing = (path: string, text: string) =>
    path.endsWith('.tsx') &&
    text.includes('eyebrow') &&
    passesDialogEyebrow(text);

  test('no file outside the shrinking list passes an eyebrow attribute to a dialog', () => {
    const offenders = files
      .filter(({ path, text }) => passing(path, text))
      .map(({ path }) => path)
      .filter((path) => !STILL_PASSING.has(path));
    expect(
      offenders,
      'a dialog passes an eyebrow: it names itself with its title',
    ).toEqual([]);
  });

  test('every file on the list still passes one, so the list cannot go stale', () => {
    const stillPassing = new Set(
      files
        .filter(({ path, text }) => passing(path, text))
        .map(({ path }) => path),
    );
    expect(
      [...STILL_PASSING].filter((path) => !stillPassing.has(path)),
    ).toEqual([]);
  });

  test('the Active work sheet draws no eyebrow of its own', () => {
    const offenders = files
      .filter(({ text }) => text.includes('active-work-frame__eyebrow'))
      .map(({ path }) => path);
    expect(offenders).toEqual([]);
  });

  test('the Run output dialog is not titled with an em-dash join', () => {
    const jobDetail = files.find(
      ({ path }) => path === 'components/scheduler/JobDetail.tsx',
    );
    expect(jobDetail?.text).toBeTruthy();
    expect(jobDetail?.text).not.toMatch(/— Run output/);
  });
});
