import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';

/**
 * Padding and alignment, measured in the page. Opt-in: the Gallery capture
 * calls it only when `STATION_E2E_SPACING_DIR` is set, which
 * `scripts/spacing-measure.mjs` does. Every number is a rendered box
 * (`getBoundingClientRect`, or a text line's own box), not a CSS declaration.
 *
 * Kinds:
 * - `edge-left` / `edge-right`: headings and cards of one column whose edges
 *   differ by 1 to 6 px.
 * - `line-left` / `line-right`: whatever starts, or ends, the lines of one
 *   card or column, 1 to 6 px apart.
 * - `boxes-touch`: two outlined boxes of different kinds without a gap.
 * - `card-gap`: two cards that follow each other in one column, with nothing
 *   between them, at another distance than the usual 16 px.
 * - `row-title` / `row-end`: rows of one list whose titles start, or whose
 *   last items end, at different distances from the row's edge.
 * - `padding-x` / `padding-y`: opposite sides of one box differ.
 * - `off-centre`: a button's content is not in its middle.
 * - `icon-text`: an icon and the first line beside it have different middles.
 * - `touches` / `crosses`: text at, or past, the edge of its box or window.
 * - `controls-touch`: two outlined or filled controls without a gap.
 * - `heading-gap`: a heading sits closer to what precedes it than to its own
 *   content.
 * - `cut-off`: text is cut while its row, or the page, has unused width.
 * - `line-left-far`: like `line-left`, 7 to 12 px apart. Indents look the same
 *   to a script, so look at each.
 * - `row-heights`: buttons and fields side by side with different heights.
 * - `controls-close`: two of them less than 8 px apart.
 * - `wrapped`: one button or tag whose words need two lines.
 * - `text-over-text`: two texts drawn over each other.
 * - `squeezed`: a text of four or more lines with a word or less on each.
 * - `out-of-reach`: a control cut off sideways where nothing scrolls to it.
 */
