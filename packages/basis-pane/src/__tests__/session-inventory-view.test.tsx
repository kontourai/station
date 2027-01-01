/** @vitest-environment jsdom */

import {
  type AnySessionInventoryProjection,
  SESSION_INVENTORY_V1_GROUP_IDS,
  SESSION_INVENTORY_V2_GROUP_IDS,
  type SessionInventoryProjection,
} from '@kontourai/station-contracts/session-inventory';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, test, vi } from 'vitest';
import { SessionInventory } from '../SessionInventory';
import { renderSessionInventoryDom } from '../session-inventory-dom';
import {
  buildSessionInventoryViewModel,
  mergeSessionInventoryGroupPages,
} from '../session-inventory-view';

const projection: SessionInventoryProjection = {
  version: 'station.session-inventory/v1',
  scope: { kind: 'whole-session', sessionId: 'session' },
  groups: [
    {
      id: 'inputs',
      owner: { owner: 'thread', id: 'inputs' },
      state: 'available',
      count: { kind: 'at-least', value: 2 },
      gaps: [],
      continuation: 'next',
      items: [
        {
          kind: 'thread-authored-input',
          key: 'input',
          owner: { owner: 'thread', id: 'input' },
          relations: ['observed-during'],
          sessionId: 'session',
          eventId: 'event',
          turnId: 'turn',
          inputKind: 'message',
          attachmentDescriptors: [],
        },
      ],
    },
    {
      id: 'outputs',
      owner: { owner: 'thread', id: 'outputs' },
      state: 'available',
      count: { kind: 'exact', value: 1 },
      gaps: [],
      items: [
        {
          kind: 'station-session-output',
          key: 'output',
          owner: { owner: 'thread', id: 'output' },
          relations: ['contributed-to'],
          output: {
            ref: { sessionId: 'session', eventId: 'event-output' },
            turnId: 'turn',
            toolCallId: 'call',
            declaredAt: '2026-08-27T00:00:00.000Z',
            label: '<script>\u202E'.repeat(80),
            descriptor: {
              kind: 'workspace-file',
              relativePath: 'very-long-name',
              digest: 'a'.repeat(64),
              length: 1,
            },
          },
        },
      ],
    },
    {
      id: 'sources',
      owner: { owner: 'surface', id: 'sources' },
      state: 'not-captured',
      items: [],
      gaps: [{ kind: 'not-captured' }],
    },
  ],
};

