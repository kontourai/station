import type { Page } from '@playwright/test';
import { getBlockingAccessibilityViolations } from './accessibility';
import {
  COVERING_SHEET_SELECTOR,
  HIT_TARGET_AUDIT,
  type HitTargetAudit,
  type OverlapDiagnostics,
} from './hit-target-audit';
import { STABLE_ANCHOR_SOURCE } from './stable-anchor';

/**
 * Product assertions the gallery runs on every captured screen, after the
 * shot, against the exact state it photographed. Each finding has an
 * `identity` that names the defect without any measurement in it, so the
 * shrink-only allowlist (`tests/gallery-ui-findings.allowlist.json`, judged by
 * `scripts/gallery-ui-findings.mjs`) can key on screen + identity and a
 * control that grows from 30px to 32px is still the same known finding.
 * `detail` carries the measurement for the reader.
 */
export interface GalleryUiFinding {
  identity: string;
  detail: string;
  diagnostics?: OverlapDiagnostics & {
    /** First occurrence only; later duplicates never replace its geometry. */
    representativeOccurrence: 1;
    occurrences: number;
  };
}

/** The phone layout is the touch layout; the 44px rule applies there. */
const TOUCH_LAYOUT_MAX_WIDTH = 600;

/**
 * Controls a non-interactive pinned (fixed or sticky) layer covers, in two
 * rules that share one visibility test, modal exemption and scroll reach:
 *
 * - `dock`: the collapsed chat dock's chrome is on top anywhere over the
 *   control (sampled across their overlap), so part of it cannot be pressed.
 * - `bar`: any other pinned layer (a toolbar, a save footer, a sticky header)
 *   is what a press at the control's on-screen centre lands on, at a part of
 *   it that is not itself a control. A control on top is the overlap check's.
 *
 * Content behind a covering sheet (`aria-modal`, a modal `<dialog>`, the
 * expanded chat dock) or an open popup (a menu, listbox, tooltip, dialog or
 * popover the user opened) is exempt when the press lands in that surface
 * and the control is outside it; a surface's own sticky header or footer
 * over its own content is reported. Content outside an open modal, and
 * content under a full-viewport scrim while a dialog is shown, is exempt
 * too. A control an independently scrolling pane can bring fully clear of
 * the layer's top edge is credited with that reach, whether the pane ends
 * above the layer or keeps room at its own end; no other scroll position is
 * credited.
 */
