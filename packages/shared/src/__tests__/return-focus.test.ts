/**
 * @vitest-environment jsdom
 */

/**
 * station#1206 — the two implementation gaps in the #1187 focus fallback,
 * proven against the shared module directly.
 *
 * COVERAGE HONESTY. jsdom performs no layout and its `HTMLElement.focus()`
 * succeeds on a `display: none` node, so the *authoritative* half of the gap-2
 * fix — "did the node actually take focus?" — cannot be exercised here. What
 * these tests cover is the structural `isFocusCandidate` veto, which is real
 * behaviour but not the whole guard. The browser-level half lives in
 * `tests/dialog-return-focus.spec.ts`, which runs this same module inside
 * Chromium where `.focus()` on a hidden node is the no-op that produced
 * station#1126's `activeElement = BODY` in the first place.
 */
import { afterEach, describe, expect, test, vi } from 'vitest';
import {
  applyReturnFocus,
  captureReturnFocus,
  handleSurfaceKey,
  tabStops,
} from '../return-focus';

afterEach(() => {
  document.body.innerHTML = '';
});

function mount(html: string): HTMLElement {
  document.body.innerHTML = html;
  return document.body.firstElementChild as HTMLElement;
}

describe('captureReturnFocus', () => {
  test('captures the trigger and every ancestor below <body>', () => {
    const root = mount(`
      <main id="main"><section id="section"><div id="row">
        <button id="trigger" type="button">Delete</button>
      </div></section></main>
    `);
    const chain = captureReturnFocus(
      root.querySelector<HTMLElement>('#trigger'),
    );

    expect(chain.map((node) => node.id)).toEqual([
      'trigger',
      'row',
      'section',
      'main',
    ]);
    expect(chain).not.toContain(document.body);
  });

  test('falls back to document.activeElement when no target is given', () => {
    const root = mount(
      '<div><button id="here" type="button">Here</button></div>',
    );
    const button = root.querySelector<HTMLElement>('#here')!;
    button.focus();

    expect(captureReturnFocus()[0]).toBe(button);
  });
});

describe('applyReturnFocus — gap 1: never override another actor', () => {
  test('leaves focus alone when something else already claimed it', () => {
    const root = mount(`
      <main id="main"><section id="section"><div id="row">
        <button id="trigger" type="button">Delete</button>
      </div></section></main>
      <div role="dialog"><input id="followup" /></div>
    `);
    const chain = captureReturnFocus(
      root.querySelector<HTMLElement>('#trigger'),
    );
    // The dialog's own action removed the row the trigger lived on, and opened
    // a follow-up dialog which autofocused its input in the same frame.
    document.querySelector('#row')!.remove();
    const followup = document.querySelector<HTMLElement>('#followup')!;
    followup.focus();

    applyReturnFocus(chain);

    expect(document.activeElement).toBe(followup);
    // Nor may it leave the tell-tale attribute on the container behind the
    // still-open dialog: that node is not supposed to be touched at all.
    expect(document.querySelector('#section')!.hasAttribute('tabindex')).toBe(
      false,
    );
  });

  test('dialogs that close together return to the control that opened the first one', () => {
    mount(
      '<main id="main"><button id="opener" type="button">Install</button></main>',
    );
    const portal = document.createElement('div');
    portal.innerHTML = '<button id="next" type="button">Next</button>';
    document.body.append(portal);
    const outer = captureReturnFocus(
      document.querySelector<HTMLElement>('#opener'),
    );
    const inner = captureReturnFocus(
      document.querySelector<HTMLElement>('#next'),
    );
    portal.remove();

    applyReturnFocus(inner);
    expect(document.activeElement?.id).toBe('main');
    applyReturnFocus(outer);
    expect(document.activeElement?.id).toBe('opener');
    // A third surface whose trigger is gone leaves the restored control alone.
    applyReturnFocus(inner);
    expect(document.activeElement?.id).toBe('opener');
  });

  test('a container someone else focused is not a substitute to override', () => {
    mount(
      '<main id="main" tabindex="-1"><button id="opener" type="button">Install</button></main>',
    );
    const chain = captureReturnFocus(
      document.querySelector<HTMLElement>('#opener'),
    );
    document.querySelector<HTMLElement>('#main')!.focus();

    applyReturnFocus(chain);

    expect(document.activeElement?.id).toBe('main');
  });

  test('still restores when focus sits on <body> — nobody else claimed it', () => {
    const root = mount(`
      <main id="main"><section id="section"><div id="row">
        <button id="trigger" type="button">Delete</button>
      </div></section></main>
    `);
    const chain = captureReturnFocus(
      root.querySelector<HTMLElement>('#trigger'),
    );
    document.querySelector('#row')!.remove();
    (document.activeElement as HTMLElement | null)?.blur();

    applyReturnFocus(chain);

    expect(document.activeElement).toBe(document.querySelector('#section'));
  });

  test('focus still inside the closing surface is our own teardown, not another actor', () => {
    const root = mount(`
      <main id="main"><div id="row">
        <button id="trigger" type="button">Open</button>
      </div></main>
      <div id="panel" role="dialog"><button id="cancel" type="button">Cancel</button></div>
    `);
    const chain = captureReturnFocus(
      root.querySelector<HTMLElement>('#trigger'),
    );
    const surface = document.querySelector<HTMLElement>('#panel')!;
    document.querySelector<HTMLElement>('#cancel')!.focus();

    applyReturnFocus(chain, surface);

    expect(document.activeElement).toBe(document.querySelector('#trigger'));
  });
});

