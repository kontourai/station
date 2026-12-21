import { describe, expect, test } from 'vitest';
import {
  type DockChromeActions,
  type DockChromeState,
  dockChromeActions,
  dockSizeLabel,
} from '../dockChromeActions';

type Showing = DockChromeState['showing'];
type Row = [
  name: string,
  state: Partial<DockChromeState> & Pick<DockChromeState, 'dock' | 'showing'>,
  order: DockChromeActions['order'],
  size?: DockChromeActions['size'],
];

const state = (row: Row[1]): DockChromeState => ({
  maximized: false,
  canMaximize: true,
  phone: true,
  menuHasRows: true,
  ...row,
});

const SHOWING: Showing[] = ['chat', 'inbox', 'start', 'none'];

describe('what a dock bar offers', () => {
  // The rule as agreed, one row each, on a phone: what is drawn, left to
  // right, ending at the corner a thumb rests on.
  test.each<Row>([
    [
      'collapsed with nothing selected: New chat, Expand',
      { dock: 'collapsed', showing: 'none' },
      ['newChat', 'size'],
      'expand',
    ],
    [
      'collapsed on the inbox: New chat, Expand',
      { dock: 'collapsed', showing: 'inbox' },
      ['newChat', 'size'],
      'expand',
    ],
    [
      'collapsed on a chat: New chat, Expand',
      { dock: 'collapsed', showing: 'chat' },
      ['newChat', 'size'],
      'expand',
    ],
    [
      'open at half on a chat: menu, New chat, Full screen',
      { dock: 'open', showing: 'chat' },
      ['menu', 'newChat', 'size'],
      'maximize',
    ],
    [
      'open at full on a chat: menu, New chat, Restore',
      { dock: 'open', showing: 'chat', maximized: true },
      ['menu', 'newChat', 'size'],
      'restore',
    ],
    [
      'open on the inbox list: the size control beside the list’s own menu',
      { dock: 'open', showing: 'inbox', maximized: true },
      ['size'],
      'restore',
    ],
    [
      'open on the start composer: menu, Restore',
      { dock: 'open', showing: 'start', maximized: true },
      ['menu', 'size'],
      'restore',
    ],
    [
      'open on the start composer with nothing to list: Restore alone',
      { dock: 'open', showing: 'start', maximized: true, menuHasRows: false },
      ['size'],
      'restore',
    ],
    [
      'open with no chat selected: menu, New chat, Full screen',
      { dock: 'open', showing: 'none' },
      ['menu', 'newChat', 'size'],
      'maximize',
    ],
    [
      'open with no chat selected and nothing to list: New chat, Full screen',
      { dock: 'open', showing: 'none', menuHasRows: false },
      ['newChat', 'size'],
      'maximize',
    ],
    [
      'a pane with no dock to size has no size control',
      { dock: 'open', showing: 'chat', canMaximize: false },
      ['menu', 'newChat'],
      null,
    ],
    [
      'a collapsed pane that cannot be sized still offers New chat',
      { dock: 'collapsed', showing: 'chat', canMaximize: false },
      ['newChat'],
      null,
    ],
  ])('%s', (_name, row, order, size) => {
    const bar = dockChromeActions(state(row));
    expect(bar.order).toEqual(order);
    expect(bar.size).toBe(size);
    // `order` lists exactly what is offered, so a bar that draws from it
    // cannot draw a control the rule withheld.
    expect({
      menu: bar.menu,
      newChat: bar.newChat,
      size: bar.size !== null,
    }).toEqual({
      menu: order.includes('menu'),
      newChat: order.includes('newChat'),
      size: order.includes('size'),
    });
  });

  // A computer's bar: reading order, and its menu while collapsed.
  test.each<Row>([
    [
      'a chat: New chat, Full screen, menu',
      { dock: 'open', showing: 'chat', phone: false },
      ['newChat', 'size', 'menu'],
    ],
    [
      'a chat with the inbox column beside it leaves New chat to the column',
      { dock: 'open', showing: 'chat', phone: false, inboxBeside: true },
      ['size', 'menu'],
    ],
    [
      'a collapsed bar keeps its menu',
      { dock: 'collapsed', showing: 'chat', phone: false },
      ['newChat', 'size', 'menu'],
    ],
    [
      'the start composer keeps its menu',
      { dock: 'open', showing: 'start', phone: false },
      ['size', 'menu'],
    ],
    [
      'the start composer with nothing to list has no menu',
      { dock: 'open', showing: 'start', phone: false, menuHasRows: false },
      ['size'],
    ],
    [
      'no chat and nothing to list: New chat and the size control',
      { dock: 'open', showing: 'none', phone: false, menuHasRows: false },
      ['newChat', 'size'],
    ],
    [
      'a narrow dock on the inbox list has no menu',
      { dock: 'open', showing: 'inbox', phone: false },
      ['size'],
    ],
  ])('on a computer, %s', (_name, row, order) => {
    expect(dockChromeActions(state(row)).order).toEqual(order);
  });

  test('a menu with no row is never offered, on any bar in any state', () => {
    for (const phone of [true, false])
      for (const dock of ['open', 'collapsed'] as const)
        for (const showing of SHOWING) {
          const bar = dockChromeActions(
            state({ dock, showing, phone, menuHasRows: false }),
          );
          expect(bar.menu, `${phone} ${dock} ${showing}`).toBe(false);
          expect(bar.order, `${phone} ${dock} ${showing}`).not.toContain(
            'menu',
          );
        }
  });

  test('an open phone bar offers its menu in every state but the inbox list, which has its own', () => {
    const menu = (showing: Showing) =>
      dockChromeActions(state({ dock: 'open', showing })).menu;
    expect(SHOWING.filter(menu)).toEqual(['chat', 'start', 'none']);
  });

  test('on a phone the corner is the size control in every state, with New chat beside it', () => {
    for (const dock of ['open', 'collapsed'] as const)
      for (const showing of SHOWING)
        for (const menuHasRows of [true, false]) {
          const { order, newChat } = dockChromeActions(
            state({ dock, showing, menuHasRows }),
          );
          const label = `${dock} ${showing} ${menuHasRows}`;
          expect(order.at(-1), label).toBe('size');
          // Nothing ever stands between New chat and the corner, and the menu
          // only ever joins on the far side, so neither moves.
          if (newChat) expect(order.at(-2), label).toBe('newChat');
          expect(order.indexOf('menu'), label).toBeLessThanOrEqual(0);
        }
  });

  test('the size control has one pair of names', () => {
    expect(dockSizeLabel('expand')).toBe('Full screen chat');
    expect(dockSizeLabel('maximize')).toBe('Full screen chat');
    expect(dockSizeLabel('restore')).toBe('Restore chat size');
  });
});
