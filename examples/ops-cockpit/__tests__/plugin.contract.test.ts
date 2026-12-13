import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { preProcessFile } from 'typescript-api';
import { expect, test } from 'vitest';
import {
  assertInstallablePluginLayoutDeclaration,
  resolveLayoutReadDeclaration,
} from '../../../src-server/services/layouts/layout-presentation-declaration';
import { readPluginManifestFileSync } from '../../../src-server/services/plugins/plugin-manifest-loader';
import { components } from '../src/index';

const packageDir = fileURLToPath(new URL('../', import.meta.url));

test('the reference manifest and layout pass Station admission and Chat ownership tracks the grant', () => {
  const manifest = readPluginManifestFileSync(join(packageDir, 'plugin.json'));
  if (!manifest.layout) throw new Error('Missing Ops Cockpit layout');
  const definition = JSON.parse(
    readFileSync(join(packageDir, manifest.layout.source), 'utf8'),
  );
  const declaration = assertInstallablePluginLayoutDeclaration(definition, {
    name: manifest.name,
    layoutSlug: manifest.layout.slug,
    requestedPermissions: manifest.permissions ?? [],
  });
  for (const tab of definition.tabs)
    expect(components).toHaveProperty(tab.component);
  const resolve = (granted: boolean, installed: boolean) =>
    resolveLayoutReadDeclaration(
      {
        config: { plugin: manifest.name },
        catalogContribution: {
          provenance: { origin: 'plugin', pluginId: manifest.name },
        },
      },
      {
        withheld: false,
        sources: {
          pluginDeclaration: () => (installed ? declaration : null),
          pluginHoldsPermission: () => granted,
        },
      },
    );
  expect(resolve(true, true)).toEqual({
    primary: 'chat',
    presentation: 'stack',
    drillIns: ['pane:plugin%3Aops-cockpit:ops-cockpit:work'],
  });
  expect(resolve(false, true)).not.toHaveProperty('primary');
  expect(resolve(true, false)).toEqual({ presentation: 'tabs' });
});

test('every shipped module imports only local code, React and public Station packages', () => {
  const sourceDir = join(packageDir, 'src');
  const sourceFiles = readdirSync(sourceDir, {
    recursive: true,
    encoding: 'utf8',
  }).filter((file) => /\.[cm]?[jt]sx?$/.test(file));
  expect(sourceFiles).toContain('index.tsx');
  for (const file of sourceFiles) {
    const { importedFiles, referencedFiles } = preProcessFile(
      readFileSync(join(sourceDir, file), 'utf8'),
      true,
      true,
    );
    for (const { fileName } of [...importedFiles, ...referencedFiles]) {
      expect(fileName, `${file} imports ${fileName}`).toMatch(
        /^(?:\.\/(?!.*(?:\.\.|src-ui))[^/].*|react(?:\/[^/]+)?|@kontourai\/station-sdk(?:\/client)?|@kontourai\/station-contracts\/[\w-]+)$/,
      );
    }
  }
});