describe('applyReturnFocus — gap 2: isConnected is not "can take focus"', () => {
  test('walks past a collapsed survivor to the next link in the chain', () => {
    const root = mount(`
      <main id="main"><section id="section"><div id="row">
        <button id="trigger" type="button">Delete</button>
      </div></section></main>
    `);
    const chain = captureReturnFocus(
      root.querySelector<HTMLElement>('#trigger'),
    );
    // Deleting the last row of a section that then collapses: the section is
    // still connected, so the old `chain.find(n => n.isConnected)` stopped on
    // it — writing a tabindex onto a hidden node and calling a `.focus()` that
    // a real browser ignores.
    document.querySelector('#row')!.remove();
    const section = document.querySelector<HTMLElement>('#section')!;
    section.style.display = 'none';

    applyReturnFocus(chain);

    expect(document.activeElement).toBe(document.querySelector('#main'));
    expect(section.hasAttribute('tabindex')).toBe(false);
  });

  test('walks past a visibility:hidden survivor', () => {
    const root = mount(`
      <main id="main"><section id="section"><div id="row">
        <button id="trigger" type="button">Delete</button>
      </div></section></main>
    `);
    const chain = captureReturnFocus(
      root.querySelector<HTMLElement>('#trigger'),
    );
    document.querySelector('#row')!.remove();
    const section = document.querySelector<HTMLElement>('#section')!;
    section.style.visibility = 'hidden';

    applyReturnFocus(chain);

    expect(document.activeElement).toBe(document.querySelector('#main'));
  });

  test('walks past a [hidden] survivor', () => {
    const root = mount(`
      <main id="main"><section id="section" hidden><div id="row">
        <button id="trigger" type="button">Delete</button>
      </div></section></main>
    `);
    const chain = captureReturnFocus(
      root.querySelector<HTMLElement>('#trigger'),
    );
    document.querySelector('#row')!.remove();

    applyReturnFocus(chain);

    expect(document.activeElement).toBe(document.querySelector('#main'));
  });

  test('does nothing at all when no link in the chain can take focus', () => {
    const root = mount(`
      <main id="main" style="display:none"><div id="row">
        <button id="trigger" type="button">Delete</button>
      </div></main>
    `);
    const chain = captureReturnFocus(
      root.querySelector<HTMLElement>('#trigger'),
    );
    document.querySelector('#row')!.remove();
    (document.activeElement as HTMLElement | null)?.blur();

    applyReturnFocus(chain);

    expect(document.querySelector('#main')!.hasAttribute('tabindex')).toBe(
      false,
    );
  });
});

