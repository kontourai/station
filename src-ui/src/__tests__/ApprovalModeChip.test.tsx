// @vitest-environment jsdom

import { ENGINE_CAPABILITY_MATRICES } from '@kontourai/station-contracts/engine-capability-matrix';
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { beforeAll, describe, expect, test, vi } from 'vitest';
import { ApprovalModeChip } from '../components/badges/ApprovalModeChip';
import { ComposerRunSetupClose } from '../components/ComposerChoiceSummary';
import { FullAccessGlyph } from '../components/icons/Glyph';
import { ManagedPolicyContext } from '../contexts/ManagedPolicyContext';
import { mountedDecisionSurfaces } from '../lib/custom-appearance/decision-surfaces';

/**
 * The chip's picker is a `ComposerModeSheet` (a `ResponsiveDialogSurface`) now
 * rather than a native `<select>`, so these specs drive the trigger button and
 * the sheet's `radio` rows. The archive#727 invariants they exist to pin are unchanged:
 * effective-mode resolution, the pending-apply state, and — above all — that
 * escalating to full access takes a second explicit confirmation and that
 * backing out never applies it.
 */
beforeAll(() => {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    value: vi.fn().mockImplementation(() => ({
      matches: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
      media: '',
      onchange: null,
    })),
  });
});

/** The chip trigger, whose accessible name carries the effective mode. */
function trigger() {
  return screen.getByRole('button', { name: /^Approval mode:/ });
}

/** The sheet is lazy-loaded, so its content arrives after a microtask. */
async function openSheet() {
  fireEvent.click(trigger());
  await screen.findByRole('radiogroup', { name: 'Approval mode' });
}

/**
 * An option row's accessible name is its label AND its description text, and
 * the chip's own label carries a source suffix — so every query here matches on
 * a pattern rather than an exact string.
 */
function option(name: RegExp) {
  return screen.getByRole('radio', { name });
}

function chipValue() {
  return trigger().querySelector('.chat-input__approval-chip-label')
    ?.textContent;
}

