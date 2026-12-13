import { resolve } from 'node:path';
import type { Plugin } from 'esbuild';

export const workspaceConnectSource: Plugin = {
  name: 'workspace-connect-source',
  setup(builder) {
    builder.onResolve({ filter: /^@kontourai\/station-connect$/ }, () => ({
      path: resolve(import.meta.dirname, '../../packages/connect/src/index.ts'),
    }));
  },
};