describe('applyReturnFocus — the tabindex it writes', () => {
  test('marks a container programmatically focusable but never tabbable', () => {
    const root = mount(`
      <main id="main"><section id="section"><div id="row">
        <button id="trigger" type="button">Delete</button>
      </div></section></main>
    `);
    const chain = captureReturnFocus(
      root.querySelector<HTMLElement>('#trigger'),
    );
    document.querySelector('#row')!.remove();

    applyReturnFocus(chain);

    const section = document.querySelector<HTMLElement>('#section')!;
    expect(document.activeElement).toBe(section);
    expect(section.getAttribute('tabindex')).toBe('-1');
  });

  test('a substitute takes focus without moving the page; the trigger comes into view', () => {
    const root = mount(`
      <main id="main"><section id="section">
        <button id="trigger" type="button">Move</button>
      </section></main>
    `);
    const trigger = root.querySelector<HTMLElement>('#trigger')!;
    const section = root.querySelector<HTMLElement>('#section')!;
    const chain = captureReturnFocus(trigger);
    const focus = vi.spyOn(HTMLElement.prototype, 'focus');
    applyReturnFocus(chain);
    expect(focus.mock.lastCall).toEqual([]);
    trigger.remove();
    applyReturnFocus(chain);
    expect(document.activeElement).toBe(section);
    expect(focus.mock.lastCall).toEqual([{ preventScroll: true }]);
    focus.mockRestore();
  });

  test('leaves a natively focusable trigger untouched', () => {
    const root = mount(`
      <main id="main"><button id="trigger" type="button">Open</button></main>
    `);
    const trigger = root.querySelector<HTMLElement>('#trigger')!;
    const chain = captureReturnFocus(trigger);

    applyReturnFocus(chain);

    expect(document.activeElement).toBe(trigger);
    expect(trigger.hasAttribute('tabindex')).toBe(false);
  });
});

describe('tabStops', () => {
  test('leaves out controls inside an inert, hidden or aria-hidden branch of the container, and keeps the rest', () => {
    const root = mount(`
      <div id="dialog">
        <button id="a">a</button>
        <div inert><button id="inert">x</button></div>
        <div hidden><button id="hidden">x</button></div>
        <div aria-hidden="true"><button id="aria">x</button></div>
        <fieldset disabled><input id="fieldset" /></fieldset>
        <button id="b">b</button>
      </div>
    `);
    expect(tabStops(root).map((element) => element.id)).toEqual(['a', 'b']);
  });

  test('a container that is itself inside an aria-hidden tree still has stops', () => {
    document.body.innerHTML =
      '<div aria-hidden="true"><div id="dialog"><button id="a">a</button></div></div>';
    const dialog = document.querySelector<HTMLElement>('#dialog');
    expect(tabStops(dialog).map((element) => element.id)).toEqual(['a']);
  });
});

describe('handleSurfaceKey', () => {
  const key = (name: string, shiftKey = false, defaultPrevented = false) => ({
    key: name,
    shiftKey,
    defaultPrevented,
    preventDefault: vi.fn(),
  });

  test('Escape dismisses once and is marked handled', () => {
    const container = mount('<div><button>a</button></div>');
    const onEscape = vi.fn();
    const event = key('Escape');
    expect(handleSurfaceKey(event, { container, onEscape })).toBe(true);
    expect(onEscape).toHaveBeenCalledOnce();
    expect(event.preventDefault).toHaveBeenCalledOnce();
  });

  test('an Escape something already handled does not dismiss', () => {
    const container = mount('<div><button>a</button></div>');
    const onEscape = vi.fn();
    expect(
      handleSurfaceKey(key('Escape', false, true), { container, onEscape }),
    ).toBe(false);
    expect(onEscape).not.toHaveBeenCalled();
  });

  test('Tab on the last stop wraps to the first, Shift+Tab on the first wraps to the last', () => {
    const container = mount(
      '<div><button id="first">1</button><button id="last">2</button></div>',
    );
    const first = container.querySelector<HTMLElement>('#first')!;
    const last = container.querySelector<HTMLElement>('#last')!;
    last.focus();
    expect(handleSurfaceKey(key('Tab'), { container })).toBe(true);
    expect(document.activeElement).toBe(first);
    expect(handleSurfaceKey(key('Tab', true), { container })).toBe(true);
    expect(document.activeElement).toBe(last);
  });

  test('Tab between stops is left to the browser', () => {
    const container = mount(
      '<div><button id="a">1</button><button id="b">2</button><button id="c">3</button></div>',
    );
    container.querySelector<HTMLElement>('#b')!.focus();
    const event = key('Tab');
    expect(handleSurfaceKey(event, { container })).toBe(false);
    expect(event.preventDefault).not.toHaveBeenCalled();
  });
});

describe('when the whole chain is gone', () => {
  test('focus goes to the nearest landmark, never to body', () => {
    document.body.innerHTML =
      '<main id="main"><section><div id="row"><button id="trigger" type="button">Open</button></div></section></main>';
    const trigger = document.querySelector<HTMLElement>('#trigger')!;
    const chain = captureReturnFocus(trigger);
    // The region the opener lived in is replaced outright.
    document.querySelector('section')!.remove();
    expect(document.activeElement).toBe(document.body);

    applyReturnFocus(chain);

    expect(document.activeElement).toBe(document.querySelector('#main'));
    expect(document.activeElement).not.toBe(document.body);
  });
});
