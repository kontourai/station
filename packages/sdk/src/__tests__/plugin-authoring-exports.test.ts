import { createRequire } from 'node:module';
import * as sdk from '@kontourai/station-sdk';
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

  const resolve = createRequire(import.meta.url).resolve;
  expect(() =>
    resolve('@kontourai/station-sdk/src/query-domains/developerRuntime.ts'),
  ).toThrow(expect.objectContaining({ code: 'ERR_PACKAGE_PATH_NOT_EXPORTED' }));
});
