import { WORKSPACE_BASIS_PANE_DESCRIPTOR } from '@kontourai/station-basis-pane/workspace-basis-pane';
import { ConnectionsProvider } from '@kontourai/station-connect';
import { WORKSPACE_FILE_PREVIEW_PANE_DESCRIPTOR } from '@kontourai/station-contracts/workspace-file-preview';
import { parseWorkspacePaneDescriptor } from '@kontourai/station-contracts/workspace-pane';
/** @vitest-environment jsdom */

import {
  fireEvent,
  render as renderView,
  screen,
  within,
} from '@testing-library/react';
import { describe, expect, test, vi } from 'vitest';
import { captureTroubleshootSeeds } from '../../components/troubleshoot/__tests__/captureTroubleshootSeeds';
import { TurnOnLayout } from '../TurnOnLayout';
import { WorkspacePaneAvailabilityList } from '../WorkspacePaneAvailabilityList';
import type { WorkspacePaneAvailabilityCatalogEntry } from '../workspacePaneAvailabilityPresentation';
import { presentWorkspacePaneAvailability } from '../workspacePaneAvailabilityPresentation';

function render(node: React.ReactNode) {
  return renderView(node, { wrapper: ConnectionsProvider });
}
const extensionLoadStatus = vi.hoisted(() => ({
  state: 'degraded',
  failedPluginNames: [],
  failure: 'remote-isolation',
}));
const layoutAction = vi.hoisted(() => ({
  mutate: vi.fn(),
  isPending: false,
  error: null as Error | null,
}));
/** The server's operator answer, which the shell has already read. */
const operator = vi.hoisted(() => ({ canManage: true as boolean | undefined }));
vi.mock('../../views/plugin-management/usePluginManagementAuthority', () => ({
  usePluginManagementAuthority: () => operator.canManage,
}));
vi.mock('@kontourai/station-sdk', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@kontourai/station-sdk')>()),
  useRegistryLayoutActionMutation: () => layoutAction,
}));
vi.mock('../../contexts/NavigationContext', () => ({
  useNavigation: () => ({ navigate: vi.fn() }),
}));
vi.mock('../../core/PluginRegistry', () => ({
  pluginRegistry: {
    subscribe: () => () => {},
    getLoadStatus: () => extensionLoadStatus,
  },
}));

function entry(
  name: string,
  availability: WorkspacePaneAvailabilityCatalogEntry['availability'],
): WorkspacePaneAvailabilityCatalogEntry {
  return {
    descriptor: {
      id: `pane.${name.toLowerCase()}` as never,
      name,
      description: `${name} description`,
    },
    instance: { instanceId: `instance.${name.toLowerCase()}` as never },
    availability,
  };
}

const available = entry('Files', {
  state: 'available',
  reason: { code: 'ready', source: 'resolver' },
});
const unavailable = entry('Preview', {
  state: 'not-configured',
  reason: { code: 'missing-project', source: 'context' },
  action: { type: 'setup', code: 'select-project' },
});
const comingSoon: WorkspacePaneAvailabilityCatalogEntry = {
  descriptor: {
    id: 'pane.preview' as never,
    name: 'Browser Preview',
    description: 'Validated local preview',
  },
  availability: {
    state: 'coming-soon',
    reason: { code: 'coming-soon', source: 'product-rollout' },
    action: { type: 'learn-more', code: 'view-rollout' },
  },
};

// A plugin may declare a pane that uses a built-in renderer.
const pluginPaneUsingFilePreviewRenderer = parseWorkspacePaneDescriptor({
  ...WORKSPACE_FILE_PREVIEW_PANE_DESCRIPTOR,
  id: 'pane:plugin%3Aacme:docs:preview',
  name: 'Acme Preview',
  provenance: { origin: 'plugin', pluginId: 'acme' },
})!;

