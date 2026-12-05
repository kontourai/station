// @vitest-environment jsdom

import { render, screen } from '@testing-library/react';
import { describe, expect, test, vi } from 'vitest';
import { ProjectKnowledgeScanModal } from '../ProjectKnowledgeScanModal';

function renderModal(searchOn: boolean) {
  return render(
    <ProjectKnowledgeScanModal
      projectWorkingDirectory="/work/alpha"
      searchOn={searchOn}
      scanInclude=""
      scanExclude=""
      scanning={false}
      onClose={vi.fn()}
      onScan={vi.fn()}
      onScanIncludeChange={vi.fn()}
      onScanExcludeChange={vi.fn()}
    />,
  );
}

describe('ProjectKnowledgeScanModal', () => {
  test('says what the scan leaves out and when it reads a file again', () => {
    renderModal(true);

    const warning = document.querySelector('.project-page__scan-warning');
    expect(warning?.textContent).toContain(
      "It leaves out hidden files and folders, build folders and what your .gitignore names, and reads a file again only when it has changed since it was indexed. Folders whose .gitignore Station can't use are left out.",
    );
  });

  test('promises search only when a search model is on', () => {
    const { unmount } = renderModal(true);
    expect(
      document.querySelector('.project-page__scan-warning')?.textContent,
    ).toContain('Agents can then search what it adds.');
    unmount();

    renderModal(false);
    const text =
      document.querySelector('.project-page__scan-warning')?.textContent ?? '';
    expect(text).toContain('Search is off');
    expect(text).not.toMatch(/embedded for semantic search/);
    expect(text).not.toContain('Agents can then search');
  });

  test('keeps the long guidance in the wrapping hint, not in a placeholder an input would clip', () => {
    renderModal(true);

    const exclude = screen.getByLabelText(/Exclude patterns/);
    expect(exclude.getAttribute('placeholder')).toBe(
      'Leave empty to add no more',
    );
    expect(
      screen.getByText(
        /comma-separated globs, e\.g\. \*\*\/\*\.test\.ts\. Hidden files, build\s+folders and what \.gitignore names are already left out\./,
      ),
    ).toBeTruthy();
  });
});
