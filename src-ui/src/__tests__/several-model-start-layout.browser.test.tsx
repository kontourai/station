import { resolve } from 'node:path';
import { expect, test } from 'vitest';
import { resolveCssImports } from '../../../tests/helpers/css-cascade-fixture';
import { scrollBrowserFixture } from './scroll-browser-fixture';

const fixture = `
  import {createRoot} from 'react-dom/client';
  import {ExtraModelChip, SeveralModelRow} from './src-ui/src/components/chat-start/SeveralModelStartControls';
  import {StartComposer} from './src-ui/src/components/chat-start/StartComposer';
  const noop = () => {};
  createRoot(document.getElementById('root')).render(
    <StartComposer
      prompt="Tell me about this project"
      onPromptChange={noop}
      agent={{status: 'ready', needsSetup: false, label: 'Windmill', modelLabel: 'map-drafting-kit/ink-4.2-fast'}}
      project={{status: 'ready', label: 'No project', isGlobal: true}}
      onOpenAgents={noop}
      onOpenModel={noop}
      onOpenProject={noop}
      canStart
      pending={false}
      onStart={noop}
      files={{list: [], onAdd: noop, onRemove: noop}}
      voice={{state: 'idle', supported: true, onStart: noop, onStop: noop}}
      overflowActions={[{key: 'example', label: 'More settings', onSelect: noop}]}
    />
  );
`;

const severalModelsFixture = fixture.replace(
  '      canStart',
  `      startLabel="Start 4 chats"
      modelRow={(control) => <SeveralModelRow control={control} count={4} onAdd={noop} />}
      modelChips={['Model B with a long name', 'Model C with a long name', 'Model D with a long name']
        .map((label) => <ExtraModelChip key={label} label={label} onRemove={noop} />)}
      canStart`,
);

test('added model chips wrap and keep their controls reachable on a phone', async () => {
  const { browser, page, errors } = await scrollBrowserFixture(
    severalModelsFixture,
    [],
    {
      isMobile: true,
      hasTouch: true,
    },
  );
  try {
    await page.addStyleTag({
      content: resolveCssImports(resolve('src-ui/src/index.css')),
    });
    const chips = page.getByRole('group', { name: 'Chat setup' });
    const remove = chips.getByRole('button', { name: /^Remove model Model/ });
    expect(await remove.count()).toBe(3);
    const field = (await chips.boundingBox())!;
    const targets = await Promise.all(
      (await remove.all()).map((button) => button.boundingBox()),
    );
    for (const box of targets) {
      expect(box!.width).toBeGreaterThanOrEqual(44);
      expect(box!.height).toBeGreaterThanOrEqual(44);
      expect(box!.x).toBeGreaterThanOrEqual(field.x);
      expect(box!.x + box!.width).toBeLessThanOrEqual(field.x + field.width);
    }
    expect(targets[2]!.y).toBeGreaterThan(targets[0]!.y);
    await page.getByTestId('run-setup-trigger').click();
    const add = page.getByRole('button', { name: 'Add model' });
    const addBox = (await add.boundingBox())!;
    expect(await add.isDisabled()).toBe(true);
    expect(addBox.width).toBeGreaterThanOrEqual(44);
    expect(addBox.height).toBeGreaterThanOrEqual(44);
    expect(addBox.x + addBox.width).toBeLessThanOrEqual(390);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});
