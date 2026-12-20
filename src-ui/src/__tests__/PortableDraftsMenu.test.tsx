/** @vitest-environment jsdom */

import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { PortableDraftsMenu } from '../components/chat/PortableDraftsMenu';
import { portableDraftsStore } from '../contexts/portable-drafts-store';

describe('PortableDraftsMenu', () => {
  beforeEach(() => portableDraftsStore.clear());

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
    fireEvent.click(screen.getByRole('button', { name: /Outcomes/ }));
    expect(onRestore).toHaveBeenCalledWith(draft);
  });
});
