import { ConnectionsProvider } from '@kontourai/station-connect';
import type { PreviewData } from '../types';
/** @vitest-environment jsdom */

import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, test, vi } from 'vitest';

const browseMock = vi.fn();
const extensionLoadStatus = vi.hoisted(() => ({
  state: 'degraded',
  failedPluginNames: [],
  failure: 'remote-isolation',
}));
vi.mock('../../../core/PluginRegistry', () => ({
  pluginRegistry: {
    subscribe: () => () => {},
    getLoadStatus: () => extensionLoadStatus,
  },
}));

vi.mock('@kontourai/station-sdk', () => ({
  useFileSystemBrowseQuery: (path?: string) => browseMock(path),
  useFeaturePreviewsQuery: () => ({ data: [] }),
  usePluginPaneAppRemovalCapability: () => ({ isPending: true }),
  usePluginPaneAppBoardsQuery: () => ({ isPending: true, isError: false }),
}));

import { PluginModalStack } from '../PluginModalStack';

/**
 * #1014 moved plugin management's folder browser to a shared component
 * (`components/modals/FolderBrowserModal`), rendered directly by
 * `PluginModalStack` — the plugin-management-owned `FolderPickerModal.tsx`
 * wrapper this file used to target was deleted (a pure classNames adapter
 * with exactly one consumer; see `scripts/proof-repo-guardrails.mjs`). These
 * tests pin plugin management's own behaviour and markup as unchanged by
 * that move, exercised through the real seam it now lives behind: the same
 * `plugins__*` classnames the page's CSS already styles, the same title id,
 * and the same navigate/select/empty/error behaviour the un-tested original
 * had.
 */

function renderFolderPicker(
  overrides: Partial<{
    onSelectFolder: (value: string) => void;
    onCloseFolderPicker: () => void;
    removeConfirm: string;
    removeReturnFocus: HTMLElement;
    removalRetainsData: boolean;
    showFolderPicker: boolean;
    previewData: PreviewData;
    onConfirmInstall: () => void;
  }> = {},
) {
  return render(
    <ConnectionsProvider>
      <PluginModalStack
        showInstallModal={false}
        showFolderPicker={overrides.showFolderPicker ?? true}
        previewData={overrides.previewData ?? null}
        previewSkips={new Set()}
        installPending={false}
        previewPending={false}
        installSource=""
        installMessage={null}
        message={null}
        removeConfirm={overrides.removeConfirm ?? null}
        removeReturnFocus={overrides.removeReturnFocus}
        removalRetainsData={overrides.removalRetainsData}
        layoutAssignment={null}
        projects={[]}
        quickProjectName=""
        selectedProjects={new Set()}
        assigningLayout={false}
        onChangeSource={vi.fn()}
        onBrowse={vi.fn()}
        onInstall={vi.fn()}
        onCloseInstall={vi.fn()}
        onSelectFolder={overrides.onSelectFolder ?? vi.fn()}
        onCloseFolderPicker={overrides.onCloseFolderPicker ?? vi.fn()}
        onClosePreview={vi.fn()}
        onToggleSkip={vi.fn()}
        onConfirmInstall={overrides.onConfirmInstall ?? vi.fn()}
        onCancelRemove={vi.fn()}
        onConfirmRemove={vi.fn()}
        onCloseLayoutAssignment={vi.fn()}
        onToggleProject={vi.fn()}
        onCreateProject={vi.fn()}
        onAddToProjects={vi.fn()}
      />
    </ConnectionsProvider>,
  );
}

