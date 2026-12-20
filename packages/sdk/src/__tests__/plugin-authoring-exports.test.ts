import { createRequire } from 'node:module';
import * as sdk from '@kontourai/station-sdk';
import * as client from '@kontourai/station-sdk/client';
import { useCodingFileMentionCandidatesQuery } from '@kontourai/station-sdk/coding-file-mentions-query';
import { useServerLogsQuery } from '@kontourai/station-sdk/developer-runtime';
import { createWorkspacePaneCatalog } from '@kontourai/station-sdk/workspace-pane';
import { expect, test } from 'vitest';

test('plugin authoring entry points expose host and pane contracts', () => {
  expect(typeof sdk.useHost).toBe('function');
  expect(typeof sdk.useLaunchChat).toBe('function');
  expect(typeof createWorkspacePaneCatalog).toBe('function');
  expect(typeof sdk.useWorkLanes).toBe('function');
  expect(typeof sdk.useStandingAgentInventory).toBe('function');
});

test('app query subpaths retain compatibility without exposing app internals on the plugin barrel', () => {
  expect(useCodingFileMentionCandidatesQuery).toBe(
    sdk.useCodingFileMentionCandidatesQuery,
  );
  expect(typeof useServerLogsQuery).toBe('function');
  expect(sdk).not.toHaveProperty('useServerLogsQuery');
  expect(client).not.toHaveProperty('useServerLogsQuery');

  const resolve = createRequire(import.meta.url).resolve;
  for (const privateModule of ['developerRuntime', 'chatRuntimeCoding']) {
    expect(() =>
      resolve(`@kontourai/station-sdk/src/query-domains/${privateModule}.ts`),
    ).toThrow(
      expect.objectContaining({ code: 'ERR_PACKAGE_PATH_NOT_EXPORTED' }),
    );
  }
});