export const SPACING_AUDIT = `(() => {
  const vw = document.documentElement.clientWidth;
  const styles = new Map();
  const css = (el) => { let s = styles.get(el); if (!s) styles.set(el, (s = getComputedStyle(el))); return s; };
  const num = (v) => parseFloat(v) || 0;
  const round = (v) => Math.round(v * 10) / 10;
  const alpha = (color) => {
    if (!color || color === 'transparent') return 0;
    const at = color.indexOf('/');
    if (at > 0) return num(color.slice(at + 1));
    if (color.startsWith('rgba(')) return num(color.split(',')[3]);
    return 1;
  };
  const shown = (el) => {
    if (!el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return false;
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1 || r.right <= 0 || r.left >= vw) return false;
    // Visually hidden text is clipped to a pixel.
    return !(r.width <= 2 && r.height <= 2);
  };
  // Clipped away sideways or by a zero-size fold: not on the page.
  const reachable = (el) => {
    const r = el.getBoundingClientRect();
    for (let a = el.parentElement; a && a !== document.body; a = a.parentElement) {
      const s = css(a), b = a.getBoundingClientRect();
      if (s.overflowX !== 'visible' && (r.left >= b.right || r.right <= b.left)) return false;
      if ((s.overflowY === 'hidden' || s.overflowY === 'clip') && (r.top >= b.bottom || r.bottom <= b.top)) return false;
    }
    return true;
  };
  const all = Array.from(document.body.querySelectorAll('*')).filter((el) => shown(el) && reachable(el));
  const live = new Set(all);
  const name = (el) => {
    const classes = Array.from(el.classList).filter((c) => !/^(is|has)-/.test(c)).slice(0, 2);
    return el.tagName.toLowerCase() + (classes.length ? '.' + classes.join('.') : '');
  };
  // Named through the nearest ancestor with a class.
  const label = (el) => {
    if (el.classList.length) return name(el);
    for (let a = el.parentElement; a && a !== document.body; a = a.parentElement)
      if (a.classList.length) return name(a) + ' ' + name(el);
    return name(el);
  };
  const say = (el) => (el.textContent || el.getAttribute('aria-label') || '').trim().split(/\\s+/).join(' ').slice(0, 40);
  const box = (r) => [round(r.left), round(r.top + scrollY), round(r.width), round(r.height)];
  // One box per line of text, joined over the nodes on that line.
  const lineCache = new Map();
  const lines = (el) => {
    let out = lineCache.get(el);
    if (out) return out;
    out = [];
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (!node.data.trim() || !live.has(node.parentElement)) continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      for (const r of range.getClientRects()) {
        if (r.width < 1) continue;
        const line = out.find((l) => Math.abs((l.top + l.bottom) / 2 - (r.top + r.bottom) / 2) < 5);
        if (line) { line.left = Math.min(line.left, r.left); line.right = Math.max(line.right, r.right); line.top = Math.min(line.top, r.top); line.bottom = Math.max(line.bottom, r.bottom); }
        else out.push({ left: r.left, right: r.right, top: r.top, bottom: r.bottom, el: node.parentElement });
      }
    }
    lineCache.set(el, out);
    return out;
  };
  const CONTROL = 'button, a[href], input, select, textarea, [role="button"], [role="tab"], [role="menuitem"], [role="option"], [role="switch"], [role="radio"], [role="checkbox"]';
  const FIELD = 'input, select, textarea, [contenteditable="true"], [role="textbox"], [role="combobox"]';
  const borders = (s) => ['Top', 'Right', 'Bottom', 'Left'].filter((side) => num(s['border' + side + 'Width']) > 0 && s['border' + side + 'Style'] !== 'none' && alpha(s['border' + side + 'Color']) > 0.02).length;
  const painted = (el) => {
    const s = css(el);
    if (borders(s) === 4) return true;
    if (alpha(s.backgroundColor) < 0.02) return false;
    for (let a = el.parentElement; a; a = a.parentElement) {
      const p = css(a).backgroundColor;
      if (alpha(p) >= 0.02) return p !== s.backgroundColor;
    }
    return true;
  };
  const boxes = all.filter((el) => !el.closest('svg') && css(el).display !== 'inline' && painted(el));
  const boxed = new Set(boxes);
  const isCard = (el) => {
    const r = el.getBoundingClientRect(), s = css(el);
    return r.width >= 180 && r.height >= 36 && r.width < vw - 2 && !el.matches(CONTROL) &&
      (borders(s) === 4 || num(s.borderTopLeftRadius) > 0);
  };
  const cards = boxes.filter(isCard);
  const REGION = '[role="dialog"], dialog, aside, nav, [role="complementary"], main, .chat-dock';
  const regionOf = (el) => el.parentElement && el.parentElement.closest(REGION) || document.body;
  const signature = (el) => el.tagName + ' ' + (el.classList[0] || '');
  const findings = [];
  const add = (kind, el, px, detail, rect, more) => findings.push({ kind, at: label(el), text: say(el), px: round(px), detail, box: box(rect || el.getBoundingClientRect()), ...more });

  // --- Column edges -------------------------------------------------------
  const main_ = (el) => el.closest('main') !== null;
  const headings = all.filter((el) => el.matches('h1, h2, h3, h4, [role="heading"]') && lines(el).length);
  const columnItems = [
    ...headings.filter((h) => !h.closest(CONTROL) && !['center', 'right', 'end'].includes(css(h).textAlign)).map((el) => {
      let left = lines(el)[0].left;
      // An icon before the words is part of the heading's edge.
      const row = el.parentElement;
      if (row && css(row).display.includes('flex') && css(row).flexDirection.startsWith('row') && row.children.length > 1)
        left = Math.min(left, ...Array.from(row.children).filter((c) => live.has(c) && c.getBoundingClientRect().right <= left + 1).map((c) => c.getBoundingClientRect().left));
      return { el, left, right: null, kind: 'heading' };
    }),
    ...cards.map((el) => { const r = el.getBoundingClientRect(); return { el, left: r.left, right: r.right, kind: 'card' }; }),
  ].map((item) => ({ ...item, region: regionOf(item.el), r: item.el.getBoundingClientRect() }));
  const centred = (el) => {
    for (let a = el; a && a !== document.body; a = a.parentElement) {
      const s = css(a);
      if (s.textAlign === 'center' || (s.justifyContent === 'center' && s.display.includes('flex'))) return true;
      if (a.matches(REGION)) return false;
    }
    return false;
  };
  for (const side of ['left', 'right']) {
    const seen = new Set();
    for (let i = 0; i < columnItems.length; i++) for (let j = i + 1; j < columnItems.length; j++) {
      const a = columnItems[i], b = columnItems[j];
      if (a[side] === null || b[side] === null || a.region !== b.region) continue;
      const d = Math.abs(a[side] - b[side]);
      if (d < 0.8 || d > 6.5) continue;
      if (a.el.contains(b.el) || b.el.contains(a.el)) continue;
      // Stacked, not side by side.
      if (Math.min(a.r.bottom, b.r.bottom) - Math.max(a.r.top, b.r.top) > 2) continue;
      if (centred(a.el) || centred(b.el)) continue;
      const key = label(a.el) + '|' + label(b.el);
      if (seen.has(key)) continue;
      seen.add(key);
      const top = Math.min(a.r.top, b.r.top), left = Math.min(a.r.left, b.r.left);
      add('edge-' + side, b.el, d, a.kind + ' ' + label(a.el) + ' ' + side + ' ' + round(a[side]) + ', ' + b.kind + ' ' + label(b.el) + ' ' + side + ' ' + round(b[side]),
        { left, top, width: Math.max(a.r.right, b.r.right) - left, height: Math.max(a.r.bottom, b.r.bottom) - top }, { with: label(a.el) });
    }
  }

  // --- Everything that starts, or ends, a line of one card or column ------
  // A heading above rows, a field above a list, a button under text: whatever
  // is first on its line. Text counts from its first letter, a painted control
  // or card from its box.
  const containers = [...cards, ...new Set(columnItems.map((item) => item.region)), ...all.filter((el) => el.matches(REGION))];
  const insideBox = (el, container) => { for (let a = el.parentElement; a && a !== container; a = a.parentElement) if (boxed.has(a)) return true; return false; };
  for (const container of new Set(containers)) {
    const items = [];
    for (const el of container === document.body ? [] : container.querySelectorAll('*')) {
      if (!live.has(el) || insideBox(el, container) || el.closest('pre, code, table, [role="tree"], [role="log"], textarea') || (el.parentElement.closest('svg'))) continue;
      if (css(el).position === 'absolute' || css(el).position === 'fixed') continue;
      if (el.closest(REGION) !== container && el.closest(REGION) !== container.closest(REGION)) continue;
      const r = el.getBoundingClientRect();
      if (boxed.has(el) && r.width >= 12) { items.push({ el, r, solid: true }); continue; }
      if (el.matches('svg, img')) { if (r.width >= 8) items.push({ el, r, icon: true }); continue; }
      if (Array.from(el.childNodes).some((n) => n.nodeType === 3 && n.data.trim()) && !centred(el)) for (const l of lines(el)) if (l.el === el) items.push({ el, r: { left: l.left, right: l.right, top: l.top, bottom: l.bottom, width: l.right - l.left, height: l.bottom - l.top } });
    }
    const beside = (a, b) => Math.min(a.r.bottom, b.r.bottom) - Math.max(a.r.top, b.r.top) > Math.min(a.r.bottom - a.r.top, b.r.bottom - b.r.top) * 0.4;
    if (items.length > 400) continue;
    const c = container.getBoundingClientRect();
    for (const side of ['left', 'right']) {
      const rank = side === 'left' ? 1 : -1;
      const outer = items.filter((a) => (side === 'left' || a.solid || a.icon || (a.el.matches(CONTROL + ', time') || a.el.closest(CONTROL)) || ['right', 'end'].includes(css(a.el).textAlign)) && (side === 'left' ? a.r.left - c.left < c.width / 2 : c.right - a.r.right < 48) && !items.some((b) => b !== a && beside(a, b) && (side === 'left' ? b.r.left < a.r.left - 0.5 : b.r.right > a.r.right + 0.5)));
      const groups = [];
      for (const item of [...outer].sort((a, b) => (a.r[side] - b.r[side]) * rank)) {
        const g = groups[groups.length - 1];
        if (g && Math.abs(g.at - item.r[side]) < 0.8) g.items.push(item);
        else groups.push({ at: item.r[side], items: [item] });
      }
      for (let i = 1; i < groups.length; i++) {
        const d = Math.abs(groups[i].at - groups[i - 1].at);
        if (d > 12.5 || (d > 6.5 && side === 'right')) continue;
        // An icon's box is wider than its drawing.
        const pick = (g) => g.items.find((x) => !x.icon);
        const a = pick(groups[i - 1]), b = pick(groups[i]);
        if (!a || !b || (d < 1.6 && (a.solid !== b.solid))) continue;
        const top = Math.min(a.r.top, b.r.top), bottom = Math.max(a.r.bottom, b.r.bottom);
        add('line-' + side + (d > 6.5 ? '-far' : ''), b.el, d, '"' + say(a.el).slice(0, 24) + '" ' + side + ' ' + round(groups[i - 1].at - c.left) + ', "' + say(b.el).slice(0, 24) + '" ' + round(groups[i].at - c.left) + ' in ' + label(container), { left: c.left, top: top - 8, width: c.width, height: bottom - top + 16 }, { host: label(container), with: label(a.el), a: box(a.r), b: box(b.r) });
      }
    }
  }

  const textEls = all.filter((el) => !el.closest('svg, pre, code, kbd, textarea') && Array.from(el.childNodes).some((n) => n.nodeType === 3 && n.data.trim()));
  // --- Distance between cards ---------------------------------------------
  // Entries of one list (tasks, choices) have their own, closer rhythm.
  const listed = (el) => el.matches('li, label, article, [role="listitem"], [role="option"]');
  for (const a of cards) {
    if (listed(a) || !main_(a)) continue;
    const p = a.getBoundingClientRect();
    let next = null;
    for (const b of cards) {
      if (b === a || a.contains(b) || b.contains(a)) continue;
      const q = b.getBoundingClientRect();
      if (q.top < p.bottom - 1 || Math.abs(q.left - p.left) > 1.5 || Math.abs(q.right - p.right) > 1.5) continue;
      if (!next || q.top < next.q.top) next = { b, q };
    }
    if (!next || listed(next.b)) continue;
    const gap = next.q.top - p.bottom;
    if (gap > 64 || Math.abs(gap - 16) < 1) continue;
    const between = textEls.some((el) => { const r = el.getBoundingClientRect(); return r.top >= p.bottom - 1 && r.bottom <= next.q.top + 1 && r.left < p.right && r.right > p.left; });
    if (!between) add('card-gap', next.b, Math.abs(gap - 16), 'gap ' + round(gap) + ' px below ' + label(a), { left: p.left, top: p.bottom - 24, width: p.width, height: gap + 48 }, { with: label(a) });
  }

  // --- Boxes of different kinds without a gap -----------------------------
  const outerBoxes = boxes.filter((el) => { const r = el.getBoundingClientRect(); return r.width >= 60 && r.height >= 20 && borders(css(el)) >= 3 && !el.matches(FIELD); });
  for (let i = 0; i < outerBoxes.length; i++) for (let j = i + 1; j < outerBoxes.length; j++) {
    const a = outerBoxes[i], b = outerBoxes[j];
    if (a.contains(b) || b.contains(a) || signature(a) === signature(b) || regionOf(a) !== regionOf(b)) continue;
    if ([a, b].some((el) => ['fixed', 'absolute', 'sticky'].includes(css(el).position))) continue;
    const p = a.getBoundingClientRect(), q = b.getBoundingClientRect();
    const down = Math.max(p.top, q.top) - Math.min(p.bottom, q.bottom), across = Math.max(p.left, q.left) - Math.min(p.right, q.right);
    if (down > -3 && down < 2 && across < -20 && !(a.closest('[role="group"]') && a.closest('[role="group"]') === b.closest('[role="group"]')))
      add('boxes-touch', b, 4 - down, 'gap ' + round(down) + ' px between ' + label(a) + ' and ' + label(b), { left: Math.min(p.left, q.left), top: Math.min(p.top, q.top), width: Math.max(p.right, q.right) - Math.min(p.left, q.left), height: Math.min(260, Math.max(p.bottom, q.bottom) - Math.min(p.top, q.top)) }, { with: label(a) });
  }

  // --- Rows of one list ---------------------------------------------------
  for (const parent of new Set(all.map((el) => el.parentElement))) {
    if (!parent || parent.closest('[role="tree"], svg, dl, pre, code, table, [role="tablist"], [role="toolbar"]')) continue;
    const groups = new Map();
    for (const child of parent.children) if (live.has(child) && !child.matches('option')) {
      const key = signature(child);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(child);
    }
    for (const rows of groups.values()) {
      if (rows.length < 2 || rows.some((row) => row.hasAttribute('aria-level'))) continue;
      const width = rows[0].getBoundingClientRect().width;
      if (width < 160 || rows.some((row) => Math.abs(row.getBoundingClientRect().width - width) > 1)) continue;
      const measured = rows.map((row) => {
        const r = row.getBoundingClientRect(), text = lines(row);
        if (!text.length || centred(row)) return null;
        const ends = Array.from(row.querySelectorAll('*')).filter((el) => live.has(el) && !el.closest('svg > *') && (el.matches('svg, img') || boxed.has(el) || (el.children.length === 0 && el.textContent.trim())))
          .map((el) => { const l = lines(el); return el.matches('svg, img') || boxed.has(el) ? el.getBoundingClientRect().right : Math.max(...l.map((x) => x.right)); });
        const last = ends.length ? Math.max(...ends) : null;
        return { row, r, title: text[0].left - r.left, end: last === null ? null : r.right - last };
      }).filter(Boolean);
      if (measured.length < 2) continue;
      const spread = (key) => { const v = measured.map((m) => m[key]).filter((x) => x !== null); return Math.max(...v) - Math.min(...v); };
      const worst = (key) => { const v = measured.filter((m) => m[key] !== null).sort((a, b) => a[key] - b[key]); return [v[0], v[v.length - 1]]; };
      const t = spread('title');
      if (t >= 1 && t <= 48) {
        const [lo, hi] = worst('title');
        add('row-title', hi.row, t, 'titles start ' + round(lo.title) + ' and ' + round(hi.title) + ' px into the row (' + measured.length + ' rows)');
      }
      // A flowing last line ends anywhere; only trailing controls and marks count.
      const trailing = measured.filter((m) => m.end !== null && m.end < 40 && m.end >= 0);
      if (trailing.length > 1) {
        const v = trailing.map((m) => m.end), e = Math.max(...v) - Math.min(...v);
        const control = trailing.every((m) => { const last = Array.from(m.row.querySelectorAll('button, svg, [role="switch"], time')).filter((x) => live.has(x)).pop(); return last && m.r.right - last.getBoundingClientRect().right < 40; });
        if (control && e >= 0.8 && e <= 6.5) add('row-end', trailing[v.indexOf(Math.max(...v))].row, e, 'last items end ' + round(Math.min(...v)) + ' and ' + round(Math.max(...v)) + ' px from the row edge');
      }
    }
  }

  // --- Boxes --------------------------------------------------------------
  const components = [];
  const BUTTON = 'button, a[href], [role="button"], [role="tab"]';
  for (const el of boxes) {
    const s = css(el), r = el.getBoundingClientRect();
    const [pt, pr, pb, pl] = [s.paddingTop, s.paddingRight, s.paddingBottom, s.paddingLeft].map(num);
    const cls = Array.from(el.classList).filter((c) => !/^(is|has)-|--(active|selected|open|current|expanded|collapsed|disabled)$/.test(c)).sort().join('.');
    if (cls && r.height >= 16 && !el.matches(FIELD)) components.push({ key: el.tagName.toLowerCase() + '.' + cls, pad: [pt, pr, pb, pl].map(round).join(' '), box: box(r) });
    if (el.matches(FIELD) || r.width < 20 || r.height < 14) continue;
    const button = el.matches(BUTTON) && r.width < 400;
    // A switch's knob is off centre on purpose, and a mark drawn by ::before
    // can't be measured.
    if (el.matches('[role="switch"], [role="checkbox"]') || (button && getComputedStyle(el, '::before').content !== 'none')) continue;
    if (!button) {
      const flowing = lines(el).length > 0;
      if (flowing && Math.abs(pl - pr) >= 1 && (pl || pr)) add('padding-x', el, Math.abs(pl - pr), 'left ' + round(pl) + ', right ' + round(pr));
      if (flowing && Math.abs(pt - pb) >= 1 && (pt || pb) && r.height < 900) add('padding-y', el, Math.abs(pt - pb), 'top ' + round(pt) + ', bottom ' + round(pb));
    } else {
      const ink = [];
      for (const l of lines(el)) ink.push(l);
      for (const g of el.querySelectorAll('*')) if (live.has(g) && !g.parentElement.closest('svg') && (g.matches('svg, img') || boxed.has(g))) ink.push(g.getBoundingClientRect());
      if (!ink.length) continue;
      const left = Math.min(...ink.map((i) => i.left)) - r.left, right = r.right - Math.max(...ink.map((i) => i.right));
      const top = Math.min(...ink.map((i) => i.top)) - r.top, bottom = r.bottom - Math.max(...ink.map((i) => i.bottom));
      const leading = ['left', 'start', '-webkit-auto'].includes(s.textAlign) || s.justifyContent.includes('start') || s.justifyContent.includes('between');
      const mixed = lines(el).length > 0 && el.querySelector('svg, img');
      if (Math.abs(left - right) >= (mixed ? 5 : 2) && !leading) add('off-centre', el, Math.abs(left - right), 'content ' + round(left) + ' px from the left, ' + round(right) + ' px from the right');
      else if (Math.abs(top - bottom) >= 2.5 && r.height < 80) add('off-centre', el, Math.abs(top - bottom), 'content ' + round(top) + ' px from the top, ' + round(bottom) + ' px from the bottom');
    }
  }

  // --- Icon beside text ---------------------------------------------------
  for (const icon of all) {
    if (!icon.matches('svg, img') || (icon.parentElement && icon.parentElement.closest('svg'))) continue;
    const r = icon.getBoundingClientRect();
    if (r.width > 32 || r.height > 32) continue;
    let holder = icon;
    while (holder.parentElement && lines(holder.parentElement).length === 0 && holder.parentElement !== document.body) holder = holder.parentElement;
    const row = holder.parentElement;
    if (!row) continue;
    const s = css(row);
    if (!s.display.includes('flex') || !s.flexDirection.startsWith('row')) continue;
    let best = null;
    for (const child of row.children) if (child !== holder && live.has(child)) {
      const text = lines(child);
      if (!text.length) continue;
      const c = child.getBoundingClientRect(), gap = c.left >= r.right - 1 ? c.left - r.right : r.left - c.right;
      if (gap < -1 || gap > 32 || c.bottom <= r.top || c.top >= r.bottom) continue;
      if (!best || gap < best.gap) best = { gap, text };
    }
    if (!best) {
      const own = lines(row).filter((l) => l.el === row);
      if (own.length) best = { gap: 0, text: own };
    }
    if (!best) continue;
    const mid = (r.top + r.bottom) / 2, first = best.text[0], last = best.text[best.text.length - 1];
    const line = mid - (first.top + first.bottom) / 2, block = mid - (first.top + last.bottom) / 2;
    const off = Math.abs(line) < Math.abs(block) ? line : block;
    // A tile, or a mark in the corner, beside a block of three or more lines
    // belongs to the block's top, not to one line.
    if (best.text.length > 2 && (boxed.has(holder) || boxed.has(icon.parentElement) || holder.matches(CONTROL))) continue;
    if (Math.abs(off) >= 1.8 && Math.abs(off) <= 14) add('icon-text', row, Math.abs(off), 'icon ' + round(Math.abs(off)) + ' px ' + (off < 0 ? 'above' : 'below') + ' the middle of its text', { left: Math.min(r.left, first.left), top: Math.min(r.top, first.top), width: Math.max(r.right, first.right) - Math.min(r.left, first.left), height: Math.max(r.bottom, first.bottom) - Math.min(r.top, first.top) });
  }

  // --- Touching and crossing ----------------------------------------------
  for (const el of textEls) {
    const own = lines(el);
    if (!own.length) continue;
    const left = Math.min(...own.map((l) => l.left)), right = Math.max(...own.map((l) => l.right));
    let scrolls = false, cut = css(el).textOverflow === 'ellipsis';
    let host = el;
    while (host && !boxed.has(host) && host !== document.body) {
      const s = css(host);
      if (s.overflowX === 'auto' || s.overflowX === 'scroll') scrolls = true;
      if (s.overflowX === 'hidden' || s.overflowX === 'clip') cut = true;
      host = host.parentElement;
    }
    if (!host) continue;
    const s = css(host), h = host === document.body ? { left: 0, right: vw, width: vw, height: 9999 } : host.getBoundingClientRect();
    if (s.overflowX !== 'visible') cut = true;
    if (h.width < 28 || host.matches(FIELD)) continue;
    const gapLeft = left - h.left, gapRight = h.right - right;
    const lone = h.height < 28 && num(s.borderTopLeftRadius) > 0;
    if (gapLeft < -1.5 || (gapRight < -1.5 && !cut && !scrolls)) add('crosses', el, Math.max(-gapLeft, -gapRight), 'text ' + round(Math.min(gapLeft, gapRight)) + ' px inside ' + label(host), null, { host: label(host) });
    else if ((gapLeft < 3 || (gapRight < 3 && !cut && !scrolls)) && !lone) add('touches', el, 3 - Math.min(gapLeft, gapRight), 'text ' + round(Math.min(gapLeft, gapRight)) + ' px from the edge of ' + label(host), null, { host: label(host) });
  }
  const outlined = boxes.filter((el) => el.matches(CONTROL) && !el.matches('[role="option"], [role="menuitem"], [role="tab"], [role="radio"]') && !el.closest('[role="group"], [role="tablist"], [role="radiogroup"], [role="menu"], [role="listbox"]'));
  for (let i = 0; i < outlined.length; i++) for (let j = i + 1; j < outlined.length; j++) {
    const a = outlined[i], b = outlined[j];
    if (a.contains(b) || b.contains(a) || a.parentElement !== b.parentElement) continue;
    const p = a.getBoundingClientRect(), q = b.getBoundingClientRect();
    const across = Math.max(p.left, q.left) - Math.min(p.right, q.right), down = Math.max(p.top, q.top) - Math.min(p.bottom, q.bottom);
    if ((across >= -1 && across < 3 && down < -4) || (down >= -1 && down < 3 && across < -4))
      add('controls-touch', b, 3 - Math.max(across, down), 'gap ' + round(Math.max(across, down)) + ' px to ' + label(a) + ' "' + say(a) + '"');
  }

  // --- Controls side by side ----------------------------------------------
  const SIDE = 'button, a[href], select, input:not([type="checkbox"]):not([type="radio"]):not([type="range"]):not([type="file"]), [role="button"], [role="combobox"]';
  const JOINED = '[role="group"], [role="tablist"], [role="radiogroup"], [role="menu"], [role="listbox"], [role="tree"], .segmented, svg, [role="switch"]';
  const beside_ = boxes.filter((el) => el.matches(SIDE) && !el.closest(JOINED) && el.getBoundingClientRect().height >= 20);
  for (const a of beside_) {
    const p = a.getBoundingClientRect();
    let next = null;
    for (const b of beside_) {
      if (b === a || a.contains(b) || b.contains(a) || regionOf(a) !== regionOf(b)) continue;
      const q = b.getBoundingClientRect();
      if (q.left < p.right - 1 || q.left - p.right > 24 || Math.min(p.bottom, q.bottom) - Math.max(p.top, q.top) < Math.min(p.height, q.height) * 0.6) continue;
      if (!next || q.left < next.q.left) next = { b, q };
    }
    if (!next || ((a.closest('.field, form') || next.b.closest('.field, form')) && a.matches('textarea'))) continue;
    // A button inside a field's box is part of the field.
    const holder = (el) => { for (let x = el.parentElement; x && x !== document.body; x = x.parentElement) if (boxed.has(x)) return x; return null; };
    const { b, q } = next, gap = q.left - p.right, tall = Math.abs(p.height - q.height);
    if (holder(a) !== holder(b)) continue;
    const area = { left: p.left, top: Math.min(p.top, q.top), width: q.right - p.left, height: Math.max(p.bottom, q.bottom) - Math.min(p.top, q.top) };
    if (tall >= 1 && tall <= 16) add('row-heights', b, tall, label(a) + ' "' + say(a).slice(0, 20) + '" ' + round(p.height) + ' px high, ' + label(b) + ' "' + say(b).slice(0, 20) + '" ' + round(q.height), area, { with: label(a) });
    if (gap >= 3 && gap < 7.5) add('controls-close', b, 8 - gap, 'gap ' + round(gap) + ' px to ' + label(a) + ' "' + say(a).slice(0, 20) + '"', area, { with: label(a) });
  }
  // --- One button or tag on two lines -------------------------------------
  for (const el of boxes) {
    const r = el.getBoundingClientRect(), s = css(el);
    const pill = num(s.borderTopLeftRadius) >= 9 && r.width < 260 && r.height < 60 && !el.querySelector(CONTROL);
    const button = el.matches('button, a[href], [role="button"]') && r.width < 260 && r.height < 80 && ['center', 'start', '-webkit-center'].includes(s.textAlign) && s.justifyContent.includes('center');
    if ((!pill && !button) || el.matches(FIELD)) continue;
    const texts = textEls.filter((t) => el.contains(t));
    if (texts.length === 1 && lines(texts[0]).length > 1) add('wrapped', el, lines(texts[0]).length * 10, lines(texts[0]).length + ' lines in ' + round(r.width) + ' px');
  }
  // --- A word per line ----------------------------------------------------
  for (const el of textEls) {
    if (el.closest('table, [role="grid"], ' + FIELD)) continue;
    const own = lines(el).filter((l) => l.el === el), words = el.textContent.trim();
    if (own.length >= 4 && words.length / own.length < 9 && words.length > 12) add('squeezed', el, own.length, own.length + ' lines for ' + words.length + ' letters in ' + round(el.getBoundingClientRect().width) + ' px');
  }
  // --- Cut off where nothing scrolls --------------------------------------
  for (const el of all) {
    if (!el.matches(CONTROL) || css(el).position === 'fixed') continue;
    const r = el.getBoundingClientRect();
    let edge = null;
    for (let a = el.parentElement; a && a !== document.body; a = a.parentElement) {
      const s = css(a), b = a.getBoundingClientRect();
      if (s.overflowX === 'auto' || s.overflowX === 'scroll') break;
      if ((s.overflowX === 'hidden' || s.overflowX === 'clip') && (r.right > b.right + 4 || r.left < b.left - 4)) { edge = { a, px: Math.max(r.right - b.right, b.left - r.left) }; break; }
      if (s.position === 'fixed') break;
    }
    if (edge) add('out-of-reach', el, edge.px, round(edge.px) + ' px past the edge of ' + label(edge.a), null, { host: label(edge.a) });
  }
  // --- Text over text -----------------------------------------------------
  const inBox = (el) => { let a = el; while (a && a !== document.body && !boxed.has(a)) a = a.parentElement; return a; };
  // Text cut with "…" is as wide as its box, not as its words.
  const visible = (el, l) => { let { left, right } = l; for (let a = el; a && a !== document.body; a = a.parentElement) { if (css(a).overflowX !== 'visible') { const r = a.getBoundingClientRect(); left = Math.max(left, r.left); right = Math.min(right, r.right); } if (boxed.has(a)) break; } return { ...l, left, right }; };
  const written = textEls.flatMap((el) => lines(el).filter((l) => l.el === el).map((l) => ({ el, l: visible(el, l), host: inBox(el) }))).sort((a, b) => a.l.top - b.l.top);
  for (let i = 0; i < written.length; i++) for (let j = i + 1; j < written.length && written[j].l.top < written[i].l.bottom - 3; j++) {
    const a = written[i], b = written[j];
    if (a.host !== b.host || a.el.contains(b.el) || b.el.contains(a.el)) continue;
    const across = Math.min(a.l.right, b.l.right) - Math.max(a.l.left, b.l.left), down = Math.min(a.l.bottom, b.l.bottom) - Math.max(a.l.top, b.l.top);
    if (across > 4 && down > 5 && [a.el, b.el].every((el) => num(css(el).opacity) > 0.1)) add('text-over-text', b.el, Math.min(across, 40), round(across) + ' px of "' + say(b.el).slice(0, 24) + '" over "' + say(a.el).slice(0, 24) + '"', { left: Math.min(a.l.left, b.l.left), top: Math.min(a.l.top, b.l.top), width: Math.max(a.l.right, b.l.right) - Math.min(a.l.left, b.l.left), height: Math.max(a.l.bottom, b.l.bottom) - Math.min(a.l.top, b.l.top) }, { with: label(a.el) });
  }

  // --- Heading rhythm -----------------------------------------------------
  const neighbour = (el, side) => {
    for (let a = el; a && a !== document.body && !a.matches(REGION); a = a.parentElement) {
      for (let n = a[side]; n; n = n[side]) if (live.has(n) && !['absolute', 'fixed'].includes(css(n).position)) return { n, from: a };
      if (boxed.has(a)) return null;
    }
    return null;
  };
  const extent = (el) => {
    const text = lines(el), r = el.getBoundingClientRect();
    if (boxed.has(el) || !text.length) return r;
    const inner = Array.from(el.querySelectorAll('*')).filter((x) => boxed.has(x)).map((x) => x.getBoundingClientRect());
    return { top: Math.min(...text.map((l) => l.top), ...inner.map((x) => x.top)), bottom: Math.max(...text.map((l) => l.bottom), ...inner.map((x) => x.bottom)) };
  };
  for (const h of headings) {
    if (h.matches('h1') || h.closest(CONTROL)) continue;
    const before = neighbour(h, 'previousElementSibling'), after = neighbour(h, 'nextElementSibling');
    if (!before || !after) continue;
    const own = extent(h), above = own.top - extent(before.n).bottom, below = extent(after.n).top - own.bottom;
    if (above < 0 || below < 0 || above > 80 || below > 80) continue;
    if (below - above >= 2) add('heading-gap', h, below - above, round(above) + ' px above, ' + round(below) + ' px below');
  }

  // --- Cut off beside unused width ----------------------------------------
  const main = document.querySelector('main') || document.body;
  const mr = main.getBoundingClientRect();
  const used = [...cards, ...headings].filter((el) => main.contains(el)).map((el) => el.getBoundingClientRect());
  const unused = used.length ? Math.max(0, mr.width - (Math.max(...used.map((r) => r.right)) - Math.min(...used.map((r) => r.left)))) : 0;
  let cutCount = 0;
  for (const el of all) {
    const s = css(el);
    const clamp = s.webkitLineClamp && s.webkitLineClamp !== 'none' && el.scrollHeight > el.clientHeight + 2;
    if (!clamp && !(s.textOverflow === 'ellipsis' && s.overflowX !== 'visible' && el.scrollWidth > el.clientWidth + 1)) continue;
    if (el.matches(FIELD) || !el.textContent.trim()) continue;
    cutCount++;
    const r = el.getBoundingClientRect();
    let free = 0, a = el;
    for (let level = 0; level < 5 && a.parentElement && a.parentElement !== document.body; level++, a = a.parentElement) {
      const p = a.parentElement, pr2 = p.getBoundingClientRect(), ps = css(p), c = a.getBoundingClientRect();
      if (c.top >= pr2.bottom) break;
      const nextLeft = Math.min(pr2.right - num(ps.paddingRight), ...Array.from(p.children).filter((x) => x !== a && live.has(x)).map((x) => x.getBoundingClientRect()).filter((x) => x.left >= c.right - 1 && x.top < c.bottom && x.bottom > c.top).map((x) => x.left));
      free = Math.max(free, nextLeft - c.right - num(ps.columnGap));
      if (boxed.has(p)) break;
    }
    const wide = main.contains(el) ? unused : 0;
    if (free >= 48 || wide >= 240) add('cut-off', el, Math.max(free, wide), (clamp ? 'cut after ' + s.webkitLineClamp + ' lines' : 'shows ' + el.clientWidth + ' of ' + el.scrollWidth + ' px') + ', ' + (free >= 48 ? round(free) + ' px free beside it' : round(wide) + ' px of the page unused'));
  }
  const page = headings.find((h) => h.matches('h1') && main.contains(h) && !centred(h));
  const first = cards.find((el) => main.contains(el) && !el.closest('[role="dialog"], dialog'));
  const gutter = { heading: page ? round(lines(page)[0].left - mr.left) : null, card: first ? round(first.getBoundingClientRect().left - mr.left) : null, cardRight: first ? round(mr.right - Math.max(...cards.filter((el) => main.contains(el)).map((el) => el.getBoundingClientRect().right))) : null, top: page ? round(lines(page)[0].top - mr.top) : null };
  return { width: vw, gutter, height: innerHeight, scrollHeight: document.documentElement.scrollHeight, unused: round(unused), cut: cutCount, elements: all.length, findings, components };
})()`;

