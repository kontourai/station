/** @vitest-environment jsdom */
import type { WorkspacePaneInstanceId } from '@kontourai/station-contracts/workspace-pane';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { useEffect, useLayoutEffect, useState } from 'react';
import { afterEach, expect, test, vi } from 'vitest';
import { RequiredSlotHost } from '../RequiredSlotHost';
import { subscribeRequiredSlotFailures } from '../requiredSlotRecovery';
import { WorkspacePaneFrame } from '../WorkspacePaneFrame';

afterEach(() => {
  vi.restoreAllMocks();
});

test.each(['home', 'chat'] as const)(
  '%s resolves live availability, override removal and render failure to its default',
  (slot) => {
    const safeMode = vi.fn();
    const unsubscribe = subscribeRequiredSlotFailures(safeMode);
    try {
      const props = {
        slot,
        defaultContent: <p>Default surface</p>,
        override: {
          id: 'replacement:1',
          available: true,
          content: <p>Replacement surface</p>,
        },
      };
      const view = render(<RequiredSlotHost {...props} />);
      expect(screen.getByText('Replacement surface')).toBeTruthy();
      view.rerender(
        <RequiredSlotHost
          {...props}
          override={{ ...props.override, available: false }}
        />,
      );
      expect(screen.getByText('Default surface')).toBeTruthy();
      expect(screen.queryByText('Replacement surface')).toBeNull();
      view.rerender(<RequiredSlotHost {...props} />);
      expect(screen.getByText('Replacement surface')).toBeTruthy();
      view.rerender(<RequiredSlotHost {...props} override={undefined} />);
      expect(screen.getByText('Default surface')).toBeTruthy();
      vi.spyOn(console, 'error').mockImplementation(() => undefined);
      function Broken(): never {
        throw new Error('injected override failure');
      }
      view.rerender(
        <RequiredSlotHost
          {...props}
          override={{ ...props.override, content: <Broken /> }}
        />,
      );
      expect(screen.getByText('Default surface')).toBeTruthy();
      expect(safeMode).not.toHaveBeenCalled();
      // A new installation/consent identity recovers instead of caching the failure.
      view.rerender(
        <RequiredSlotHost
          {...props}
          override={{ ...props.override, id: 'replacement:2' }}
        />,
      );
      expect(screen.getByText('Replacement surface')).toBeTruthy();
    } finally {
      unsubscribe();
    }
  },
);

test.each(['home', 'chat'] as const)(
  '%s reports selection refusal without mounting the default',
  (slot) => {
    const signal = vi.fn();
    const unsubscribe = subscribeRequiredSlotFailures(signal);
    try {
      function UnavailableDefault(): never {
        throw new Error('must not mount an unavailable default');
      }
      const view = render(
        <RequiredSlotHost
          slot={slot}
          defaultAvailable={false}
          defaultFailureReason="selection-refused"
          defaultContent={<UnavailableDefault />}
        />,
      );
      expect(
        screen.getByText(
          `${slot === 'home' ? 'Home' : 'Inbox/Chat'}’s layout needs a renderer this version doesn’t include.`,
        ),
      ).toBeTruthy();
      // Without an action, the copy must not direct the user to a button.
      expect(view.container.textContent).not.toContain('Choose');
      expect(signal).toHaveBeenCalledExactlyOnceWith({
        slot,
        defaultFiller: `builtin:workspace-${slot}`,
        reason: 'unavailable',
      });
      // This renderer notification cannot be forged through the removed window event.
      window.dispatchEvent(
        new CustomEvent('station:required-slot-safe-mode', {
          detail: { slot },
        }),
      );
      expect(signal).toHaveBeenCalledTimes(1);
      view.rerender(
        <RequiredSlotHost
          slot={slot}
          defaultContent={<p>Default restored</p>}
        />,
      );
      expect(screen.getByText('Default restored')).toBeTruthy();
    } finally {
      unsubscribe();
    }
  },
);

test.each(['passive effect', 'layout effect', 'first update'] as const)(
  'a default filler %s crash reaches frame recovery',
  async (phase) => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    let broken = true;
    function DefaultSurface() {
      const [updated, setUpdated] = useState(false);
      useLayoutEffect(() => {
        if (broken && phase === 'layout effect') throw new Error(phase);
      }, []);
      useEffect(() => {
        if (broken && phase === 'passive effect') throw new Error(phase);
        if (broken && phase === 'first update') setUpdated(true);
      }, []);
      if (updated) throw new Error(phase);
      return <p>Default surface ready</p>;
    }
    render(
      <WorkspacePaneFrame
        instanceId={'chat' as WorkspacePaneInstanceId}
        paneName="Chat"
      >
        <RequiredSlotHost slot="chat" defaultContent={<DefaultSurface />} />
      </WorkspacePaneFrame>,
    );
    const failure = screen.getByRole('region', { name: 'Chat unavailable' });
    expect(
      within(failure).getByText(`Error: ${phase}`, { exact: false }),
    ).toBeTruthy();
    broken = false;
    fireEvent.click(within(failure).getByRole('button', { name: 'Retry' }));
    await screen.findByText('Default surface ready');
    expect(
      screen.queryByRole('region', { name: 'Chat unavailable' }),
    ).toBeNull();
  },
);
