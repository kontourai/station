/** @vitest-environment jsdom */

import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { pullRequestReferenceToken } from '../components/chat/composer-mentions';
import { PortableDraftsMenu } from '../components/chat/PortableDraftsMenu';
import { chatDraftsStore } from '../contexts/chat-drafts-store';

describe('PortableDraftsMenu', () => {
  beforeEach(() => chatDraftsStore.clearPortable());

  test('states dropped and unreadable image outcomes separately and restores', async () => {
    await chatDraftsStore.stash('Outcomes', 'portable text', []);
    const draft = chatDraftsStore.getPortableSnapshot()[0];
    draft.droppedImageNames.push('too-large.png');
    draft.unreadableImageNames.push('broken.png');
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
    fireEvent.click(screen.getByRole('button', { name: /Outcomes/ }));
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
    await chatDraftsStore.stash('Review', `look at ${token}`, []);
    render(
      <PortableDraftsMenu
        input=""
        attachments={[]}
        open={true}
        onOpenChange={() => {}}
        onRestore={vi.fn()}
      />,
    );
    const preview = screen.getByRole('button', { name: /Review/ });
    expect(preview.textContent).toContain('look at !12');
    expect(preview.textContent).not.toContain('#12');
  });
});