const SETTLE = `new Promise((done) => {
  const start = performance.now();
  let last = '', same = 0;
  const read = () => {
    const root = document.querySelector('.app') || document.body;
    const now = root.querySelectorAll('*').length + ' ' + root.textContent.length + ' ' + document.documentElement.scrollHeight + ' ' + Array.from(root.querySelectorAll('h1, h2, h3, button')).slice(0, 60).map((el) => { const r = el.getBoundingClientRect(); return r.left + ',' + r.top; }).join(' ');
    same = now === last && !document.querySelector('.skeleton') ? same + 1 : 0;
    last = now;
    if (same >= 3 || performance.now() - start > 2500) done();
    else setTimeout(read, 90);
  };
  read();
})`;

export const spacingDirectory = () => process.env.STATION_E2E_SPACING_DIR;

/** Waits until boxes and text stop changing, instead of a fixed pause. */
export async function settleLayout(page: Page): Promise<void> {
  await page.evaluate(SETTLE);
}

/**
 * Measures the screen as the Gallery set it up, then at each extra width
 * (`STATION_E2E_SPACING_WIDTHS`) without loading it again.
 */
export async function measureSpacing(page: Page, screen: string) {
  const directory = spacingDirectory();
  if (!directory) return;
  mkdirSync(directory, { recursive: true });
  const original = page.viewportSize();
  if (!original) return;
  const extra = (process.env.STATION_E2E_SPACING_WIDTHS ?? '')
    .split(',')
    .map(Number)
    .filter((width) => width > 0 && width !== original.width);
  for (const width of [original.width, ...extra]) {
    if (width !== original.width) {
      await page.setViewportSize({
        width,
        height: width < 1000 ? 1112 : 1200,
      });
      await settleLayout(page);
    }
    const file = join(directory, `${screen}@${width}`);
    const audit = await page.evaluate(SPACING_AUDIT);
    writeFileSync(`${file}.json`, JSON.stringify({ screen, audit }));
    // The page as it was, so a style change can be tried without setup.
    writeFileSync(`${file}.html`, await page.content());
    writeFileSync(
      `${file}.png`,
      await page.screenshot({ animations: 'disabled' }),
    );
  }
  if (extra.length) await page.setViewportSize(original);
}