describe('Session inventory view model', () => {
  test('keeps first-seen rows and the last page metadata across partial and retried reads', () => {
    const { scope, version, groups } = projection;
    const inputs = groups[0]!;
    const first = inputs.items[0]!;
    if (first.kind !== 'thread-authored-input')
      throw new Error('Expected input');
    const second = { ...first, key: 'input-2', eventId: 'event-2' };
    const third = { ...first, key: 'input-3', eventId: 'event-3' };
    const partial = {
      scope,
      version,
      group: { ...inputs, items: [third], continuation: 'more' },
    };
    const retry = {
      ...partial,
      group: { ...partial.group, items: [{ ...third }] },
    };
    const last = {
      scope,
      version,
      group: {
        ...inputs,
        items: [second, { ...first }],
        count: { kind: 'exact' as const, value: 3 },
        continuation: undefined,
      },
    };
    const merged = mergeSessionInventoryGroupPages(
      projection,
      [partial, retry, last],
      scope,
    );
    const result = merged?.groups[0];
    expect(result).toEqual({ ...last.group, items: [first, third, second] });
    expect(result?.items[0]).toBe(first);
    expect(result?.items[1]).toBe(third);
    expect(merged?.groups[1]).toBe(groups[1]);
    expect(inputs.items).toEqual([first]);
    expect(partial.group.items).toEqual([third]);

    const conflict = {
      ...retry,
      group: { ...retry.group, items: [{ ...third, eventId: 'changed' }] },
    };
    expect(
      mergeSessionInventoryGroupPages(
        projection,
        [partial, last, conflict],
        scope,
      ),
    ).toBeUndefined();
  });

  test('renders hostile labels as inert text without links or images', () => {
    const root = document.createElement('section');
    renderSessionInventoryDom(
      root,
      buildSessionInventoryViewModel(
        projection,
        { scope: projection.scope, groupId: 'outputs' },
        'compact',
      ),
    );
    expect(root.textContent).toContain('<script>');
    expect(root.querySelectorAll('a,img,script')).toHaveLength(0);
  });
  test('has identical compact and full occurrence keys and exact count copy', () => {
    const selection = {
      scope: projection.scope,
      groupId: 'outputs' as const,
      itemKey: 'output',
    };
    const compact = buildSessionInventoryViewModel(
      projection,
      selection,
      'compact',
    );
    const full = buildSessionInventoryViewModel(projection, selection, 'full');
    expect(compact.groups.map((group) => [group.key, group.count])).toEqual(
      full.groups.map((group) => [group.key, group.count]),
    );
    expect(
      compact.groups.map((group) => group.items.map((item) => item.key)),
    ).toEqual(full.groups.map((group) => group.items.map((item) => item.key)));
    expect(full.groups.find((group) => group.id === 'inputs')?.count).toBe(
      '2+',
    );
    expect(full.groups.find((group) => group.id === 'outputs')?.count).toBe(
      '1',
    );
    expect(
      full.groups.find((group) => group.id === 'outputs')?.items[0]?.relation,
    ).toBe('Contributed to this answer');
  });

  test('repairs a vanished selected item to its own group heading, not a neighbor', () => {
    const model = buildSessionInventoryViewModel(projection, {
      scope: projection.scope,
      groupId: 'outputs',
      itemKey: 'gone',
    });
    expect(model.repairedSelection).toBe(true);
    expect(model.selection).toEqual({
      scope: projection.scope,
      groupId: 'outputs',
    });
  });

  test('repairs a stale scope to the projection scope', () => {
    const model = buildSessionInventoryViewModel(projection, {
      scope: { kind: 'current-answer', sessionId: 'session', turnId: 'other' },
      groupId: 'outputs',
    });
    expect(model.repairedSelection).toBe(true);
    expect(model.selection.scope).toEqual(projection.scope);
  });

  test('renders hostile owner labels as inert isolated text', () => {
    const model = buildSessionInventoryViewModel(projection, {
      scope: projection.scope,
      groupId: 'outputs',
      itemKey: 'output',
    });
    const view = render(<SessionInventory model={model} onSelect={() => {}} />);
    expect(screen.getByText(/<script>/).tagName).toBe('BDI');
    expect(screen.queryByRole('link')).toBeNull();
    expect(
      screen.getByRole('button', { name: /<script>/, pressed: true }),
    ).toBeTruthy();
    view.rerender(
      <SessionInventory
        model={buildSessionInventoryViewModel(projection, {
          scope: projection.scope,
          groupId: 'sources',
        })}
        onSelect={() => {}}
      />,
    );
    expect(screen.getByText('Not captured by this owner.')).toBeTruthy();
  });

  test('routes from direct at-a-glance facts without synthesizing a standing', () => {
    const onSelect = vi.fn();
    const model = buildSessionInventoryViewModel(projection, {
      scope: projection.scope,
      groupId: 'outputs',
    });
    render(<SessionInventory model={model} onSelect={onSelect} />);

    const overview = screen.getByRole('region', { name: 'At a glance' });
    expect(overview).toBeTruthy();
    expect(screen.queryByText(/confidence|trusted|verified/i)).toBeNull();
    const inputs = screen.getByRole('button', {
      name: /^Inputs 2\+ Available, at least 2 items$/,
    });
    fireEvent.click(inputs);
    expect(onSelect).toHaveBeenCalledWith({
      scope: projection.scope,
      groupId: 'inputs',
    });
    expect(
      screen.getByRole('button', {
        name: /^Sources — Not captured, count unavailable$/,
      }),
    ).toBeTruthy();
    expect(
      within(overview).queryByRole('button', { name: /Live now/i }),
    ).toBeNull();
  });

  test('keeps stable grouped navigation and exposes the narrow-layout selector', () => {
    const onSelect = vi.fn();
    const model = buildSessionInventoryViewModel(projection, {
      scope: projection.scope,
      groupId: 'outputs',
    });
    render(<SessionInventory model={model} onSelect={onSelect} />);

    for (const label of ['Foundation', 'Work', 'Results', 'Continuity']) {
      expect(screen.getByRole('region', { name: label })).toBeTruthy();
    }
    const selector = screen.getByLabelText('Group');
    expect(selector.tagName).toBe('SELECT');
    fireEvent.change(selector, { target: { value: 'sources' } });
    expect(onSelect).toHaveBeenCalledWith({
      scope: projection.scope,
      groupId: 'sources',
    });
    expect(selector.textContent).toContain('Inputs — at least 2 items');
    expect(selector.textContent).toContain('Sources — count unavailable');
  });

  test('keeps available owner gaps visible and derives an Attention cue', () => {
    const withGap = {
      ...projection,
      version: 'station.session-inventory/v2' as const,
      groups: projection.groups.map((group) =>
        group.id === 'outputs'
          ? { ...group, gaps: [{ kind: 'unavailable' as const }] }
          : group,
      ),
    };
    const model = buildSessionInventoryViewModel(
      withGap as AnySessionInventoryProjection,
      {
        scope: withGap.scope,
        groupId: 'attention',
      },
    );
    expect(model.groups.find((group) => group.id === 'outputs')?.gaps).toEqual([
      'This owner is unavailable.',
    ]);
    expect(
      model.groups.find((group) => group.id === 'attention')?.stateCopy,
    ).toBe('Some owner context needs attention.');
  });

  test('derives Attention from every typed owner gap independently of selection', () => {
    const withAllGaps = {
      ...projection,
      version: 'station.session-inventory/v2' as const,
      groups: projection.groups.map((group) =>
        group.id === 'inputs'
          ? { ...group, gaps: [{ kind: 'not-captured' as const }] }
          : group.id === 'outputs'
            ? { ...group, gaps: [{ kind: 'unsupported-version' as const }] }
            : group,
      ),
    };
    const model = buildSessionInventoryViewModel(
      withAllGaps as AnySessionInventoryProjection,
      {
        scope: withAllGaps.scope,
        groupId: 'outputs',
      },
    );
    expect(
      model.groups.find((group) => group.id === 'attention')?.gaps,
    ).toEqual(
      expect.arrayContaining([
        'Not captured by this owner.',
        'This owner does not provide this projection version.',
      ]),
    );
  });

  test('keeps v1 at its frozen empty groups without synthetic work items or Attention', () => {
    const empty = {
      version: 'station.session-inventory/v1' as const,
      scope: projection.scope,
      groups: SESSION_INVENTORY_V1_GROUP_IDS.map((id) => ({
        id,
        owner: { owner: 'station.inventory', id: 'v1' },
        state: 'empty' as const,
        count: { kind: 'exact' as const, value: 0 },
        items: [],
        gaps: [],
      })),
    } as SessionInventoryProjection;
    const model = buildSessionInventoryViewModel(empty, {
      scope: empty.scope,
      groupId: 'attention',
    });
    expect(model.groups.map((group) => group.id)).toEqual([
      'inputs',
      'execution',
      'decisions',
      'outputs',
      'verification-delivery',
      'sources',
      'kept',
      'attention',
      'resources',
      'live-now',
    ]);
    expect(model.groups.every((group) => group.count === '0')).toBe(true);
    expect(
      model.groups.find((group) => group.id === 'work-items'),
    ).toBeUndefined();
    expect(
      model.groups.find((group) => group.id === 'attention'),
    ).toMatchObject({
      gaps: [],
      stateCopy: 'No attention were recorded for this scope.',
    });
  });

  test('presents v2 work items from exact structured identity with current and kept context', () => {
    const workItem = {
      kind: 'station-session-work-item' as const,
      key: 'work-item:association-235',
      owner: { owner: 'station.session-work-items', id: 'v1' },
      relations: ['observed-during', 'produced-by'] as const,
      sessionId: 'session',
      conversationId: 'conversation',
      eventId: 'event',
      turnId: 'turn',
      toolCallId: 'call',
      provider: { id: 'github' as const, host: 'github.com' as const },
      workItemRef: 'github:kontourai/station#235' as const,
      repository: { owner: 'kontourai', name: 'station' },
      nativeId: '1234567890',
      associationIds: ['association-235'],
      observedAt: '2026-08-28T12:00:00.000Z',
    };
    const v2 = {
      version: 'station.session-inventory/v2' as const,
      scope: {
        kind: 'current-answer' as const,
        sessionId: 'session',
        turnId: 'turn',
      },
      basis: {} as never,
      basisBinding: {} as never,
      groups: SESSION_INVENTORY_V2_GROUP_IDS.map((id) =>
        id === 'work-items'
          ? {
              id,
              owner: { owner: 'station.session-work-items', id: 'v1' },
              state: 'available' as const,
              count: { kind: 'exact' as const, value: 1 },
              gaps: [{ kind: 'not-captured' as const }],
              items: [workItem],
            }
          : {
              id,
              owner: { owner: 'station.inventory', id: 'v2' },
              state: 'empty' as const,
              count: { kind: 'exact' as const, value: 0 },
              gaps: [],
              items: [],
            },
      ),
    } as AnySessionInventoryProjection;
    const model = buildSessionInventoryViewModel(v2, {
      scope: v2.scope,
      groupId: 'work-items',
      itemKey: workItem.key,
    });
    const group = model.groups.find(
      (candidate) => candidate.id === 'work-items',
    );
    expect(group?.label).toBe('Work items');
    expect(group?.count).toBe('1');
    expect(group?.items[0]).toMatchObject({
      label: 'kontourai/station#235',
      classification: 'current',
      actions: ['open-work-item'],
    });
    expect(group?.gaps).toContain('Not captured by this owner.');
    expect(
      model.groups.find((candidate) => candidate.id === 'attention')?.stateCopy,
    ).toBe('Some owner context needs attention.');
    const rendered = render(
      <SessionInventory model={model} onSelect={() => {}} />,
    );
    expect(
      within(screen.getByRole('region', { name: 'At a glance' })).getByRole(
        'button',
        { name: /^Work items 1 Available$/ },
      ),
    ).toBeTruthy();
    expect(
      screen.getByText('What you can access for this answer'),
    ).toBeTruthy();
    rendered.unmount();
    const withoutCount = buildSessionInventoryViewModel(
      {
        ...v2,
        groups: v2.groups.map((candidate) =>
          candidate.id === 'work-items'
            ? { ...candidate, count: undefined }
            : candidate,
        ),
      } as AnySessionInventoryProjection,
      { scope: v2.scope, groupId: 'work-items' },
    );
    render(<SessionInventory model={withoutCount} onSelect={() => {}} />);
    expect(
      within(screen.getByRole('region', { name: 'At a glance' })).getByRole(
        'button',
        { name: /^Work items — Available, count unavailable$/ },
      ),
    ).toBeTruthy();
    const root = document.createElement('section');
    const onAction = vi.fn();
    renderSessionInventoryDom(root, model, onAction);
    const open = Array.from(root.querySelectorAll('button')).find(
      (button) => button.textContent === 'Open work item',
    )!;
    open.click();
    expect(onAction).toHaveBeenCalledWith(
      'open-work-item',
      'https://github.com/kontourai/station/issues/235',
    );
    expect(root.querySelector('a')).toBeNull();

    const kept = buildSessionInventoryViewModel(
      {
        ...v2,
        scope: { kind: 'kept-in-task', sessionId: 'session', taskId: 'task' },
        groups: v2.groups.map((group) =>
          group.id === 'work-items'
            ? {
                ...group,
                items: [
                  {
                    ...workItem,
                    relations: [
                      'observed-during',
                      'produced-by',
                      'kept-in-task',
                    ],
                  },
                ],
              }
            : group,
        ),
      } as AnySessionInventoryProjection,
      {
        scope: { kind: 'kept-in-task', sessionId: 'session', taskId: 'task' },
        groupId: 'work-items',
      },
    );
    expect(
      kept.groups.find((group) => group.id === 'work-items')?.items[0]
        ?.classification,
    ).toBe('kept');

    const denied = buildSessionInventoryViewModel(
      {
        ...v2,
        groups: v2.groups.map((group) =>
          group.id === 'work-items'
            ? { ...group, items: [{ ...workItem, nativeId: '0' }] }
            : group,
        ),
      } as AnySessionInventoryProjection,
      { scope: v2.scope, groupId: 'work-items' },
    );
    expect(
      denied.groups.find((group) => group.id === 'work-items')?.items[0]
        ?.actions,
    ).toEqual([]);
  });

  test('uses occurrence-local headings and focuses only its repaired pane', () => {
    const first = buildSessionInventoryViewModel(projection, {
      scope: projection.scope,
      groupId: 'outputs',
      itemKey: 'gone',
    });
    const second = buildSessionInventoryViewModel(projection, {
      scope: projection.scope,
      groupId: 'sources',
    });
    render(
      <>
        <SessionInventory model={first} onSelect={() => {}} repairFocus />
        <SessionInventory model={second} onSelect={() => {}} />
      </>,
    );
    const headings = screen.getAllByRole('heading', { name: /Outputs/ });
    expect(headings).toHaveLength(1);
    expect(document.activeElement).toBe(headings[0]);
    expect(
      screen.getAllByRole('region', { name: 'Chat inventory' }),
    ).toHaveLength(2);
  });
});
