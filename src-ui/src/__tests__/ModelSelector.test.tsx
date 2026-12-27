// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from '@testing-library/react';
import { createRef } from 'react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

vi.mock('../contexts/ModelsContext', () => ({
  useModels: () => [],
}));
vi.mock('../contexts/ModelCapabilitiesContext', () => ({
  useModelCapabilities: () => ({}),
}));

import type { AutocompleteKeyboardController } from '../components/AutocompleteSelector';
import {
  ModelSelector,
  ModelSelectorAutocomplete,
} from '../components/ModelSelector';
import { deviceSettingsStore } from '../lib/device-settings-store';
import {
  modelPreferenceKey,
  readModelPickerPreferences,
} from '../settings/modelPickerPreferences';

beforeEach(() => {
  window.localStorage.clear();
  deviceSettingsStore.reloadFromStorage();
});
afterEach(cleanup);

describe('ModelSelector', () => {
  test('lets you pick a model from the provided catalog', () => {
    const onChange = vi.fn();
    render(
      <ModelSelector
        value=""
        onChange={onChange}
        models={[{ id: 'sonnet', name: 'Claude Sonnet', originalId: 'sonnet' }]}
      />,
    );

    fireEvent.focus(screen.getByRole('textbox'));
    fireEvent.mouseDown(screen.getByText('Claude Sonnet'));
    expect(onChange).toHaveBeenCalledWith('sonnet');
  });

  test('a model with only an id reads the same in the field, the list and as the default', () => {
    const models = [
      { id: 'scripted-long', name: 'scripted-long', originalId: '' },
      {
        id: 'zai/glm-5.3',
        name: 'zai/glm-5.3',
        originalId: 'zai/glm-5.3',
        catalogRoute: { providerId: 'zai', modelId: 'glm-5.3' },
      },
    ];
    const { rerender } = render(
      <ModelSelector
        value="scripted-long"
        onChange={vi.fn()}
        models={models}
      />,
    );
    const input = screen.getByRole<HTMLInputElement>('textbox');
    expect(input.value).toBe('Scripted Long');

    rerender(
      <ModelSelector
        value=""
        defaultModel="zai/glm-5.3"
        onChange={vi.fn()}
        models={models}
      />,
    );
    expect(input.value).toBe('GLM 5.3 (default)');
    fireEvent.focus(input);
    // The first row leaves it to the default; the model itself stays below it.
    expect(screen.getByText('GLM 5.3 (default)')).toBeTruthy();
    expect(screen.getByText('GLM 5.3')).toBeTruthy();
    fireEvent.change(input, { target: { value: 'scripted l' } });
    expect(screen.getByText('Scripted Long')).toBeTruthy();
    expect(screen.queryByText('GLM 5.3')).toBeNull();
  });

  test('two routes to one model stay apart, and the exact id finds its own', () => {
    const route = (providerId: string) => ({
      id: `${providerId}/glm-5.3`,
      name: 'GLM 5.3',
      originalId: `${providerId}/glm-5.3`,
      catalogRoute: { providerId, modelId: 'glm-5.3', displayName: 'GLM 5.3' },
    });
    const models = [route('zai'), route('openrouter')];
    const onChange = vi.fn();
    render(
      <ModelSelector value="zai/glm-5.3" onChange={onChange} models={models} />,
    );
    const input = screen.getByRole<HTMLInputElement>('textbox');
    expect(input.value).toBe('GLM 5.3 (zai/glm-5.3)');
    fireEvent.focus(input);
    expect(screen.getByText('GLM 5.3 (openrouter/glm-5.3)')).toBeTruthy();

    fireEvent.change(input, { target: { value: 'openrouter/glm-5.3' } });
    expect(screen.queryByText('GLM 5.3 (zai/glm-5.3)')).toBeNull();
    // It is offered, so it is not also taken for an id the list lacks.
    expect(screen.queryByText(/^Use /)).toBeNull();
    fireEvent.mouseDown(screen.getByText('GLM 5.3 (openrouter/glm-5.3)'));
    expect(onChange).toHaveBeenCalledWith('openrouter/glm-5.3');
  });

  test('accepts an off-catalog model id typed in (custom entry)', () => {
    const onChange = vi.fn();
    render(
      <ModelSelector
        value=""
        onChange={onChange}
        models={[{ id: 'sonnet', name: 'Claude Sonnet', originalId: 'sonnet' }]}
      />,
    );

    const input = screen.getByRole('textbox');
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: 'claude-opus-4-9' } });

    // A "Use..." option is offered for the typed id, and selecting it commits it.
    fireEvent.mouseDown(screen.getByText(/Use .claude-opus-4-9./));
    expect(onChange).toHaveBeenCalledWith('claude-opus-4-9');
  });

  test('keeps the keyboard highlight when its parent re-renders while the list is open', () => {
    const onChange = vi.fn();
    const models = [
      { id: 'haiku', name: 'Claude Haiku', originalId: 'haiku' },
      { id: 'sonnet', name: 'Claude Sonnet', originalId: 'sonnet' },
    ];
    const view = render(
      <ModelSelector value="" onChange={onChange} models={models} />,
    );

    const input = screen.getByRole('textbox');
    fireEvent.focus(input);
    // Keys belong to the field, not the window.
    fireEvent.keyDown(window, { key: 'ArrowDown' });
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    expect(input.getAttribute('aria-activedescendant')).toBe(
      screen.getAllByRole('option')[1].id,
    );
    expect(input.getAttribute('aria-controls')).toBe(
      screen.getByRole('listbox').id,
    );
    // A fresh copy of the list: the highlight must not return to the first row.
    view.rerender(
      <ModelSelector
        value=""
        onChange={onChange}
        models={models.map((model) => ({ ...model }))}
      />,
    );
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onChange).toHaveBeenCalledWith('sonnet');
  });
});

