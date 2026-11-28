// @vitest-environment jsdom
/**
 * The first-run Home arrangement of the start composer: the lede sits directly
 * under the heading, the project picker sits in the composer bar beside attach
 * and voice, and the "Runs on" row is left out when nothing else can be chosen.
 * Every other start (New chat, a Project page) keeps its arrangement.
 */
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';

vi.mock('../../../hooks/useIsMobile', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../hooks/useIsMobile')>()),
  useDockSlotDevice: () => ({ viewportWidth: 1280, coarsePointer: false }),
}));

const { StartComposer } = await import('../StartComposer');

afterEach(cleanup);

function renderComposer(
  extra: Partial<React.ComponentProps<typeof StartComposer>> = {},
) {
  return render(
    <StartComposer
      prompt=""
      onPromptChange={() => undefined}
      heading="Start your first conversation"
      headingLevel={1}
      lede="Station found two coding engines on Studio Mac, both signed in. You can start right away."
      agent={{ status: 'ready', needsSetup: false }}
      onOpenAgents={() => undefined}
      project={{ status: 'ready', label: 'No project', isGlobal: true }}
      onOpenProject={() => undefined}
      stationControl={<span>Runs on Studio Mac</span>}
      canStart={false}
      pending={false}
      onStart={() => undefined}
      {...extra}
    />,
  );
}

describe('StartComposer, first-run arrangement', () => {
  test('puts the lede under the heading and the project picker in the composer bar', () => {
    const { container } = renderComposer({ firstRun: true });
    const destination = container.querySelector(
      '.start-composer__destination',
    ) as HTMLElement;
    // Heading then lede, and no project control up there.
    expect(destination.firstElementChild?.tagName).toBe('H1');
    expect(
      destination.querySelector('.start-composer__lede')?.textContent,
    ).toContain('Station found two coding engines on Studio Mac');
    expect(destination.querySelector('.start-composer__project')).toBeNull();
    // The project picker is in the bar, with attach and voice.
    const tools = container.querySelector(
      '.start-composer__tools',
    ) as HTMLElement;
    expect(tools.querySelector('.start-composer__project')?.textContent).toBe(
      'No project',
    );
    expect(
      container
        .querySelector('form')
        ?.classList.contains('start-composer--first-run'),
    ).toBe(true);
  });

  test('leaves out the Runs on row only when asked, and keeps it otherwise', () => {
    const hidden = renderComposer({ firstRun: true, hideLocation: true });
    expect(screen.queryByText('Runs on Studio Mac')).toBeNull();
    hidden.unmount();
    renderComposer({ firstRun: true });
    expect(screen.getByText('Runs on Studio Mac')).toBeTruthy();
  });

  test('any other start keeps the project in the heading area and no lede', () => {
    const { container } = renderComposer({ lede: undefined });
    const destination = container.querySelector(
      '.start-composer__destination',
    ) as HTMLElement;
    expect(
      destination.querySelector('.start-composer__project'),
    ).not.toBeNull();
    expect(container.querySelector('.start-composer__lede')).toBeNull();
    expect(
      container
        .querySelector('form')
        ?.classList.contains('start-composer--first-run'),
    ).toBe(false);
  });
});