const OCCLUSION_AUDIT = `(() => {
  ${STABLE_ANCHOR_SOURCE}
  const SHEET = ${JSON.stringify(COVERING_SHEET_SELECTOR)};
  const ACTIONS = 'button, input, select, textarea, summary, label, a[href], [role="button"], [role="link"], [role="menuitem"], [role="menuitemradio"], [role="menuitemcheckbox"], [role="tab"], [role="option"], [role="checkbox"], [role="radio"], [role="switch"]';
  // A popup counts only while it is open. A native popover or non-modal
  // <dialog> carries its own open state. Otherwise the popup (by role, or
  // Station's anchored menu, which sets data-surface="menu" only while open)
  // needs a trigger outside it whose aria-expanded is true and that names it
  // by aria-controls, aria-owns or aria-describedby, or, when that trigger
  // controls nothing on the page, whose aria-haspopup is the popup's kind.
  // A persistent dialog, tooltip or listbox nobody opened is no popup.
  const POPUP = ':popover-open, dialog[open], [role="menu"], [role="listbox"], [role="tooltip"], [role="dialog"], [role="alertdialog"], [data-surface="menu"]';
  // Its role names its kind; an anchored menu panel with no popup role of
  // its own (role="presentation") is a menu.
  const kindOf = (popup) =>
    popup.matches('[role="dialog"], [role="alertdialog"]') ? 'dialog'
      : popup.matches('[role="listbox"]') ? 'listbox'
      : popup.matches('[role="menu"], [data-surface="menu"]:not([role="tooltip"])') ? 'menu' : null;
  const named = (trigger, attributes) => attributes
    .flatMap((attribute) => (trigger.getAttribute(attribute) || '').split(/\\s+/))
    .filter(Boolean).map((id) => document.getElementById(id)).filter(Boolean);
  const triggers = Array.from(document.querySelectorAll('[aria-expanded="true"]'));
  const isOpenPopup = (popup) => {
    if (popup.matches(':popover-open, dialog[open]')) return true;
    const kind = kindOf(popup);
    return triggers.some((trigger) => {
      if (popup.contains(trigger)) return false;
      const controls = named(trigger, ['aria-controls', 'aria-owns']);
      const linked = [...controls, ...named(trigger, ['aria-describedby'])];
      if (linked.some((target) => target === popup || popup.contains(target) || target.contains(popup))) return true;
      const haspopup = trigger.getAttribute('aria-haspopup');
      return kind !== null && controls.length === 0 && haspopup !== null &&
        (haspopup === 'true' ? 'menu' : haspopup) === kind;
    });
  };
  // The innermost open popup around an element.
  const openPopupAround = (element) => {
    for (let popup = element.closest(POPUP); popup; popup = popup.parentElement && popup.parentElement.closest(POPUP))
      if (isOpenPopup(popup)) return popup;
    return null;
  };
  const docks = Array.from(document.querySelectorAll('.chat-dock.is-collapsed'));
  const controls = Array.from(document.querySelectorAll('button, input, select, textarea, summary, a[href], [role="button"], [role="menuitem"]'));
  const paintContained = (style) => /\\b(paint|strict|content)\\b/.test(style.contain || '');
  const pinnedLayer = (element) => {
    for (let a = element; a && a !== document.body && a !== document.documentElement; a = a.parentElement) {
      const position = getComputedStyle(a).position;
      if (position === 'fixed' || position === 'sticky') return a;
    }
    return null;
  };
  const shown = (selector) => Array.from(document.querySelectorAll(selector))
    .filter((element) => { const box = element.getBoundingClientRect(); return box.width > 0 && box.height > 0; });
  // Everything outside an open modal is behind it, and a dialog open
  // anywhere makes a full-viewport scrim its backdrop.
  const modals = shown('[aria-modal="true"], dialog:modal');
  const dialogs = shown('[aria-modal="true"], dialog[open], [role="dialog"], [role="alertdialog"]');
  // An independently scrolling pane can bring its below-fold controls fully
  // into view; the sliver at its clipped edge is not coverage.
  const reachableInPane = (control, r, d) => {
    let pinned = ['fixed', 'sticky'].includes(getComputedStyle(control).position);
    for (let ancestor = control.parentElement; ancestor && ancestor !== document.body; ancestor = ancestor.parentElement) {
      const style = getComputedStyle(ancestor), pane = ancestor.getBoundingClientRect();
      const listBoundary = Math.min(pane.bottom, d.top);
      const endsAboveLayer = pane.bottom - (parseFloat(style.paddingBottom) || 0) <= d.top + 1;
      const settingsList = control.closest('.settings__section') !== null;
      if (!pinned && (style.overflowY === 'auto' || style.overflowY === 'scroll') &&
          ancestor.scrollHeight > ancestor.clientHeight &&
          (endsAboveLayer || settingsList) &&
          r.height <= listBoundary - pane.top &&
          r.top < pane.bottom && r.bottom > listBoundary &&
          ancestor.scrollHeight - ancestor.clientHeight - ancestor.scrollTop >= r.bottom - listBoundary)
        return true;
      if (style.position === 'fixed' || style.position === 'sticky') pinned = true;
    }
    return false;
  };
  const findings = [];
  for (const control of controls) {
    if (typeof control.checkVisibility === 'function' && !control.checkVisibility({ visibilityProperty: true })) continue;
    const r = control.getBoundingClientRect();
    // A control entirely clipped by an ancestor is not occluded. A partly
    // visible control can still extend beneath a layer outside that
    // ancestor, so use its original rectangle for the overlap itself.
    let visible = { left: Math.max(r.left, 0), right: Math.min(r.right, innerWidth), top: Math.max(r.top, 0), bottom: Math.min(r.bottom, innerHeight) };
    for (let ancestor = control.parentElement; ancestor && ancestor !== document.body; ancestor = ancestor.parentElement) {
      const style = getComputedStyle(ancestor), clip = ancestor.getBoundingClientRect();
      const paint = paintContained(style);
      if (paint || style.overflowX !== 'visible') { visible.left = Math.max(visible.left, clip.left); visible.right = Math.min(visible.right, clip.right); }
      if (paint || style.overflowY !== 'visible') { visible.top = Math.max(visible.top, clip.top); visible.bottom = Math.min(visible.bottom, clip.bottom); }
    }
    if (visible.right - visible.left <= 1 || visible.bottom - visible.top <= 1) continue;
    if (!docks.some((dock) => dock.contains(control))) for (const dock of docks) {
      const d = dock.getBoundingClientRect();
      if (reachableInPane(control, r, d)) continue;
      const left = Math.max(r.left, d.left, 0), right = Math.min(r.right, d.right, innerWidth);
      const top = Math.max(r.top, d.top, 0), bottom = Math.min(r.bottom, d.bottom, innerHeight);
      if (right - left <= 1 || bottom - top <= 1) continue;
      // The control itself may be clipped out of the overlap. Compare the
      // dock with the first painted element in the control's ancestor chain
      // as well, so a foreground dialog stays above the dock while clipped
      // content behind the dock remains detectable.
      const covered = [0.25, 0.5, 0.75].some((x) =>
        [0.25, 0.5, 0.75].some((y) => {
          const stack = document.elementsFromPoint(left + (right - left) * x, top + (bottom - top) * y);
          const dockIndex = stack.findIndex((element) => dock.contains(element));
          const controlIndex = stack.findIndex((element) => element === control || control.contains(element) || element.contains(control));
          return dockIndex === 0 && controlIndex >= 0 && dockIndex < controlIndex;
        }),
      );
      if (covered) findings.push({ kind: 'dock', anchor: stableAnchor(control) });
    }
    // The bar rule: what a press at the control's centre lands on.
    const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
    if (cx < 0 || cy < 0 || cx >= innerWidth || cy >= innerHeight) continue;
    const stack = document.elementsFromPoint(cx, cy);
    const hit = stack[0];
    // The control must be painted there (not clipped away) under the hit.
    if (!hit || control.contains(hit) || hit.contains(control) || !stack.some((node) => control.contains(node))) continue;
    if (hit.closest(ACTIONS)) continue;
    // A surface the hit is in covers what is behind it, never what it holds:
    // its own sticky header or footer over its own content is still a bar.
    const dock = hit.closest('.chat-dock.is-collapsed');
    if (dock && !dock.contains(control)) continue;
    const sheet = hit.closest(SHEET), popup = openPopupAround(hit);
    if ((sheet && !sheet.contains(control)) || (popup && !popup.contains(control))) continue;
    const layer = pinnedLayer(hit);
    if (!layer || layer.contains(control)) continue;
    if (modals.some((modal) => !modal.contains(control))) continue;
    const box = layer.getBoundingClientRect();
    const scrim = box.left <= 0 && box.top <= 0 && box.right >= innerWidth && box.bottom >= innerHeight;
    if (scrim && dialogs.some((dialog) => !dialog.contains(control))) continue;
    if (reachableInPane(control, r, box)) continue;
    findings.push({ kind: 'bar', anchor: stableAnchor(control), cover: stableAnchor(layer) });
  }
  return findings;
})()`;

