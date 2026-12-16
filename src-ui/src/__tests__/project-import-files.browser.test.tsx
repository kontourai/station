import { resolve } from 'node:path';
import type { Plugin } from 'esbuild';
import { expect, test } from 'vitest';
import { resolveCssImports } from '../../../tests/helpers/css-cascade-fixture';
import { scrollBrowserFixture } from './scroll-browser-fixture';

/**
 * A partly imported receipt in project settings › Sources. Its files were a
 * bare `<ul>`: browser bullets, in the page's inherited 17px, with each chip
 * hung off the end of a line. They are rows now: no marker, the page's body
 * type, and the name and its chip on one centre line (the chip wraps under the
 * name on a phone).
 *
 * This mounts the real `ProjectDocumentImport` with its saved import and the
 * real stylesheets in Chromium. Only the SDK's three import hooks are stood
 * in for, so the receipt can be put in the state the person sees.
 */
const sdkStandIn: Plugin = {
  name: 'import-sdk-stand-in',
  setup(build) {
    build.onResolve({ filter: /^@kontourai\/station-sdk$/ }, (args) =>
      /ProjectDocumentImport/.test(args.importer)
        ? { path: 'sdk', namespace: 'import-sdk-stand-in' }
        : undefined,
    );
    build.onLoad({ filter: /.*/, namespace: 'import-sdk-stand-in' }, () => ({
      loader: 'js',
      contents: `
        export const useImportKnowledgeDocumentsMutation = () => ({ mutateAsync() {} });
        export const useResumeKnowledgeDocumentImportMutation = () => ({ mutateAsync() {} });
        export const useKnowledgeDocumentImportQuery = () => ({
          data: window.__receipt, isError: false, isFetching: false,
          isPlaceholderData: false, refetch() {},
        });`,
    }));
  },
};

const REQUEST = '22222222-2222-4222-8222-222222222222';
const REGISTRATION = '11111111-1111-4111-8111-111111111111';
const fixture = `
  import React from 'react';
  import {createRoot} from 'react-dom/client';
  import {ProjectDocumentImport} from './src-ui/src/views/project-settings/ProjectDocumentImport';
  const authority = {apiBase: 'http://station.test', authorityKey: 'person-a'};
  const root = {
    id: 'root:research', scope: {kind: 'project', projectSlug: 'research'},
    projectId: 'project-research', registrationId: '${REGISTRATION}',
    adapterId: 'kit-default-store', storeRoot: '/store', displayName: 'Research',
    createdAt: '2026-10-22T00:00:00Z',
  };
  const doc = (name, phase, n) => ({
    filename: name, bytes: 10, sha256: 'a'.repeat(64), recordId: 'doc-' + n,
    phase, originalAvailable: true,
  });
  window.__receipt = {
    requestId: '${REQUEST}', rootId: root.id, registrationId: root.registrationId,
    phase: 'partial',
    documents: [
      doc('research-notes-from-the-planning-offsite-final-v2.md', 'imported', 0),
      doc('architecture.md', 'uncertain', 1),
      doc('plain.md', 'partial', 2),
    ],
  };
  createRoot(document.getElementById('root')).render(
    <ProjectDocumentImport projectId={root.projectId} roots={[root]} authority={authority} canManage />,
  );
`;

const measure = `(() => {
  const list = document.querySelector('.project-sources__import-files');
  const style = getComputedStyle(list);
  const rows = [...list.querySelectorAll('li')].map((li) => {
    const name = document.createRange();
    const text = [...li.childNodes].find((n) => n.nodeType === 3 && n.textContent.trim());
    name.selectNodeContents(text);
    const nameBox = name.getBoundingClientRect();
    const chip = li.querySelector('.write-outcome');
    const chipBox = chip?.getBoundingClientRect();
    const li0 = li.getBoundingClientRect();
    return {
      text: text.textContent.trim(),
      liStyle: getComputedStyle(li).listStyleType,
      fontSize: getComputedStyle(li).fontSize,
      nameMid: (nameBox.top + nameBox.bottom) / 2,
      nameBottom: nameBox.bottom,
      chipMid: chipBox ? (chipBox.top + chipBox.bottom) / 2 : null,
      chipTop: chipBox ? chipBox.top : null,
      chipRight: chipBox ? chipBox.right : null,
      liRight: li0.right,
    };
  });
  return {
    listStyle: style.listStyleType,
    padding: style.paddingLeft,
    bodyFont: (() => {
      const probe = document.createElement('span');
      probe.style.fontSize = 'var(--st-body)';
      document.body.append(probe);
      const size = getComputedStyle(probe).fontSize;
      probe.remove();
      return size;
    })(),
    rows,
  };
})()`;

for (const [label, width, height] of [
  ['1440', 1440, 900],
  ['390', 390, 844],
] as const) {
  test(`${label}: the import's files are rows with no marker, in body type, the chip after the name`, async () => {
    const { page, browser, errors } = await scrollBrowserFixture(
      fixture,
      [sdkStandIn],
      {},
      async (target) => {
        await target.addInitScript(
          ([key, pointer]) => localStorage.setItem(key, pointer),
          [
            `station.document-import:${JSON.stringify(['http://station.test', 'person-a', 'project-research'])}`,
            JSON.stringify({
              requestId: REQUEST,
              rootId: 'root:research',
              registrationId: REGISTRATION,
              files: [
                { filename: 'research-notes.md', sha256: 'a'.repeat(64) },
              ],
            }),
          ] as const,
        );
      },
    );
    try {
      await page.addStyleTag({
        content: [
          'src-ui/src/index.css',
          'src-ui/src/views/project-settings/ProjectSourcesSection.css',
        ]
          .map((path) => resolveCssImports(resolve(path)))
          .join('\n'),
      });
      await page.setViewportSize({ width, height });
      await page.locator('.project-sources__import-files li').first().waitFor();
      const measured = (await page.evaluate(measure)) as {
        listStyle: string;
        padding: string;
        bodyFont: string;
        rows: Array<{
          text: string;
          fontSize: string;
          nameMid: number;
          nameBottom: number;
          chipMid: number | null;
          chipTop: number | null;
        }>;
      };

      // No browser bullets, no inset for them.
      expect(measured.listStyle).toBe('none');
      expect(measured.padding).toBe('0px');
      // The rows read in the section's body type, not the inherited size.
      for (const row of measured.rows)
        expect(row.fontSize).toBe(measured.bodyFont);

      // Two of the three files differ from the import's own phase and carry a
      // chip; the third (the same phase) carries none.
      const chipped = measured.rows.filter((row) => row.chipMid !== null);
      expect(chipped).toHaveLength(2);
      expect(measured.rows.filter((row) => row.chipMid === null)).toHaveLength(
        1,
      );
      for (const row of chipped) {
        if (width >= 1000) {
          // The chip is after the name on its centre line, within 1px.
          expect(
            Math.abs((row.chipMid ?? 0) - row.nameMid),
          ).toBeLessThanOrEqual(1);
        } else if (row.text.length > 30) {
          // A long name takes its line; the chip wraps under it.
          expect(row.chipTop ?? 0).toBeGreaterThanOrEqual(row.nameBottom - 1);
        }
      }
      const spill = await page.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth,
      );
      expect(spill).toBeLessThanOrEqual(0);
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  }, 240_000);
}
