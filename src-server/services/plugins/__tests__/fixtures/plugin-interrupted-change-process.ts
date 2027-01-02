/** Disposable real installer that dies partway through a removal or update. */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { EventStore } from '../../../orchestration/event-store.js';
import { derivePluginConsentBasis } from '../../plugin-install-consent.js';
import {
  installPluginFromSource,
  uninstallInstalledPlugin,
} from '../../plugin-install-transaction.js';
import {
  localPluginDataScopes,
  localPluginInstallationState,
  localPluginMaterializations,
} from '../../plugin-installation-local.js';
import type { PluginInstallationHost } from '../../plugin-installation-service.js';
import { PluginInstallationService } from '../../plugin-installation-service.js';
import { readPluginManifestFile } from '../../plugin-manifest-loader.js';
import { readPluginGrantRevision } from '../../plugin-permissions.js';

const [home, source, change] = process.argv.slice(2) as [
  string,
  string,
  'removal' | 'update',
];
const pluginsDir = join(home, 'plugins');
const journal = new EventStore(
  join(home, 'events.sqlite'),
).createPackageMcpAdmissionJournal();
const deps = {
  projectHomeDir: home,
  pluginsDir,
  agentsDir: join(home, 'agents'),
  packageMcpJournal: journal,
  buildPlugin: async () => {},
  logger: { info() {}, warn() {}, debug() {}, error() {} } as any,
};
const install = async (host?: PluginInstallationHost) => {
  const manifest = await readPluginManifestFile(join(source, 'plugin.json'));
  const basis = derivePluginConsentBasis(source, manifest)!;
  await installPluginFromSource(
    source,
    [],
    { ...deps, ...(host ? { installationHost: host } : {}) },
    {
      consent: {
        kind: 'operator-decision',
        permissions: basis.required,
        contentDigest: basis.contentDigest,
        dependencies: basis.dependencies,
        grantRevision: readPluginGrantRevision(home, manifest.name),
      },
    },
  );
};
await install();
/** The plugin is fenced; its selection has not been rewritten yet. */
const dying: PluginInstallationHost = {
  reconcile: async () => ({ status: 'applied', pending: [] }),
  service: async () =>
    new PluginInstallationService(
      localPluginInstallationState(journal),
      {
        ...localPluginMaterializations(pluginsDir, source),
        async select() {
          writeFileSync(join(home, 'interrupted'), change);
          process.kill(process.pid, 'SIGKILL');
          await new Promise(() => {});
        },
      },
      localPluginDataScopes(pluginsDir),
    ),
};
if (change === 'removal')
  await uninstallInstalledPlugin('interrupted-fixture', {
    ...deps,
    installationHost: dying,
  });
else await install(dying);