/**
 * Horizontal escape, measured in the page. Reports the document scrolling
 * sideways, and every element that crosses the viewport's left or right edge
 * while partly on screen, unless an on-screen ancestor scrolls it, or clips
 * it while narrower than the viewport (a scroller's overflow is reachable; a
 * clip at the viewport edge is content cut off). A full-width clip still
 * contains decorative overflow the user cannot reach: `aria-hidden` with
 * `pointer-events: none`. Wholly off-canvas elements (closed drawers) are
 * not on screen and are skipped. Only the outermost escaping element of a
 * subtree is reported.
 */
const LAYOUT_AUDIT = `(() => {
  const viewport = document.documentElement.clientWidth;
  const documentOverflow = Math.max(0, document.documentElement.scrollWidth - viewport);
  ${STABLE_ANCHOR_SOURCE}
  // An anonymous element is named through its nearest anchored ancestor.
  const describe = (el) => {
    const name = stableAnchor(el);
    if (name !== el.tagName.toLowerCase()) return name;
    for (let a = el.parentElement; a && a !== document.body; a = a.parentElement) {
      const scope = stableAnchor(a);
      if (scope !== a.tagName.toLowerCase()) return scope + ' ' + name;
    }
    return name;
  };
  const smallFieldText = [];
  const escaping = [];
  for (const el of document.body.querySelectorAll('*')) {
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) continue;
    if (r.right <= 0 || r.left >= viewport) continue;
    const field = viewport <= ${TOUCH_LAYOUT_MAX_WIDTH} &&
      el.matches('input, textarea, select') && !el.matches(':disabled, [readonly], [multiple]') &&
      ['text', 'search', 'email', 'password', 'url', 'tel', 'number', 'time', 'textarea', 'select-one'].includes(el.type);
    const escapes = r.left < -1 || r.right > viewport + 1;
    if (!escapes && !field) continue;
    const style = getComputedStyle(el);
    if (style.visibility === 'hidden' || style.opacity === '0') continue;
    if (field && parseFloat(style.fontSize) < 16 && el.checkVisibility({ opacityProperty: true, visibilityProperty: true }))
      smallFieldText.push({ anchor: stableAnchor(el), pixels: parseFloat(style.fontSize) });
    if (!escapes) continue;
    let contained = false;
    const decorative =
      Boolean(el.closest('[aria-hidden="true"]')) &&
      getComputedStyle(el).pointerEvents === 'none';
    for (let a = el.parentElement; a && a !== document.body; a = a.parentElement) {
      const overflowX = getComputedStyle(a).overflowX;
      if (overflowX === 'visible') continue;
      const ar = a.getBoundingClientRect();
      if (ar.left < -1 || ar.right > viewport + 1) continue;
      // A scroller on screen lets the user reach it (a scrolling tab row);
      // a clip contains only when narrower than the viewport, since a clip
      // AT the viewport edge is content cut off. Decorative overflow that
      // the same clip hides is not content the user can lose.
      if (
        overflowX === 'auto' ||
        overflowX === 'scroll' ||
        ar.width < viewport - 1 ||
        decorative
      ) {
        contained = true;
        break;
      }
    }
    if (!contained) escaping.push({ el, left: r.left, right: r.right });
  }
  const set = new Set(escaping.map((e) => e.el));
  const elements = escaping
    .filter(({ el }) => { for (let p = el.parentElement; p; p = p.parentElement) if (set.has(p)) return false; return true; })
    .map(({ el, left, right }) => ({ name: describe(el), left: Math.round(left), right: Math.round(right) }));
  return { viewport, documentOverflow, elements, smallFieldText };
})()`;