describe('ApprovalModeChip', () => {
  test('only the named Full access option uses the bolt', async () => {
    const icon = render(<FullAccessGlyph />);
    const path = icon.container.querySelector('path')!.getAttribute('d');
    icon.unmount();
    render(
      <ApprovalModeChip
        engineConnectionId="codex"
        sessionOverride="ask"
        lastAppliedApprovalMode="ask"
        onChange={vi.fn()}
      />,
    );
    await openSheet();
    const group = screen.getByRole('radiogroup', { name: 'Approval mode' });
    const bolts = group.querySelectorAll(`path[d="${path}"]`);
    expect(bolts).toHaveLength(1);
    expect(
      option(/^Full access/)
        .closest('label')
        ?.contains(bolts[0]!),
    ).toBe(true);
    expect(option(/^Ask first/)).toHaveProperty('checked', true);
  });

  test('Codex Ask discloses the unknown reviewer while preserving picker selection', async () => {
    const onChange = vi.fn();
    const { rerender } = render(
      <ApprovalModeChip
        engineConnectionId="codex"
        sessionOverride="ask"
        lastAppliedApprovalMode="ask"
        onChange={onChange}
      />,
    );
    expect(trigger().getAttribute('title')).toBe(
      'Approval: Ask first. Station approval coverage unknown.',
    );
    expect(trigger().getAttribute('aria-label')).toContain(
      'Codex approval reviewer: Unknown. Sandbox escalations may be reviewed automatically.',
    );
    await openSheet();
    expect(option(/^Ask first/)).toHaveProperty('checked', true);
    expect(option(/^Ask first/).closest('label')?.textContent).toContain(
      'Codex asks about untrusted commands',
    );
    expect(
      screen
        .getByText(/Codex asks about untrusted commands/)
        .closest('details'),
    ).toBeNull();
    fireEvent.click(option(/^Auto/));
    expect(onChange).toHaveBeenCalledExactlyOnceWith('auto');

    rerender(
      <ApprovalModeChip
        engineConnectionId="claude"
        sessionOverride="ask"
        onChange={onChange}
      />,
    );
    expect(trigger().getAttribute('aria-label')).not.toContain(
      'Codex approval reviewer',
    );
    await openSheet();
    expect(option(/^Ask first/)).toBeTruthy();
    expect(option(/^Ask first/).closest('label')?.textContent).toContain(
      'Claude asks before tool calls',
    );
    expect(
      screen.getByText(/Claude asks before tool calls/).closest('details'),
    ).toBeNull();
    expect(screen.queryByText(/configured reviewer may approve/i)).toBeNull();
  });

  test.each([
    ['user', 'You'],
    ['automatic', 'Automatic'],
  ] as const)(
    'shows the reported %s reviewer with Ask still selected',
    async (reportedApprovalReviewer, label) => {
      render(
        <ApprovalModeChip
          engineConnectionId="codex"
          sessionOverride="ask"
          reportedApprovalReviewer={reportedApprovalReviewer}
          onChange={vi.fn()}
        />,
      );
      expect(chipValue()).toBe('Ask');
      await openSheet();
      expect(
        screen.getByText(`Codex approval reviewer: ${label}.`),
      ).toBeTruthy();
    },
  );

  test('an inherited mode shows what the engine confirmed in the visible chip', () => {
    const { rerender } = render(
      <ApprovalModeChip engineConnectionId="codex" onChange={vi.fn()} />,
    );
    expect(chipValue()).toBe('Default');
    rerender(
      <ApprovalModeChip
        engineConnectionId="codex"
        lastAppliedApprovalMode="never"
        onChange={vi.fn()}
      />,
    );
    expect(chipValue()).toBe('Full access');
    expect(trigger().getAttribute('title')).toContain('Full access');
    expect(trigger().getAttribute('aria-label')).toContain('Full access');
  });
  test('renders nothing for an engine whose adapter has no approval knob', () => {
    const { rerender, container } = render(
      <ApprovalModeChip
        engineConnectionId="acp"
        toolPolicyDelivery={ENGINE_CAPABILITY_MATRICES.acp.toolPolicy}
        onChange={vi.fn()}
      />,
    );
    expect(container.firstChild).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.queryByRole('note')).toBeNull();
    expect(screen.queryByText(/Set by engine/)).toBeNull();

    rerender(
      <ApprovalModeChip
        engineConnectionId="station"
        toolPolicyDelivery={ENGINE_CAPABILITY_MATRICES.station.toolPolicy}
        onChange={vi.fn()}
      />,
    );
    expect(container.firstChild).toBeNull();
  });

  test('keeps a non-native approval boundary on the chip and details it in the sheet', async () => {
    const { rerender } = render(
      <ApprovalModeChip
        engineConnectionId="claude"
        toolPolicyDelivery={ENGINE_CAPABILITY_MATRICES.claude.toolPolicy}
        sessionOverride="ask"
        onChange={vi.fn()}
      />,
    );

    const claudeChip = screen.getByRole('button', {
      name: /^approval mode: ask first\./i,
    });
    expect(claudeChip.getAttribute('title')).toBe(
      'Approval: Ask first. Station approvals partly apply.',
    );
    expect(claudeChip.getAttribute('aria-label')).toMatch(
      /^Approval mode: Ask first\. Station approvals partly apply\./,
    );
    await openSheet();
    // The sheet explains the boundary in plain words; the label stays on
    // the chip.
    expect(
      screen.getByText(/Station auto-approves what your rules allow/),
    ).toBeTruthy();
    expect(screen.getByText(/this engine's own approvals/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Close mode picker' }));

    rerender(
      <ApprovalModeChip
        engineConnectionId="codex"
        toolPolicyDelivery={ENGINE_CAPABILITY_MATRICES.codex.toolPolicy}
        sessionOverride="ask"
        onChange={vi.fn()}
      />,
    );

    const codexChip = screen.getByRole('button', {
      name: /^approval mode: ask first\./i,
    });
    expect(codexChip.getAttribute('aria-label')).toMatch(
      /^Approval mode: Ask first\. Station approvals depend on tool delivery\./,
    );
    expect(codexChip.getAttribute('title')).toBe(
      'Approval: Ask first. Station approvals depend on tool delivery.',
    );
    await openSheet();
    expect(
      screen.getByText(/With the Codex browser and device tools preview/),
    ).toBeTruthy();
  });

  test('a native approval boundary is not repeated on the chip', () => {
    render(
      <ApprovalModeChip
        engineConnectionId="claude"
        toolPolicyDelivery={{ state: 'native', evidence: 'beforeToolCall' }}
        sessionOverride="ask"
        onChange={vi.fn()}
      />,
    );
    expect(trigger().getAttribute('title')).toBe('Approval: Ask first.');
    expect(trigger().getAttribute('aria-label')).not.toMatch(
      /Station approvals/,
    );
  });
  test('the trigger names the effective mode for a knob-supporting runtime', async () => {
    render(
      <ApprovalModeChip
        engineConnectionId="codex"
        sessionOverride={undefined}
        stationDefault="ask"
        onChange={vi.fn()}
      />,
    );

    expect(
      screen.getByRole('button', {
        name: /^Approval mode: Ask — Ask first/,
      }),
    ).toBeTruthy();
  });

  // #2436 owner request: an Agent's own default is shown as such, so a member
  // using an Agent set to full access sees it before sending.
  test("an Agent's full-access default reads Full access (agent default), above the Station default", () => {
    render(
      <ApprovalModeChip
        engineConnectionId="claude"
        agentDefault="never"
        stationDefault="ask"
        onChange={vi.fn()}
      />,
    );
    expect(chipValue()).toBe('Full access (agent default)');
    expect(trigger().getAttribute('aria-label')).toMatch(
      /^Approval mode: Full access \(agent default\)\./,
    );
  });

  test("a session's own pick outranks the Agent's default", () => {
    render(
      <ApprovalModeChip
        engineConnectionId="claude"
        sessionOverride="ask"
        sessionOverrideState="confirmed"
        agentDefault="never"
        lastAppliedApprovalMode="ask"
        onChange={vi.fn()}
      />,
    );
    expect(chipValue()).toBe('Ask');
  });

  test("an engine reporting something else than the Agent's default is not labelled with it", () => {
    render(
      <ApprovalModeChip
        engineConnectionId="claude"
        agentDefault="never"
        lastAppliedApprovalMode="ask"
        onChange={vi.fn()}
      />,
    );
    expect(chipValue()).toBe('Ask');
    expect(trigger().getAttribute('aria-label')).toMatch(
      /^Approval mode: Ask — Ask first\./,
    );
  });

  test('the open sheet marks the effective mode as the checked option', async () => {
    render(
      <ApprovalModeChip
        engineConnectionId="codex"
        sessionOverride={undefined}
        stationDefault="ask"
        onChange={vi.fn()}
      />,
    );

    await openSheet();
    expect(option(/^Ask first/).getAttribute('aria-checked')).toBe('true');
    expect(option(/^Auto/).getAttribute('aria-checked')).toBe('false');
  });

  test('a session override takes priority over the Station default', async () => {
    render(
      <ApprovalModeChip
        engineConnectionId="claude"
        sessionOverride="never"
        stationDefault="ask"
        onChange={vi.fn()}
      />,
    );

    await openSheet();
    expect(option(/^Full access/).getAttribute('aria-checked')).toBe('true');
  });

  test('an engine-reported applied mode labels the chip without selecting a Station override (station#1950)', async () => {
    render(
      <ApprovalModeChip
        engineConnectionId="claude"
        sessionOverride={undefined}
        lastAppliedApprovalMode="auto"
        onChange={vi.fn()}
      />,
    );

    expect(
      screen.getByRole('button', { name: /^Approval mode: Auto\./ }),
    ).toBeTruthy();
    await openSheet();
    expect(option(/^Auto/).getAttribute('aria-checked')).toBe('true');
    expect(option(/^Default/).getAttribute('aria-checked')).toBe('false');
  });

  test('an untouched Codex connection inherits the engine default rather than Station Never (station#1950)', async () => {
    render(
      <ApprovalModeChip
        engineConnectionId="codex"
        sessionOverride={undefined}
        onChange={vi.fn()}
      />,
    );

    expect(
      screen.getByRole('button', {
        name: /^Approval mode: Default — Codex's own settings\./,
      }),
    ).toBeTruthy();
    await openSheet();
    const defaultOption = option(/^Default/);
    expect(defaultOption.getAttribute('aria-checked')).toBe('true');
    expect(defaultOption.closest('label')?.textContent).toContain(
      'Codex settings apply until you pick one',
    );
    expect(
      screen
        .getByText(/Codex settings apply until you pick one/)
        .closest('details'),
    ).toBeNull();
  });

  test('selecting a non-escalating value emits the override immediately, with no confirm step', async () => {
    const onChange = vi.fn();
    render(
      <ApprovalModeChip
        engineConnectionId="codex"
        sessionOverride="ask"
        onChange={onChange}
      />,
    );

    await openSheet();
    fireEvent.click(option(/^Auto/));

    expect(onChange).toHaveBeenCalledWith('auto');
    // The sheet closes on a non-escalating pick.
    expect(screen.queryByRole('radiogroup')).toBeNull();
  });

  test('#727 review item 3 (HIGH): escalating to never requires a second confirming click before onChange fires', async () => {
    const onChange = vi.fn();
    const closeRunSetup = vi.fn();
    render(
      <ComposerRunSetupClose.Provider value={closeRunSetup}>
        <ApprovalModeChip
          engineConnectionId="codex"
          sessionOverride="ask"
          onChange={onChange}
        />
      </ComposerRunSetupClose.Provider>,
    );

    await openSheet();
    fireEvent.click(option(/^Full access/));

    // Picking 'never' does not apply it yet — the option list is replaced by an
    // explicit confirm step.
    expect(onChange).not.toHaveBeenCalled();
    expect(closeRunSetup).not.toHaveBeenCalled();
    expect(screen.queryByRole('radiogroup')).toBeNull();
    // Custom CSS is held off while the full-access confirm is on screen.
    expect(mountedDecisionSurfaces()).toContain('approval-mode');
    const confirmButton = screen.getByRole('button', {
      name: 'Enable full access',
    });

    fireEvent.click(confirmButton);
    expect(onChange).toHaveBeenCalledWith('never');
    expect(closeRunSetup).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  test('#727 review item 3: backing out of the confirm never applies the escalation', async () => {
    const onChange = vi.fn();
    render(
      <ApprovalModeChip
        engineConnectionId="codex"
        sessionOverride="ask"
        onChange={onChange}
      />,
    );

    await openSheet();
    fireEvent.click(option(/^Full access/));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    expect(onChange).not.toHaveBeenCalled();
    // Back to the option list, still showing the pre-escalation value — the
    // mode never silently changed.
    expect(option(/^Ask first/).getAttribute('aria-checked')).toBe('true');
  });

  test('Escape cancels the full-access dialog and returns focus to the mode chip', async () => {
    const onChange = vi.fn();
    render(
      <ApprovalModeChip
        engineConnectionId="codex"
        sessionOverride="ask"
        onChange={onChange}
      />,
    );

    const opener = trigger();
    opener.focus();
    await openSheet();
    fireEvent.click(option(/^Full access/));
    const confirmation = screen.getByRole('alertdialog', {
      name: 'Turn on full access?',
      description: /Skips routine approval prompts/,
    });
    const cancel = within(confirmation).getByRole('button', { name: 'Cancel' });
    cancel.focus();
    fireEvent.keyDown(cancel, { key: 'Escape' });

    expect(onChange).not.toHaveBeenCalled();
    expect(screen.queryByRole('alertdialog')).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(opener));
  });

  test('downgrading FROM never applies immediately with no confirm step', async () => {
    const onChange = vi.fn();
    render(
      <ApprovalModeChip
        engineConnectionId="codex"
        sessionOverride="never"
        onChange={onChange}
      />,
    );

    await openSheet();
    fireEvent.click(option(/^Ask first/));

    expect(onChange).toHaveBeenCalledWith('ask');
  });

  test('re-selecting the current mode is a no-op', async () => {
    const onChange = vi.fn();
    render(
      <ApprovalModeChip
        engineConnectionId="codex"
        sessionOverride="never"
        onChange={onChange}
      />,
    );

    await openSheet();
    fireEvent.click(option(/^Full access/));

    expect(onChange).not.toHaveBeenCalled();
    expect(
      screen.queryByRole('button', { name: 'Enable full access' }),
    ).toBeNull();
  });

  test('the chip and picker follow a newer request over a prior receipt (station#1933)', async () => {
    const onChange = vi.fn();
    const { rerender } = render(
      <ApprovalModeChip
        engineConnectionId="claude"
        sessionOverride={undefined}
        lastAppliedApprovalMode="ask"
        onChange={onChange}
      />,
    );

    // No override: the engine's receipt labels the chip (station#1950).
    expect(
      screen.getByRole('button', {
        name: /^Approval mode: Ask — Ask first\./,
      }),
    ).toBeTruthy();

    await openSheet();
    fireEvent.click(option(/^Auto/));
    expect(onChange).toHaveBeenCalledWith('auto');

    rerender(
      <ApprovalModeChip
        engineConnectionId="claude"
        sessionOverride="auto"
        lastAppliedApprovalMode="ask"
        onChange={onChange}
      />,
    );

    expect(
      screen.getByRole('button', { name: /^Approval mode: Auto\./ }),
    ).toBeTruthy();
    await openSheet();
    expect(option(/^Auto/).getAttribute('aria-checked')).toBe('true');
    expect(option(/^Ask first/).getAttribute('aria-checked')).toBe('false');
  });

  test('a pending full-access request shows Full access, not the prior receipt', async () => {
    render(
      <ApprovalModeChip
        engineConnectionId="codex"
        sessionOverride="never"
        lastAppliedApprovalMode="ask"
        onChange={vi.fn()}
      />,
    );

    const chip = screen.getByRole('button', {
      name: /^Approval mode: Full access · pending — takes effect next turn\./,
    });
    expect(chip.className).toContain('chat-input__approval-chip--pending');
    expect(
      chip.querySelector('.chat-input__approval-chip-label')?.textContent,
    ).toBe('Full access · pending');
  });

  test('with no lastAppliedApprovalMode reported at all yet, a never override is still shown as pending rather than assumed applied', async () => {
    render(
      <ApprovalModeChip
        engineConnectionId="codex"
        sessionOverride="never"
        lastAppliedApprovalMode={undefined}
        onChange={vi.fn()}
      />,
    );

    expect(
      screen.getByRole('button', {
        name: /^Approval mode: Full access · pending — takes effect next turn\./,
      }),
    ).toBeTruthy();
  });

  test('a turn.started confirming never clears the pending state', async () => {
    render(
      <ApprovalModeChip
        engineConnectionId="codex"
        sessionOverride="never"
        lastAppliedApprovalMode="never"
        onChange={vi.fn()}
      />,
    );

    const chip = screen.getByRole('button', {
      name: /^Approval mode: Full access\./,
    });
    expect(chip.className).not.toContain('chat-input__approval-chip--pending');
    expect(chipValue()).toBe('Full access');
  });

  test('a rejected escalation (override reverted away from never) shows no pending state', async () => {
    render(
      <ApprovalModeChip
        engineConnectionId="codex"
        sessionOverride="ask"
        lastAppliedApprovalMode="ask"
        onChange={vi.fn()}
      />,
    );

    expect(trigger().className).not.toContain(
      'chat-input__approval-chip--pending',
    );
    expect(chipValue()).toBe('Ask');
  });

  test('other modes never show a pending state, even with a stale lastAppliedApprovalMode', async () => {
    render(
      <ApprovalModeChip
        engineConnectionId="codex"
        sessionOverride="auto"
        lastAppliedApprovalMode="never"
        onChange={vi.fn()}
      />,
    );

    expect(chipValue()).toBe('Auto');
    expect(trigger().className).toContain(
      'chat-input__approval-chip--override',
    );
    expect(
      screen.getByRole('button', { name: /^Approval mode: Auto\./ }),
    ).toBeTruthy();
  });

  // #2334 decision on the #1933 pin: a requested pick STRICTER than the
  // full access the engine last reported says so, because the engine keeps
  // running with full access until the next turn applies it. The test above
  // (a confirmed override, a stale receipt) keeps the plain label.
  test('a requested stricter pick while the engine reports full access shows pending', () => {
    render(
      <ApprovalModeChip
        engineConnectionId="codex"
        sessionOverride="auto"
        sessionOverrideState="requested"
        lastAppliedApprovalMode="never"
        onChange={vi.fn()}
      />,
    );

    const chip = screen.getByRole('button', {
      name: /^Approval mode: Auto · pending — the engine still reports full access; takes effect next turn\./,
    });
    expect(chip.className).toContain('chat-input__approval-chip--pending');
    expect(chipValue()).toBe('Auto · pending');
  });

  test('a requested pick that is not stricter than the receipt keeps the plain label (station#1933)', () => {
    render(
      <ApprovalModeChip
        engineConnectionId="codex"
        sessionOverride="auto"
        sessionOverrideState="requested"
        lastAppliedApprovalMode="ask"
        onChange={vi.fn()}
      />,
    );

    expect(chipValue()).toBe('Auto');
    expect(trigger().className).toContain(
      'chat-input__approval-chip--override',
    );
  });

  // #2436: the server applies a recorded full access at every turn start,
  // and Claude refuses it on a session not spawned with it. "Takes effect
  // next turn" would promise an escalation that is not going to happen.
  test('a refused full access says it needs a restart, and never promises the next turn', () => {
    render(
      <ApprovalModeChip
        engineConnectionId="claude"
        sessionOverride="never"
        sessionOverrideState="refused"
        lastAppliedApprovalMode="ask"
        onChange={vi.fn()}
      />,
    );
    expect(chipValue()).toBe('Full access · needs restart');
    expect(trigger().getAttribute('aria-label')).toMatch(
      /^Approval mode: Full access · needs restart — the engine refused it because this session did not start with full access; it applies when the session restarts\./,
    );
    expect(trigger().getAttribute('aria-label')).not.toMatch(/next turn/);
  });

  test('a requested full access still promises the next turn, which the server now keeps on every send path', () => {
    render(
      <ApprovalModeChip
        engineConnectionId="claude"
        sessionOverride="never"
        sessionOverrideState="requested"
        lastAppliedApprovalMode="ask"
        onChange={vi.fn()}
      />,
    );
    expect(chipValue()).toBe('Full access · pending');
    expect(trigger().getAttribute('aria-label')).toMatch(
      /takes effect next turn/,
    );
  });

  test('#727 review item 4: auto is provider-aware in its description, and never mentions "safe"', async () => {
    render(
      <ApprovalModeChip
        engineConnectionId="codex"
        sessionOverride="ask"
        onChange={vi.fn()}
      />,
    );

    await openSheet();
    const summary = screen.getByText('Compare other Codex modes');
    const comparison = summary.closest('details')!;
    expect(comparison.open).toBe(false);
    fireEvent.click(summary);
    expect(comparison.open).toBe(true);
    expect(option(/^Ask first/)).toHaveProperty('checked', true);
    const engineNote = within(comparison).getByText(
      /File writes stay sandboxed to the workspace/,
    );
    expect(engineNote).toBeTruthy();
    expect(engineNote.textContent?.toLowerCase()).not.toContain('safe');
  });

  test('renders nothing when no engineConnectionId is known at all', () => {
    const { container } = render(
      <ApprovalModeChip sessionOverride="ask" onChange={vi.fn()} />,
    );

    expect(container.firstChild).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
  });

  /**
   * archive#1010, updated station#1933: a no-knob connection carrying a
   * generic `config.approvalMode` must not announce a governing posture,
   * and the long inert "Set by engine" substitute is gone too.
   */
  test('a no-knob engine never reports a mode, even when its Agent carries an approval default', () => {
    const { container } = render(
      <ApprovalModeChip
        engineConnectionId="kiro"
        sessionOverride={undefined}
        agentDefault="ask"
        onChange={vi.fn()}
      />,
    );

    expect(container.firstChild).toBeNull();
    expect(screen.queryByText(/Ask first/)).toBeNull();
    expect(screen.queryByText(/Set by engine/)).toBeNull();
  });

  test('a session override on a no-knob engine is not reported as an applied posture', () => {
    const { container } = render(
      <ApprovalModeChip
        engineConnectionId="kiro"
        sessionOverride="never"
        onChange={vi.fn()}
      />,
    );

    expect(container.firstChild).toBeNull();
    expect(screen.queryByText(/Never ask/)).toBeNull();
    expect(screen.queryByText(/Full access/)).toBeNull();
  });

  /**
   * archive#1010. The pill is ~150px of a 390px composer; the descriptive
   * label clipped its own caret at that width. The short form goes in the
   * pill, the full label stays on the accessible name.
   */
  test('the chip shows a short label while the accessible name keeps the full one', async () => {
    render(
      <ApprovalModeChip
        engineConnectionId="codex"
        sessionOverride="never"
        lastAppliedApprovalMode="never"
        onChange={vi.fn()}
      />,
    );

    const chip = screen.getByRole('button', { name: /^Approval mode:/ });
    expect(chip.getAttribute('aria-label')).toContain(
      'Approval mode: Full access.',
    );
    const pill = chip.querySelector('.chat-input__approval-chip-label');
    expect(pill?.textContent).toBe('Full access');
    expect(pill?.textContent).not.toContain('Never ask');
  });

  test('the default-source chip drops the redundant "— default" suffix from the pill only', async () => {
    render(
      <ApprovalModeChip
        engineConnectionId="claude"
        sessionOverride={undefined}
        onChange={vi.fn()}
      />,
    );

    const chip = screen.getByRole('button', { name: /^Approval mode:/ });
    expect(chip.getAttribute('aria-label')).toContain(
      'Approval mode: Default.',
    );
    expect(
      chip.querySelector('.chat-input__approval-chip-label')?.textContent,
    ).toBe('Default');
  });

  // WCAG 2.5.3 Label in Name: a speech-input user says what they see, so the
  // visible pill text has to appear in the accessible name. Shortening the pill
  // (archive#1010) broke this for the pending state — visible "Full access ·
  // pending" was not a substring of "Never ask (full access) — pending next
  // turn" — and no assertion noticed, because every test pinned one string or
  // the other rather than their relationship.
  for (const [name, sessionOverride, applied] of [
    ['default', undefined, undefined],
    ['override', 'auto', undefined],
    ['pending', 'never', undefined],
    // #2334: a stricter pick in flight while the engine reports full access.
    ['pending-restrict', 'ask', 'never'],
    ['refused', 'never', 'ask'],
  ] as const) {
    test(`the ${name} chip's visible text is contained in its accessible name`, () => {
      render(
        <ApprovalModeChip
          engineConnectionId="claude"
          sessionOverride={sessionOverride}
          sessionOverrideState={
            name === 'pending-restrict'
              ? 'requested'
              : name === 'refused'
                ? 'refused'
                : undefined
          }
          lastAppliedApprovalMode={applied}
          onChange={vi.fn()}
        />,
      );

      const chip = screen.getByRole('button', { name: /^Approval mode:/ });
      const visible =
        chip.querySelector('.chat-input__approval-chip-label')?.textContent ??
        '';
      expect(visible.length).toBeGreaterThan(0);
      expect((chip.getAttribute('aria-label') ?? '').toLowerCase()).toContain(
        visible.toLowerCase(),
      );
    });
  }
});

// #4518: an inherited default above the machine's managed ceiling starts the
// chat at the ceiling, so the chip shows the ceiling; a pick shows as picked.
describe('under a managed approval ceiling of Auto', () => {
  const policy = {
    organization: 'Acme',
    supportUrl: null,
    lockedSettings: [],
    limits: { maxApprovalMode: 'auto' as const },
  };
  test("an Agent's full-access default reads Auto (agent default)", () => {
    render(
      <ManagedPolicyContext.Provider value={policy}>
        <ApprovalModeChip
          engineConnectionId="claude"
          agentDefault="never"
          stationDefault="ask"
          onChange={vi.fn()}
        />
      </ManagedPolicyContext.Provider>,
    );
    expect(chipValue()).toBe('Auto (agent default)');
    expect(trigger().getAttribute('aria-label')).not.toMatch(/Full access/);
  });

  test('a Station default of full access reads Auto', () => {
    render(
      <ManagedPolicyContext.Provider value={policy}>
        <ApprovalModeChip
          engineConnectionId="codex"
          isNewSession
          stationDefault="never"
          onChange={vi.fn()}
        />
      </ManagedPolicyContext.Provider>,
    );
    expect(chipValue()).toBe('Auto');
  });
});