describe('/model selection', () => {
  test('shows model icons, skips unavailable routes with the keyboard and records the accepted route', () => {
    const onSelect = vi.fn();
    const keyboardController = createRef<AutocompleteKeyboardController>() as {
      current: AutocompleteKeyboardController | null;
    };
    render(
      <ModelSelectorAutocomplete
        query=""
        keyboardController={keyboardController}
        onClose={vi.fn()}
        onSelect={onSelect}
        models={[
          {
            id: 'blocked',
            name: 'Blocked route',
            providerType: 'codex',
            available: false,
            unavailableReason: 'Skills unavailable',
          },
          {
            id: 'ready',
            name: 'Ready route',
            providerId: 'claude-local',
            providerType: 'claude',
          },
        ]}
      />,
    );
    expect(screen.getByText('Skills unavailable')).toBeTruthy();
    expect(
      document.querySelectorAll('.brand-icon--codex, .brand-icon--claude'),
    ).toHaveLength(2);
    fireEvent.mouseDown(screen.getByText('Blocked route'));
    expect(onSelect).not.toHaveBeenCalled();
    fireEvent.keyDown(window, { key: 'Enter' });
    expect(onSelect).not.toHaveBeenCalled();
    act(() => {
      keyboardController.current?.('Enter');
    });
    expect(onSelect).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'ready', providerId: 'claude-local' }),
    );
    expect(readModelPickerPreferences().recents).toEqual([
      modelPreferenceKey('claude-local', 'ready'),
    ]);
  });
});

describe('/model search ranking', () => {
  test('puts the closest name first and finds a model by its route or by scattered letters', () => {
    const models = [
      { id: 'claude-haiku', name: 'Claude Haiku', providerName: 'Opus Proxy' },
      { id: 'claude-opus', name: 'Claude Opus' },
      { id: 'opus', name: 'Opus' },
      { id: 'gpt-4o', name: 'GPT-4o' },
    ];
    const titles = () =>
      screen
        .getAllByRole('option')
        .map(
          (option) =>
            models.find(
              (model) => within(option).queryByText(model.name) !== null,
            )?.name,
        );
    const view = render(
      <ModelSelectorAutocomplete
        query="opus"
        onClose={vi.fn()}
        onSelect={vi.fn()}
        models={models}
      />,
    );
    // Exact name, then a word in a name, then a route field.
    expect(titles()).toEqual(['Opus', 'Claude Opus', 'Claude Haiku']);
    view.rerender(
      <ModelSelectorAutocomplete
        query="g4"
        onClose={vi.fn()}
        onSelect={vi.fn()}
        models={models}
      />,
    );
    expect(titles()).toEqual(['GPT-4o']);
  });
});
