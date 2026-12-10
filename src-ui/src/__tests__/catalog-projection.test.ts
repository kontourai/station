import { readFileSync } from 'node:fs';
import { DEVICE_SETTINGS_REGISTRY } from '@kontourai/station-contracts/device-settings';
import { APP_SETTINGS_REGISTRY } from '@kontourai/station-contracts/settings-registry';
import { expect, test } from 'vitest';
import { PREFERENCE_DESCRIPTORS } from '../preferences/descriptors';
import {
  SETTINGS_CATALOG,
  SETTINGS_SECTIONS,
} from '../views/settings/settings-catalog';

test('legacy catalog entries retain their metadata and relative order', () => {
  const fixture = readFileSync(
    new URL(
      './fixtures/preference-catalog-before-registry.jsonl',
      import.meta.url,
    ),
    'utf8',
  )
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
  const legacy = new Set(fixture.map((row) => row.id));
  expect(SETTINGS_CATALOG.filter(({ id }) => legacy.has(id))).toEqual(fixture);
  expect(
    SETTINGS_CATALOG.filter(({ id }) => !legacy.has(id)).map(({ id }) => id),
  ).toEqual(['density', 'motion', 'chat-answer-width']);
});

test('preference identities resolve to their sections and declared storage domains', () => {
  const ids = PREFERENCE_DESCRIPTORS.map(({ id }) => id);
  expect(new Set(ids).size).toBe(ids.length);
  const sections = new Set<string>(SETTINGS_SECTIONS.map(({ id }) => id));
  for (const descriptor of PREFERENCE_DESCRIPTORS) {
    const { id, label, section, storage } = descriptor;
    expect(id).toMatch(/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/);
    expect(label, id).toMatch(/^[A-Z]/);
    expect(label.split(/\s+/).length, id).toBeLessThanOrEqual(6);
    expect(sections.has(section), id).toBe(true);
    if (storage.adapter === 'device' || storage.adapter === 'account') {
      const stored = DEVICE_SETTINGS_REGISTRY.find(
        ({ key }) => key === storage.key,
      );
      expect(stored?.scope, id).toBe(descriptor.scope);
      if (storage.path && stored) {
        const value = storage.path.reduce<unknown>(
          (parent, key) =>
            parent && Object.hasOwn(parent, key)
              ? Reflect.get(Object(parent), key)
              : undefined,
          stored.defaultValue,
        );
        if (value !== undefined) expect(descriptor.default, id).toEqual(value);
      } else if (descriptor.default !== undefined) {
        expect(descriptor.default, id).toEqual(stored?.defaultValue);
      }
    } else if (storage.adapter === 'station-config') {
      expect(
        APP_SETTINGS_REGISTRY.some(({ key }) => key === storage.key),
        id,
      ).toBe(true);
    }
  }
});