describe('WorkspacePaneAvailabilityList', () => {
  test('opens a compact Add row and keeps setup actions separate', () => {
    const onSelect = vi.fn();
    render(
      <WorkspacePaneAvailabilityList
        entries={[available, unavailable]}
        onSelect={onSelect}
        onAction={vi.fn()}
        canExecuteAction={() => true}
      />,
    );

    const add = screen.getByRole('button', { name: 'Files Add' });
    expect(add.hasAttribute('aria-label')).toBe(false);
    fireEvent.click(add);
    expect(onSelect).toHaveBeenCalledExactlyOnceWith(available);

    const setup = screen.getByRole('button', { name: 'Preview Setup needed' });
    const setupRow = setup.closest('li') as HTMLElement;
    expect(
      within(setupRow).getByRole('button', { name: 'Select Project' }),
    ).toBeTruthy();
    expect(
      within(setupRow).queryByRole('button', { name: /Add|Open/ }),
    ).toBeNull();
  });

  test('prevents a duplicate open and allows revealing a pane in the rail', () => {
    const onSelect = vi.fn();
    const { rerender } = render(
      <WorkspacePaneAvailabilityList
        entries={[available]}
        onSelect={onSelect}
        isOpen={() => true}
      />,
    );
    const showing = screen.getByRole('button', { name: 'Files Showing' });
    expect(showing.getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(showing);
    expect(onSelect).not.toHaveBeenCalled();

    rerender(
      <WorkspacePaneAvailabilityList
        entries={[available]}
        onSelect={onSelect}
        isInRail={() => true}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Files In rail' }));
    expect(onSelect).toHaveBeenCalledExactlyOnceWith(available);
  });

  test('keeps unavailable panes focusable and exposes their bounded explanation and action', () => {
    const onSelect = vi.fn();
    const onAction = vi.fn();
    render(
      <WorkspacePaneAvailabilityList
        entries={[unavailable]}
        onSelect={onSelect}
        onAction={onAction}
        canExecuteAction={() => true}
      />,
    );

    const trigger = screen.getByRole('button', {
      name: 'Preview Setup needed',
    });
    expect(trigger.hasAttribute('disabled')).toBe(false);
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(trigger.getAttribute('aria-describedby')).toBeTruthy();

    trigger.focus();
    expect(document.activeElement).toBe(trigger);

    fireEvent.click(trigger);
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    expect(
      screen.getByText('Choose a Project before opening this pane.'),
    ).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Select Project' }));
    expect(onAction).toHaveBeenCalledWith(
      unavailable,
      unavailable.availability.action,
    );
    expect(onSelect).not.toHaveBeenCalled();
  });

  test.each([
    [
      WORKSPACE_FILE_PREVIEW_PANE_DESCRIPTOR,
      'How to open',
      'Select a file in Files to preview it.',
    ],
    [
      WORKSPACE_BASIS_PANE_DESCRIPTOR,
      'How to open',
      'Open Basis from an answer or a Task.',
    ],
    [available.descriptor, 'Details', 'This pane can’t be opened here.'],
    [
      pluginPaneUsingFilePreviewRenderer,
      'Details',
      'This pane can’t be opened here.',
    ],
  ] as const)(
    'explains %s without offering to open a missing instance',
    (descriptor, label, reason) => {
      const onSelect = vi.fn();
      render(
        <WorkspacePaneAvailabilityList
          entries={[{ descriptor, availability: available.availability }]}
          onSelect={onSelect}
        />,
      );
      const trigger = screen.getByRole('button', {
        name: `${descriptor.name} ${label}`,
      });
      trigger.focus();
      fireEvent.click(trigger);
      expect(document.activeElement).toBe(trigger);
      expect(trigger.getAttribute('aria-expanded')).toBe('true');
      expect(screen.getByText(reason).closest('[hidden]')).toBeNull();
      expect(onSelect).not.toHaveBeenCalled();
    },
  );

  test('keeps an unplaced known descriptor focusable without selecting it', () => {
    const onSelect = vi.fn();
    render(
      <WorkspacePaneAvailabilityList
        entries={[comingSoon]}
        onSelect={onSelect}
      />,
    );

    const trigger = screen.getByRole('button', {
      name: 'Browser Preview Coming soon',
    });
    trigger.focus();
    expect(document.activeElement).toBe(trigger);
    fireEvent.click(trigger);
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByText('This pane has not rolled out yet.')).toBeTruthy();
    expect(onSelect).not.toHaveBeenCalled();
  });

  test('supports touch-equivalent click activation and only disables an in-flight pane', () => {
    const onSelect = vi.fn();
    const { rerender } = render(
      <WorkspacePaneAvailabilityList
        entries={[unavailable]}
        onSelect={onSelect}
        onAction={vi.fn()}
        canExecuteAction={() => true}
      />,
    );
    const trigger = screen.getByRole('button', {
      name: 'Preview Setup needed',
    });

    fireEvent.pointerDown(trigger, { pointerType: 'touch' });
    fireEvent.click(trigger);
    expect(trigger.getAttribute('aria-expanded')).toBe('true');

    rerender(
      <WorkspacePaneAvailabilityList
        entries={[unavailable]}
        onSelect={onSelect}
        onAction={vi.fn()}
        canExecuteAction={() => true}
        isPending={() => true}
      />,
    );
    expect(
      (
        screen.getByRole('button', {
          name: 'Preview Setup needed',
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
  });

  test('a pane someone turned off says so with its reason, and turns its layout on when it has one', () => {
    const off = {
      state: 'not-configured' as const,
      reason: {
        code: 'distribution-disabled' as const,
        source: 'distribution-policy' as const,
      },
      action: { type: 'setup' as const, code: 'enable-distribution' as const },
    };
    const layout = { id: 'plugin:review:parity', name: 'Stack Parity' };
    const props = {
      onSelect: vi.fn(),
      onAction: vi.fn(() => ''),
      canExecuteAction: () => true,
    };
    const { rerender } = render(
      <WorkspacePaneAvailabilityList
        entries={[{ ...entry('Notes', off), layout }]}
        {...props}
      />,
    );
    expect(screen.queryByText('Setup needed')).toBeNull();
    expect(screen.getByText('Turned off')).toBeTruthy();
    // In plain sight: nothing to unfold.
    expect(
      screen.getByText('It comes with the layout Stack Parity.'),
    ).toBeTruthy();
    fireEvent.click(
      screen.getByRole('button', { name: 'Turn on Stack Parity' }),
    );
    expect(layoutAction.mutate).toHaveBeenCalledWith({
      id: 'plugin:review:parity',
      action: 'enable',
    });

    // Its plugin or Kit declares it: there is no layout to turn on.
    rerender(
      <WorkspacePaneAvailabilityList
        entries={[entry('Alone', off)]}
        {...props}
      />,
    );
    expect(screen.getByText('Turned off')).toBeTruthy();
    expect(
      screen.getByText('That applies to this whole Station.'),
    ).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
  });

  test.each([
    ['someone who is not the operator', false],
    ['anyone while the operator answer is unknown', undefined],
  ] as const)(
    '%s is not offered Turn on, which only the operator may do',
    (_who, canManage) => {
      operator.canManage = canManage;
      try {
        render(
          <TurnOnLayout
            layout={{ id: 'plugin:review:parity', name: 'Stack Parity' }}
          >
            It comes with a layout.
          </TurnOnLayout>,
        );
        expect(screen.queryByRole('button')).toBeNull();
      } finally {
        operator.canManage = true;
      }
    },
  );

  test('says why a layout could not be turned on', () => {
    layoutAction.error = new Error('offline');
    render(
      <TurnOnLayout
        layout={{ id: 'plugin:review:parity', name: 'Stack Parity' }}
      >
        It comes with a layout.
      </TurnOnLayout>,
    );
    expect(screen.getByRole('status').textContent).not.toBe('');
    layoutAction.error = null;
  });

  test('maps bounded state, reason, and action codes without host diagnostics', () => {
    expect(presentWorkspacePaneAvailability(unavailable.availability)).toEqual({
      state: 'not-configured',
      stateLabel: 'Setup needed',
      reasonCode: 'missing-project',
      reasonLabel: 'Choose a Project before opening this pane.',
      action: { type: 'setup', code: 'select-project' },
      actionLabel: 'Select Project',
    });
  });

  // #4470.
  test('a temporarily unavailable pane offers Troubleshoot seeded with its reason', () => {
    window.history.pushState({}, '', '/projects/demo/panes/preview');
    const outage = entry('Live preview', {
      state: 'temporarily-unavailable',
      reason: { code: 'health-unavailable', source: 'health' },
    });
    const capture = captureTroubleshootSeeds();
    try {
      render(
        <WorkspacePaneAvailabilityList
          entries={[outage, unavailable]}
          onSelect={vi.fn()}
        />,
      );
      // Offered beside the reason, once the state badge is expanded. Only
      // the outage offers it; the setup-needed card does not.
      fireEvent.click(screen.getByRole('button', { name: /Preview/ }));
      fireEvent.click(screen.getByRole('button', { name: /Live preview/ }));
      const buttons = screen.getAllByRole('button', { name: 'Troubleshoot' });
      expect(buttons).toHaveLength(1);
      expect(
        buttons[0]!.closest('.workspace-pane-availability-list__explanation'),
      ).not.toBeNull();
      fireEvent.click(buttons[0]!);
      expect(capture.seeds).toEqual([
        {
          route: '/projects/demo/panes/preview',
          errorSummary:
            'pane-health-unavailable: Live preview: The pane is temporarily unavailable. Try again shortly.',
        },
      ]);
    } finally {
      capture.stop();
      window.history.pushState({}, '', '/');
    }
  });

  test('a pane withheld by extension access or still loading does not offer Troubleshoot', () => {
    const gated = {
      ...entry('Remote review', {
        state: 'temporarily-unavailable' as const,
        reason: { code: 'renderer-missing' as const, source: 'renderer' },
      }),
      rendererGate: 'remote-isolation' as const,
    };
    const loading = {
      ...entry('Loading pane', {
        state: 'temporarily-unavailable' as const,
        reason: { code: 'renderer-missing' as const, source: 'renderer' },
      }),
      rendererResolution: 'pending' as const,
    };
    render(
      <WorkspacePaneAvailabilityList
        entries={[gated, loading]}
        onSelect={vi.fn()}
        onReviewExtensions={vi.fn()}
      />,
    );
    for (const name of [/Remote review/, /Loading pane/]) {
      const toggle = screen.queryByRole('button', { name });
      if (toggle) fireEvent.click(toggle);
    }
    expect(screen.queryByRole('button', { name: 'Troubleshoot' })).toBeNull();
  });

  test('offers in-place access review only for a renderer absence', () => {
    const onReviewExtensions = vi.fn();
    const rendererMissing = {
      ...entry('Remote review', {
        state: 'temporarily-unavailable' as const,
        reason: { code: 'renderer-missing' as const, source: 'renderer' },
        action: {
          type: 'learn-more' as const,
          code: 'view-renderer-requirements' as const,
        },
      }),
      rendererGate: 'remote-isolation' as const,
    };
    render(
      <WorkspacePaneAvailabilityList
        entries={[rendererMissing, unavailable]}
        onSelect={vi.fn()}
        onReviewExtensions={onReviewExtensions}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: /Remote review/ }));
    expect(screen.getByText('Extensions are off on this device')).toBeTruthy();
    expect(screen.queryByText('Temporarily unavailable')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Review and enable' }));
    expect(onReviewExtensions).toHaveBeenCalledOnce();

    expect(
      presentWorkspacePaneAvailability(rendererMissing.availability)
        .reasonLabel,
    ).toBe('The pane renderer is currently unavailable.');
  });

  test('offers access review without a host callback before a competing retry', () => {
    const onAction = vi.fn(() => 'Checking which panes are available…');
    const gated = {
      ...entry('Remote retry', {
        state: 'temporarily-unavailable' as const,
        reason: { code: 'renderer-missing' as const, source: 'renderer' },
        action: {
          type: 'retry' as const,
          code: 'retry-availability-check' as const,
        },
      }),
      rendererGate: 'remote-isolation' as const,
    };
    render(
      <WorkspacePaneAvailabilityList
        entries={[gated]}
        onSelect={vi.fn()}
        onAction={onAction}
        canExecuteAction={() => true}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: /Remote retry/ }));
    expect(screen.getByText('Extensions are off on this device')).toBeTruthy();
    expect(
      screen.getByRole('button', { name: 'Review and enable' }),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Review and enable' }));
    expect(
      screen.getByRole('dialog', { name: /Allow extensions from/ }),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Not now' }));
    expect(screen.queryByRole('button', { name: 'Check again' })).toBeNull();
    expect(onAction).not.toHaveBeenCalled();
  });

  test('preserves sibling details and keyboard focus while extension access changes', () => {
    const remote = entry('Remote', {
      state: 'temporarily-unavailable',
      reason: { code: 'renderer-missing', source: 'renderer' },
    });
    const onSelect = vi.fn();
    const list = (blocked: boolean) => (
      <WorkspacePaneAvailabilityList
        entries={[
          unavailable,
          {
            ...remote,
            ...(blocked ? { rendererGate: 'remote-isolation' as const } : {}),
          },
        ]}
        onSelect={onSelect}
      />
    );
    const { rerender } = render(list(false));
    const details = screen.getByRole('button', {
      name: 'Preview Setup needed',
    });
    fireEvent.click(details);
    details.focus();

    for (const blocked of [true, false]) {
      rerender(list(blocked));
      expect(document.activeElement).toBe(details);
      expect(
        screen
          .getByRole('button', { name: 'Preview Setup needed' })
          .getAttribute('aria-expanded'),
      ).toBe('true');
      expect(
        screen
          .getByText('Choose a Project before opening this pane.')
          .closest('[hidden]'),
      ).toBeNull();
    }
  });

  test('a pane whose app is turned off links to the app, for whoever can turn it on', () => {
    const off = {
      ...entry('Reports', {
        state: 'temporarily-unavailable' as const,
        reason: { code: 'renderer-missing' as const, source: 'renderer' },
      }),
      rendererGate: 'app-off' as const,
      app: 'related reports',
    };
    const list = () => (
      <WorkspacePaneAvailabilityList entries={[off]} onSelect={vi.fn()} />
    );
    const { container, rerender } = render(list());
    expect(container.textContent).toContain(
      'Reports: Turned offYou can turn it on in Apps › Library.',
    );
    expect(
      screen.getByRole('link', { name: 'Apps › Library' }).getAttribute('href'),
    ).toBe('/apps/library/related%20reports');
    operator.canManage = false;
    try {
      rerender(list());
      expect(container.textContent).toContain(
        'Reports: Turned offThe operator of this Station can turn it on.',
      );
      expect(screen.queryByRole('link')).toBeNull();
    } finally {
      operator.canManage = true;
    }
  });

  test.each([
    [
      'with a remote-extension gate',
      'remote-isolation',
      'Extensions are off on this device',
    ],
    [
      'without a remote-extension gate',
      undefined,
      'The pane renderer has not been confirmed.',
    ],
  ] as const)(
    'presents renderer-unknown %s truthfully',
    (_name, rendererGate, copy) => {
      const unknown = {
        ...entry('Unknown renderer', {
          state: 'temporarily-unavailable' as const,
          reason: { code: 'renderer-unknown' as const, source: 'renderer' },
        }),
        ...(rendererGate ? { rendererGate } : {}),
      };
      render(
        <WorkspacePaneAvailabilityList
          entries={[unknown]}
          onSelect={vi.fn()}
        />,
      );

      fireEvent.click(screen.getByRole('button', { name: /Unknown renderer/ }));
      expect(screen.getByText(copy)).toBeTruthy();
    },
  );

  test.each([
    [
      'rollout unknown',
      {
        state: 'unsupported',
        reason: { code: 'rollout-unknown', source: 'product-rollout' },
        action: { type: 'learn-more', code: 'view-rollout' },
      },
      'This pane’s rollout status has not been confirmed.',
      'Learn about rollout',
    ],
    [
      'distribution policy unknown',
      {
        state: 'not-configured',
        reason: {
          code: 'distribution-policy-unknown',
          source: 'distribution-policy',
        },
        action: { type: 'learn-more', code: 'view-distribution-policy' },
      },
      'This pane’s distribution policy has not been confirmed.',
      'View distribution policy',
    ],
  ] as const)(
    'presents truthful %s copy',
    (_name, availability, reasonLabel, actionLabel) => {
      expect(presentWorkspacePaneAvailability(availability)).toMatchObject({
        reasonLabel,
        actionLabel,
      });
    },
  );

  /**
   * #1536 H1: a loading state labelled as an outage. On every cold load a
   * plugin pane read "Temporarily unavailable" for 3–10 seconds before
   * flipping to "Available" — the renderer had not arrived yet, which the
   * resolver cannot distinguish from a renderer that is gone.
   */
  describe('a renderer fact that has not settled', () => {
    const loading: WorkspacePaneAvailabilityCatalogEntry = {
      descriptor: {
        id: 'pane.remote-review' as never,
        name: 'Remote review',
        description: 'A plugin-hosted pane',
      },
      availability: {
        state: 'temporarily-unavailable',
        reason: { code: 'renderer-missing', source: 'renderer' },
        action: { type: 'retry', code: 'retry-availability-check' },
      },
      rendererResolution: 'pending',
    };

    test('reads as loading, not as an outage, and offers no retry', () => {
      render(
        <WorkspacePaneAvailabilityList
          entries={[loading]}
          onSelect={vi.fn()}
          onAction={vi.fn()}
        />,
      );

      expect(screen.getByText('Loading…')).toBeTruthy();
      expect(screen.queryByText('Temporarily unavailable')).toBeNull();
      expect(screen.queryByRole('button', { name: 'Check again' })).toBeNull();
    });

    test('still names a refusal the resolver already settled', () => {
      // The pending fact must not swallow a reason the reader can act on:
      // this pane is refused for a missing Project, which is known.
      render(
        <WorkspacePaneAvailabilityList
          entries={[{ ...unavailable, rendererResolution: 'pending' }]}
          onSelect={vi.fn()}
          onAction={vi.fn()}
        />,
      );

      expect(screen.getByText('Setup needed')).toBeTruthy();
      expect(screen.queryByText('Loading…')).toBeNull();
    });
  });
});
