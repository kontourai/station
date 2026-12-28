/** @vitest-environment jsdom */

/** A Task output's right-click menu, on the real row with a made-up output. */
import type { TaskOutputRecord } from '@kontourai/station-contracts';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { rightClickItems } from '../../../__tests__/helpers/overflow-menu';

vi.mock('../../../hooks/useSurfaceVisibilityFlags', () => ({
  useSurfaceVisibilityFlags: () => new Set(['task-review']),
}));
vi.mock('../../../contexts/NavigationContext', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useNavigationActions: () => ({ updateParams: vi.fn() }),
}));
vi.mock('../../../contexts/ApiBaseContext', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useHostRequestAuthorityScope: () => undefined,
}));
vi.mock('../../../hooks/useUnsavedGuard', () => ({
  useUnsavedGuard: () => ({
    guard: (run: () => void) => run(),
    DiscardModal: () => null,
  }),
}));

import { TaskOutputRow } from '../TaskOutputsSection';

afterEach(cleanup);

const output: TaskOutputRecord = {
  schemaVersion: 1,
  id: 'output-1',
  taskId: 'tides',
  projectId: 'harbour',
  title: 'January tide table',
  createdAt: '2026-12-20T09:00:00.000Z',
  source: { kind: 'workspace-file', relativePath: 'tides/january.csv' },
  materialization: {
    kind: 'snapshot',
    contentAvailable: true,
    mediaType: 'text/csv',
    byteLength: 2048,
    digest: 'sha256:0',
    fileName: 'january.csv',
  },
};

test('a right-click on an output starts with View and ends with Delete', async () => {
  const onDelete = vi.fn();
  render(
    <ul>
      <TaskOutputRow
        taskId="tides"
        taskCreatedAt="2026-12-19T09:00:00.000Z"
        output={output}
        onDelete={onDelete}
      />
    </ul>,
  );
  expect(await rightClickItems(screen.getByText('January tide table'))).toEqual(
    [
      { name: 'View', danger: false },
      { name: 'Comment in Review', danger: false },
      { name: 'Delete output January tide table', danger: true },
    ],
  );
  screen.getByRole('menuitem', { name: /^Delete/ }).click();
  expect(onDelete).toHaveBeenCalledTimes(1);
});
