import { resolve } from 'node:path';
import { stageBundledRegistry } from './lib/bundled-registry.mjs';
import { stageDesktopNodeRuntime } from './lib/desktop-node-runtime.mjs';
import {
  finalizeWindowsDesktopResourcePaths,
  stageDesktopServerBundle,
  stageDesktopServerRuntime,
  WINDOWS_DESKTOP_RUNTIME_RESOURCE_DIR,
} from './lib/desktop-server-runtime.mjs';
import { stageOptionalPluginPackages } from './lib/optional-plugin-packages.mjs';

import { stageWindowsRuntimeInstaller } from './lib/windows-runtime-installer.mjs';

const projectRoot = process.cwd();
const outputRoot = stageDesktopServerRuntime({
  projectRoot,
  ...(process.platform === 'win32'
    ? {
        windowsWixResourceRoot: resolve(
          projectRoot,
          WINDOWS_DESKTOP_RUNTIME_RESOURCE_DIR,
        ),
      }
    : {}),
});
stageBundledRegistry({ projectRoot, outputRoot });
await stageOptionalPluginPackages({ projectRoot, outputRoot });
stageDesktopServerBundle(projectRoot, outputRoot);
await stageDesktopNodeRuntime(projectRoot, outputRoot);
if (process.platform === 'win32') {
  const { maxInstallRootLength } = finalizeWindowsDesktopResourcePaths({
    projectRoot,
  });
  if (process.env.STATION_WINDOWS_BUNDLE_VERSION) {
    await stageWindowsRuntimeInstaller(
      projectRoot,
      outputRoot,
      resolve(projectRoot, WINDOWS_DESKTOP_RUNTIME_RESOURCE_DIR),
    );
  }
  console.log(
    `Windows installer supports installation roots up to ${maxInstallRootLength} characters`,
  );
}
console.log(`Staged desktop server runtime dependencies in ${outputRoot}`);
