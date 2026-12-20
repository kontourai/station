/** @vitest-environment jsdom */

import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { PortableDraftsMenu } from '../components/chat/PortableDraftsMenu';
import { portableDraftsStore } from '../contexts/portable-drafts-store';

describe('PortableDraftsMenu', () => {
  beforeEach(() => portableDraftsStore.clear());

  test('states dropped and unreadable image outcomes separately and restores', async () => {
    await portableDraftsStore.stash('Outcomes', 'portable text', []);
    const draft = portableDraftsStore.getSnapshot()[0];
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
});