interface LayoutAudit {
  smallFieldText: Array<{ anchor: string; pixels: number }>;
  viewport: number;
  documentOverflow: number;
  elements: Array<{ name: string; left: number; right: number }>;
}

export async function auditPageLayout(page: Page): Promise<LayoutAudit> {
  return page.evaluate(LAYOUT_AUDIT);
}

export interface GalleryUiAudit {
  findings: GalleryUiFinding[];
  overlapDiagnostics: HitTargetAudit['overlapDiagnostics'] & {
    representativesWithDiagnostics: number;
    duplicateOccurrences: number;
  };
  /** Raw counts, recorded whatever the policy, so the policy has evidence. */
  measured: {
    controls: number;
    smallTargets: number;
    smallFieldText: LayoutAudit['smallFieldText'];
    viewport: number;
    /** Wall time the three audits took on this screen. */
    auditMs: number;
  };
}

export async function auditGalleryScreen(
  page: Page,
  screenName: string,
): Promise<GalleryUiAudit> {
  const startedAt = Date.now();
  const findings: GalleryUiFinding[] = [];
  const width = page.viewportSize()?.width ?? 0;

  const hits = (await page.evaluate(HIT_TARGET_AUDIT)) as HitTargetAudit;
  const occlusions = (await page.evaluate(OCCLUSION_AUDIT)) as Array<
    | { kind: 'dock'; anchor: string }
    | { kind: 'bar'; anchor: string; cover: string }
  >;
  for (const occlusion of occlusions)
    findings.push(
      occlusion.kind === 'dock'
        ? {
            identity: `hit-target:occluded-by-dock:${occlusion.anchor}`,
            detail: 'control is partly covered by collapsed dock chrome',
          }
        : {
            identity: `hit-target:occluded-by-bar:${occlusion.anchor}`,
            detail: `a press at the control's centre lands on ${occlusion.cover}, a non-interactive fixed or sticky layer`,
          },
    );
  for (const { anchor } of hits.unreachableTargets.filter(
    (target) => !target.offCanvas,
  ))
    findings.push({
      identity: `hit-target:unreachable:${anchor}`,
      detail: 'laid out but hidden by a clipping ancestor',
    });
  if (width <= TOUCH_LAYOUT_MAX_WIDTH)
    for (const target of hits.smallTargets)
      findings.push({
        identity: `hit-target:small:${target.anchor}`,
        detail: `${target.width}x${target.height}px target, under 44px`,
      });
  // Only overlaps a press can confirm: both centres on screen and nothing
  // else on top. Below-the-fold overlaps are not judged here.
  for (const pair of hits.overlapPairs.filter(
    (pair) => pair.checkable && !pair.layered,
  ))
    findings.push({
      identity: `hit-target:overlap:${pair.firstAnchor} / ${pair.secondAnchor}`,
      detail: 'touch targets overlap',
      ...(pair.diagnostics
        ? {
            diagnostics: {
              ...pair.diagnostics,
              representativeOccurrence: 1 as const,
              occurrences: 1,
            },
          }
        : {}),
    });

  const overflow = await auditPageLayout(page);
  for (const { anchor, pixels } of overflow.smallFieldText)
    findings.push({
      identity: `field-text:small:${anchor}`,
      detail: `${pixels}px text, under the 16px phone minimum`,
    });
  if (overflow.documentOverflow > 1)
    findings.push({
      identity: 'overflow:document',
      detail: `document scrolls ${overflow.documentOverflow}px sideways at ${overflow.viewport}px`,
    });
  for (const element of overflow.elements)
    findings.push({
      identity: `overflow:element:${element.name}`,
      detail: `spans ${element.left}..${element.right}px in a ${overflow.viewport}px viewport`,
    });

  const violations = await getBlockingAccessibilityViolations(
    page,
    `gallery/${screenName}`,
  );
  // axe names a node by a shortest-unique selector, which moves when
  // unrelated DOM changes; key on the node's stable anchor instead.
  // The anchor code is a constant installed as-is; axe's targets are page
  // data, so they travel as an evaluate argument, never as code.
  await page.evaluate(
    `(() => { ${STABLE_ANCHOR_SOURCE}; globalThis.__galleryStableAnchorForTarget = stableAnchorForTarget; })()`,
  );
  const anchors = await page.evaluate(
    (targets) =>
      targets.map((target) =>
        (
          globalThis as unknown as {
            __galleryStableAnchorForTarget: (target: unknown) => string;
          }
        ).__galleryStableAnchorForTarget(target),
      ),
    violations.flatMap((violation) =>
      violation.nodes.map((node) => node.target as unknown),
    ),
  );
  let next = 0;
  for (const violation of violations)
    for (const node of violation.nodes)
      findings.push({
        identity: `axe:${violation.id}:${anchors[next++]}`,
        detail: `${violation.impact}: ${violation.help} (${node.target.join(' ')})`,
      });

  // One identity may repeat (two unnamed controls of one kind); the allowlist
  // keys on identity, so keep each once and say how many were seen.
  const byIdentity = new Map<string, GalleryUiFinding & { seen: number }>();
  for (const finding of findings) {
    const existing = byIdentity.get(finding.identity);
    if (existing) existing.seen += 1;
    else byIdentity.set(finding.identity, { ...finding, seen: 1 });
  }
  const overlapRepresentatives = [...byIdentity.values()].filter((finding) =>
    finding.identity.startsWith('hit-target:overlap:'),
  );
  return {
    findings: [...byIdentity.values()]
      .map(({ seen, ...finding }) => ({
        ...finding,
        ...(seen > 1 ? { detail: `${finding.detail} (x${seen})` } : {}),
        ...(finding.diagnostics
          ? { diagnostics: { ...finding.diagnostics, occurrences: seen } }
          : {}),
      }))
      .sort((a, b) => a.identity.localeCompare(b.identity)),
    overlapDiagnostics: {
      ...hits.overlapDiagnostics,
      representativesWithDiagnostics: overlapRepresentatives.filter(
        (finding) => finding.diagnostics !== undefined,
      ).length,
      duplicateOccurrences: overlapRepresentatives.reduce(
        (total, finding) => total + finding.seen - 1,
        0,
      ),
    },
    measured: {
      controls: hits.count,
      smallTargets: hits.smallTargets.length,
      smallFieldText: overflow.smallFieldText,
      viewport: width,
      auditMs: Date.now() - startedAt,
    },
  };
}
