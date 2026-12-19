// @vitest-environment jsdom

import { fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import type { SavedCitation } from '../../../utils/citations';

const openSource = vi.hoisted(() => vi.fn());
vi.mock('../citation-navigation', () => ({
  useOpenCitationSource: () => openSource,
}));

import { CitationEditor } from '../CitationEditor';
import { ComposerMentionChips } from '../ComposerMentionChips';
import { parseComposerTokens } from '../composer-mentions';

const citation: SavedCitation = {
  version: 2,
  kind: 'citation',
  id: 'cite01abc',
  origin: 'http://station.test',
  source: 'tool',
  sessionId: 'chat-1',
  turnId: 'turn-1',
  messageId: 'answer-1',
  toolCallId: 'call-9',
  text: 'exit 1: boom',
  prefix: 'Response: ',
  suffix: '',
  start: 10,
};

afterEach(() => {
  openSource.mockClear();
});

describe('citation chips', () => {
  const value = 'Why @[q:exit 1: boom|cite01abc] ?';

  test('a chip opens its citation and its × removes only the anchor', () => {
    const onChange = vi.fn();
    const onOpen = vi.fn();
    render(
      <ComposerMentionChips
        value={value}
        onChange={onChange}
        onFocusInput={vi.fn()}
        tokens={parseComposerTokens(value)}
        citations={new Map([[citation.id, { ...citation, comment: 'why?' }]])}
        onOpenCitation={onOpen}
      />,
    );
    fireEvent.click(
      screen.getByRole('button', {
        name: 'Quote “exit 1: boom”, with a comment. Open',
      }),
    );
    expect(onOpen).toHaveBeenCalledWith('cite01abc');
    fireEvent.click(
      screen.getByRole('button', { name: 'Remove quote “exit 1: boom”' }),
    );
    expect(onChange).toHaveBeenCalledWith('Why ?');
  });

  test('an anchor whose citation is missing says so and cannot open', () => {
    render(
      <ComposerMentionChips
        value={value}
        onChange={vi.fn()}
        onFocusInput={vi.fn()}
        tokens={parseComposerTokens(value)}
        citations={new Map()}
        onOpenCitation={vi.fn()}
      />,
    );
    expect(
      (
        screen.getByRole('button', {
          name: 'Quote “exit 1: boom” lost its source',
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
  });
});

describe('CitationEditor', () => {
  function renderEditor(commentsEnabled = true) {
    const props = {
      onSave: vi.fn(),
      onRemove: vi.fn(),
      onClose: vi.fn(),
    };
    render(
      <CitationEditor
        citation={citation}
        commentsEnabled={commentsEnabled}
        {...props}
      />,
    );
    return props;
  }

  test('shows the quote in context and Enter saves a trimmed comment', () => {
    const props = renderEditor();
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText('From tool output')).toBeTruthy();
    expect(dialog.querySelector('mark')?.textContent).toBe('exit 1: boom');
    const comment = screen.getByLabelText('Comment (optional)');
    fireEvent.change(comment, { target: { value: '  explain this  ' } });
    fireEvent.keyDown(comment, { key: 'Enter' });
    expect(props.onSave).toHaveBeenCalledWith({
      ...citation,
      comment: 'explain this',
    });
    expect(props.onClose).toHaveBeenCalled();
  });

  test('Shift+Enter adds a line, and an over-long comment cannot be saved', () => {
    const props = renderEditor();
    const comment = screen.getByLabelText('Comment (optional)');
    fireEvent.keyDown(comment, { key: 'Enter', shiftKey: true });
    expect(props.onClose).not.toHaveBeenCalled();
    fireEvent.change(comment, { target: { value: 'x'.repeat(2001) } });
    expect(
      screen.getByText('Shorten the comment to 2,000 characters to save it.'),
    ).toBeTruthy();
    fireEvent.keyDown(comment, { key: 'Enter' });
    expect(props.onSave).not.toHaveBeenCalled();
    expect(props.onClose).not.toHaveBeenCalled();
    // Closing still works, and does not save what cannot be saved.
    fireEvent.click(screen.getByRole('button', { name: 'Close quote' }));
    expect(props.onClose).toHaveBeenCalled();
    expect(props.onSave).not.toHaveBeenCalled();
  });

  test('Go to source opens the cited tool output with its selector', () => {
    const props = renderEditor();
    fireEvent.click(screen.getByRole('button', { name: 'Go to source' }));
    expect(props.onClose).toHaveBeenCalled();
    expect(openSource).toHaveBeenCalledWith({
      source: 'tool',
      sessionId: 'chat-1',
      messageId: 'answer-1',
      turnId: 'turn-1',
      toolCallId: 'call-9',
      selector: citation,
    });
  });

  test('without the preview there is no comment field, and Remove still works', async () => {
    const props = renderEditor(false);
    expect(screen.queryByLabelText('Comment (optional)')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'More quote actions' }));
    fireEvent.click(
      await screen.findByRole('menuitem', { name: 'Remove from reply' }),
    );
    expect(props.onRemove).toHaveBeenCalled();
    expect(props.onSave).not.toHaveBeenCalled();
  });
});
