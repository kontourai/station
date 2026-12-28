import { existsSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { glob } from 'glob';
import { describe, expect, it } from 'vitest';

/**
 * #6215: AnchoredMenu is the one owner of anchored popups. The RowMenu and
 * SidebarPopover aliases were deleted and the header notification tray moved
 * off its own portal; this keeps both from coming back under another caller.
 */

const UI_SRC = join(__dirname, '..');
const RETIRED = [
  'components/notifications/RowMenu.tsx',
  'components/project-sidebar/SidebarPopover.tsx',
];
// A module specifier (import, dynamic import, vi.mock) that names either alias.
const RETIRED_SPECIFIER = /['"`][^'"`\n]*\/(?:RowMenu|SidebarPopover)['"`]/;

describe('AnchoredMenu owns anchored popups', () => {
  it('has no RowMenu or SidebarPopover alias module', () => {
    for (const path of RETIRED) {
      expect(existsSync(join(UI_SRC, path)), path).toBe(false);
    }
  });

  it('has no source or test that imports either alias', () => {
    expect(RETIRED_SPECIFIER.test("import { RowMenu } from './RowMenu';")).toBe(
      true,
    );
    expect(
      RETIRED_SPECIFIER.test("vi.mock('../project-sidebar/SidebarPopover')"),
    ).toBe(true);
    expect(
      RETIRED_SPECIFIER.test("import './notifications/RowMenu.css';"),
    ).toBe(false);
    const files = glob.sync('**/*.{ts,tsx}', {
      cwd: UI_SRC,
      ignore: ['**/node_modules/**'],
    });
    expect(files.length).toBeGreaterThan(100);
    const offenders = files.filter(
      (file) =>
        file !== relative(UI_SRC, __filename) &&
        RETIRED_SPECIFIER.test(readFileSync(join(UI_SRC, file), 'utf8')),
    );
    expect(offenders).toEqual([]);
  });

  it('renders the notification tray through AnchoredMenu, not its own portal', () => {
    const source = readFileSync(
      join(UI_SRC, 'components/notifications/NotificationHistory.tsx'),
      'utf8',
    );
    expect(source).not.toMatch(/\bcreatePortal\b/);
    expect(source).toMatch(/<AnchoredMenu\b/);
  });
});
