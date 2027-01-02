/** @vitest-environment jsdom */

import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { pullRequestReferenceToken } from '../components/chat/composer-mentions';
import { PortableDraftsMenu } from '../components/chat/PortableDraftsMenu';
import { chatDraftsStore } from '../contexts/chat-drafts-store';
import { portableDraftsStore } from '../contexts/portable-drafts-store';

describe('PortableDraftsMenu', () => {
  beforeEach(() => {
    localStorage.clear();
    chatDraftsStore.setPerson(undefined);
    chatDraftsStore.setPerson('env=home|person=human:local:operator');
  });

  test('states dropped and unreadable image outcomes separately and restores', async () => {
    const images = [
      'broken.png',
      'b.png',
      'c.png',
      'd.png',
      'e.png',
      'too-large.png',
    ].map((name) => ({
      name,
      id: name,
      type: 'image/png',
      size: 1,
      data: 'YQ==',
    }));
    const draft = await portableDraftsStore.stash(
      'Outcomes',
      'portable text',
      images,
      async (image) => {
        if (image.name === 'broken.png') throw new Error('decode failed');
        return image;
      },
    );
    const onRestore = vi.fn();
    render(
      <PortableDraftsMenu
        input=""
        attachments={[]}
        open={true}
        onOpenChange={() => {}}
        onRestore={onRestore}
      />,
    );
    expect(screen.getByText('Dropped: too-large.png')).toBeTruthy();
    expect(screen.getByText('Unreadable: broken.png')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /^Outcomes/ }));
    expect(onRestore).toHaveBeenCalledWith(draft);
  });

  test('previews a GitLab merge request as !number, as the composer shows it (#4834)', async () => {
    const token = pullRequestReferenceToken({
      ref: '12',
      provider: 'gitlab',
      host: 'gitlab.com',
      repository: { owner: 'group', name: 'station' },
      url: 'https://gitlab.com/group/station/-/merge_requests/12',
      title: 'Name merge requests by their forge',
    });
    await portableDraftsStore.stash('Review', `look at ${token}`, []);
    render(
      <PortableDraftsMenu
        input=""
        attachments={[]}
        open={true}
        onOpenChange={() => {}}
        onRestore={vi.fn()}
      />,
    );
    const preview = screen.getByRole('button', { name: /^Review/ });
    expect(preview.textContent).toContain('look at !12');
    expect(preview.textContent).not.toContain('#12');
  });

  test('deletes one draft, and Undo puts it back where it was', async () => {
    for (const name of ['Third', 'Second', 'First'])
      await portableDraftsStore.stash(name, `${name} text`, []);
    render(
      <PortableDraftsMenu
        input=""
        attachments={[]}
        open={true}
        onOpenChange={() => {}}
        onRestore={vi.fn()}
      />,
    );
    const names = () =>
      portableDraftsStore.getSnapshot().map((draft) => draft.name);
    fireEvent.click(screen.getByRole('button', { name: 'Delete Second' }));
    expect(names()).toEqual(['First', 'Third']);
    // The row stays in its place, so nothing else moves.
    expect(
      screen.getAllByRole('listitem').map((row) => row.textContent),
    ).toEqual([
      expect.stringContaining('First'),
      expect.stringContaining('Deleted “Second”'),
      expect.stringContaining('Third'),
    ]);
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(names()).toEqual(['First', 'Second', 'Third']);
    expect(screen.queryByText(/Deleted/)).toBeNull();
  });
});
