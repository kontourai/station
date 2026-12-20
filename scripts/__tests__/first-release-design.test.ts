import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const design = (name: string) => readFileSync(`docs/design/${name}`, 'utf8');
const areas = readdirSync('docs/design').filter(
  (name) => name.startsWith('first-release-') && name.endsWith('.md'),
);
const plan = readFileSync('docs/plans/first-release-ui.md', 'utf8');

function screens(name: string) {
  const section = design(name)
    .split(/^## Screens$/m)[1]
    ?.split(/^## /m)[0];
  if (!section) throw new Error(`Missing Screens in ${name}`);
  return section
    .split(/^### /m)
    .slice(1)
    .map((screen) => {
      const id = screen.match(/^`([^`]+)`/)?.[1];
      if (!id)
        throw new Error(
          `Missing screen ID in ${name}: ${screen.split('\n')[0]}`,
        );
      const changes = [...screen.matchAll(/^(\d+)\. /gm)].map((m) => m[1]);
      expect(changes.length, id).toBeGreaterThan(0);
      expect(new Set(changes).size, id).toBe(changes.length);
      return { id, changes };
    });
}

describe('first-release design', () => {
  it('indexes each area once with its actual screen and change counts', () => {
    const rows = [
      ...design('first-release.md').matchAll(
        /^\| \[.+?\]\((first-release-[^)]+\.md)\) \| (\d+) \| (\d+) \|$/gm,
      ),
    ];
    expect(areas.length).toBeGreaterThan(0);
    expect(rows.map((row) => row[1]).sort()).toEqual([...areas].sort());
    for (const [, name, count, total] of rows) {
      const entries = screens(name);
      expect(entries.length, name).toBeGreaterThan(0);
      expect.soft(entries.length, name).toBe(Number(count));
      expect
        .soft(entries.flatMap((entry) => entry.changes).length, name)
        .toBe(Number(total));
    }
  });

  it('assigns every numbered change to delivery or deferral and rejects unknown references', () => {
    const entries = areas.flatMap(screens);
    expect(new Set(entries.map((entry) => entry.id)).size).toBe(entries.length);
    const expected = new Set(
      entries.flatMap(({ id, changes }) => changes.map((n) => `${id}:${n}`)),
    );
    // A split change can have multiple owners. Read only the Delivers column
    // and the deferred table, so a passing mention cannot supply coverage.
    const assigned = new Set<string>();
    const deferred = new Set<string>();
    for (const row of plan.split('\n')) {
      if (!row.startsWith('|')) continue;
      const [, slice, , , delivers] = row.split('|').map((s) => s.trim());
      const later = slice.startsWith('`');
      if (!later && !/^\d+\.\d+[a-z]?$/.test(slice)) continue;
      const cell = later ? slice : delivers;
      if (!cell.startsWith('`')) continue;
      for (const item of cell.split(/; (?=`)/)) {
        const ref = item.match(/^`([^`]+)` (\d+(?:, \d+)*)(?: \(.*\))?$/);
        if (!ref) throw new Error(`Unrecognized plan reference: ${item}`);
        for (const n of ref[2].split(', '))
          (later ? deferred : assigned).add(`${ref[1]}:${n}`);
      }
    }
    expect
      .soft(
        [...expected].filter((key) => !assigned.has(key) && !deferred.has(key)),
        'Missing from plan',
      )
      .toEqual([]);
    expect
      .soft(
        [...assigned, ...deferred].filter((key) => !expected.has(key)),
        'Unknown design changes',
      )
      .toEqual([]);
    expect
      .soft(
        [...deferred].filter((key) => assigned.has(key)),
        'Both assigned and deferred',
      )
      .toEqual([]);
  });
});