describe('PluginModalStack folder picker (plugin management)', () => {
  beforeEach(() => {
    browseMock.mockReset();
  });

  test('removal confirmation explains retained data instead of claiming irreversible deletion', () => {
    renderFolderPicker({
      removeConfirm: 'fixture',
      removalRetainsData: true,
      showFolderPicker: false,
    });
    expect(
      screen.getByText(/stored data and code versions will be retained/),
    ).toBeTruthy();
    expect(screen.queryByText(/This cannot be undone/)).toBeNull();
  });

  test('returns focus to the persistent action trigger after closing removal', async () => {
    const { getByRole } = render(
      <button type="button">More plugin actions</button>,
    );
    const trigger = getByRole('button', { name: 'More plugin actions' });
    const { unmount } = renderFolderPicker({
      removeConfirm: 'fixture',
      removeReturnFocus: trigger,
      showFolderPicker: false,
    });
    const dialog = screen.getByRole('dialog', { name: 'Remove plugin' });
    await waitFor(() => expect(document.activeElement).toBe(dialog));

    unmount();

    await waitFor(() => expect(document.activeElement).toBe(trigger));
  });

  test('renders with the original plugin-management classnames', () => {
    browseMock.mockReturnValue({
      data: { path: '/tmp', entries: [{ name: 'project', isDirectory: true }] },
    });

    renderFolderPicker();

    expect(document.querySelector('.plugins__modal-overlay')).toBeTruthy();
    expect(
      document.querySelector('.plugins__modal.plugins__folder-modal'),
    ).toBeTruthy();
    expect(document.querySelector('.plugins__modal-header')).toBeTruthy();
    expect(document.querySelector('.plugins__folder-path')).toBeTruthy();
    expect(
      screen
        .getByText('project')
        .closest('button')
        ?.classList.contains('plugins__folder-entry'),
    ).toBe(true);
    expect(
      screen
        .getByText('Select This Folder')
        .classList.contains('plugins__folder-select-btn'),
    ).toBe(true);
    expect(screen.getByRole('heading', { name: 'Select Folder' }).id).toBe(
      'folder-picker-title',
    );
  });

  test('navigating, selecting, and closing still work exactly as before', () => {
    browseMock.mockImplementation((path?: string) => {
      if (path === '/tmp/project') {
        return {
          data: { path: '/tmp/project', entries: [] },
        };
      }
      return {
        data: {
          path: '/tmp',
          entries: [{ name: 'project', isDirectory: true }],
        },
      };
    });
    const onSelectFolder = vi.fn();
    const onCloseFolderPicker = vi.fn();

    renderFolderPicker({ onSelectFolder, onCloseFolderPicker });

    fireEvent.click(screen.getByText('project'));
    expect(browseMock).toHaveBeenCalledWith('/tmp/project');
    expect(screen.getByText('No subdirectories')).toBeTruthy();

    fireEvent.click(screen.getByText('Select This Folder'));
    expect(onSelectFolder).toHaveBeenCalledWith('/tmp/project');
    expect(onCloseFolderPicker).toHaveBeenCalledOnce();
  });

  test('surfaces a browse error the same way as before', () => {
    browseMock.mockReturnValue({
      data: undefined,
      isLoading: false,
      error: new Error('Permission denied'),
    });

    renderFolderPicker();

    const { classList } = screen.getByText('Try again in a moment.');
    expect(classList.contains('plugins__modal-message')).toBe(true);
    expect(classList.contains('plugins__message--error')).toBe(true);
  });
});

test.each([
  {
    name: 'prebuilt bundle',
    hasBundle: true,
    entrypoint: undefined,
    reviewExpected: true,
  },
  {
    name: 'source entrypoint',
    hasBundle: false,
    entrypoint: 'src/index.tsx',
    reviewExpected: true,
  },
  {
    name: 'built-in only',
    hasBundle: false,
    entrypoint: undefined,
    reviewExpected: false,
  },
])(
  'plugin management previews review client code only: $name',
  ({ hasBundle, entrypoint, reviewExpected }) => {
    const install = vi.fn();
    renderFolderPicker({
      showFolderPicker: false,
      onConfirmInstall: install,
      previewData: {
        valid: true,
        manifest: {
          name: 'bundle-plugin',
          version: '1.0.0',
          ...(entrypoint ? { entrypoint } : {}),
        },
        hasBundle,
        components: [],
        conflicts: [],
      },
    });
    const review = screen.queryByRole('button', { name: 'Review and enable' });
    if (reviewExpected) {
      if (!review) throw new Error('Client code access review missing');
      fireEvent.click(review);
      expect(
        screen.getByRole('dialog', { name: /Allow extensions from/ }),
      ).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: 'Not now' }));
      expect(install).not.toHaveBeenCalled();
    } else expect(review).toBeNull();
    expect(
      screen.getByRole('dialog', { name: 'Install preview' }),
    ).toBeTruthy();
  },
);
