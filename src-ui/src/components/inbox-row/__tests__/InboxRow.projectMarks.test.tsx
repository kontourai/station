// @vitest-environment jsdom

import type { OrchestrationSessionSummary } from '@kontourai/station-sdk';
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import type { HomeWorkItem } from '../../../views/home/home-view-model';
import { buildHomeWorkItems } from '../../../views/home/home-view-model';
import { buildWorkFacts } from '../../../views/home/work-facts';
import { InboxRow } from '../../chat-dock/ChatDockInboxRows';
import { rowProjectMarks } from '../row-project-marks';

// #4695: a Session row reads its plan; these rows report none.
vi.mock('@kontourai/station-sdk', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@kontourai/station-sdk')>()),
  useOrchestrationSessionActivityQuery: () => ({ data: undefined }),
}));

const AT = '2026-08-24T12:00:00.000Z';

const summary = {
  provider: 'bedrock',
  threadId: 'accent-row',
  status: 'ready',
  controlMode: 'station-owned',
  answerability: { answerable: true },
  createdAt: AT,
  updatedAt: AT,
  isLoaded: true,
  isPersisted: true,
  eventCount: 2,
  lifecycleState: 'completed',
  hasActiveTurn: false,
  projectSlug: 'station',
} satisfies OrchestrationSessionSummary as OrchestrationSessionSummary;

/** The row's project mark (icon or colour swatch), if it draws one. */
function markFor(
  task: HomeWorkItem,
  icons: ReadonlyMap<string, string> = new Map(),
): HTMLElement | null {
  const sessions = [summary];
  const items = buildHomeWorkItems({ chats: {}, agents: [], sessions });
  const { container } = render(
    <ul>
      <li>
        <InboxRow
          item={task}
          now={Date.parse(AT)}
          facts={buildWorkFacts({ items, sessions }).get(task.id)}
          isCurrent={false}
          isSnoozed={false}
          chrome="hover"
          onActivate={() => {}}
          {...rowProjectMarks(
            task,
            new Map([['station', 'var(--accent-orange)']]),
            icons,
          )}
        />
      </li>
    </ul>,
  );
  return container.querySelector<HTMLElement>('.inbox-row__project-accent');
}

describe("Rows take a project's colour and icon only for this Station's projects", () => {
  afterEach(cleanup);

  const icons = new Map([['station', '🚀']]);
  const [local] = buildHomeWorkItems({
    chats: {},
    agents: [],
    sessions: [summary],
  });
  // The same thread, read from a peer Station: built by the real writer so
  // the remote item has exactly the shape Home renders.
  const remote = buildHomeWorkItems({
    chats: {},
    agents: [],
    sessions: [],
    remoteEnvironments: [
      {
        environmentId: 'peer-1',
        environmentName: 'Peer Station',
        sessions: [summary],
      },
    ],
  }).find((item) => item.environmentId === 'peer-1');

  test('a local row whose project is known wears its colour', () => {
    expect(local.projectSlug).toBe('station');
    const mark = markFor(local);
    expect(mark?.dataset.projectIcon).toBe('dot');
  });

  test('a local row whose project has an icon wears the icon', () => {
    const mark = markFor(local, icons);
    expect(mark).not.toBeNull();
    expect(mark?.classList.contains('project-icon--icon')).toBe(true);
    expect(mark?.textContent).toContain('🚀');
  });

  test("a remote row with the same slug uses neutral initials, never this Station's colour or icon", () => {
    expect(remote).toBeDefined();
    expect(remote?.projectSlug).toBe('station');
    expect(remote?.environmentId).toBe('peer-1');
    const mark = markFor(remote as HomeWorkItem, icons);
    expect(mark).not.toBeNull();
    expect(mark?.classList.contains('project-icon--initials')).toBe(true);
    expect(mark?.textContent).toBe('ST');
    expect(mark?.textContent).not.toContain('🚀');
    expect(mark?.dataset.projectIcon).toBeUndefined();
    expect(mark?.style.backgroundColor).toBe('');
  });
});
