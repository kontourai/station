import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { describe, expect, test } from 'vitest';

/**
 * A dialog names itself with its title. An eyebrow above it either restates
 * that title in capitals ("ACTIVE WORK" over "Changed files") or names a
 * category nobody asked for, so the eyebrow is for a child page that names its
 * parent, never for a dialog.
 *
 * The files below still pass one and are not this change's to edit: the
 * connections hub and the Knowledge views belong to the delivery program, and
 * the device reproduction picker's line is a description ("Includes a
 * screenshot and app logs"), which has no other slot yet. The list only
 * shrinks: add no file to it.
 */
const SRC = resolve(import.meta.dirname, '..');
const STILL_PASSING = new Set([
  'views/KnowledgeConnectionView.tsx',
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

describe('dialog eyebrows', () => {
  const files = sourceFiles(SRC).map((path) => ({
    path: relative(SRC, path).replaceAll('\\', '/'),
    text: readFileSync(path, 'utf8'),
  }));

  test('no file outside the shrinking list passes an eyebrow attribute to a dialog', () => {
    const offenders = files
      .filter(
        ({ path, text }) => path.endsWith('.tsx') && /^\s+eyebrow=/m.test(text),
      )
      .map(({ path }) => path)
      .filter((path) => !STILL_PASSING.has(path));
    expect(
      offenders,
      'a dialog passes an eyebrow: it names itself with its title',
    ).toEqual([]);
  });

  test('every file on the list still passes one, so the list cannot go stale', () => {
    const passing = new Set(
      files
        .filter(
          ({ path, text }) =>
            path.endsWith('.tsx') && /^\s+eyebrow=/m.test(text),
        )
        .map(({ path }) => path),
    );
    expect([...STILL_PASSING].filter((path) => !passing.has(path))).toEqual([]);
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
