/**
 * #1536 B5. One session was labelled four ways at once — "Opus 5" on Home and
 * the sidebar, "claude-opus-5" in the transcript's provenance strip,
 * "Default (recommended)" on the dock header and composer chip, and
 * "Requested default · Reported claude-opus-5" on the turn row. Four surfaces,
 * four derivations, one fact.
 *
 * `modelIdentityLabel` is now the one rule; these pin the rule, and the
 * agreement block below pins that the surfaces read it rather than each other.
 */

import { describe, expect, test } from 'vitest';
import {
  chatIdentityLine,
  chatModelLabel,
} from '../components/chat-dock/chat-dock-utils';
import { getUsageModelDisplayName } from '../components/usage-stats/utils';
import {
  modelIdentityLabel,
  modelListLabels,
  modelOptionLabel,
  type SelectableModel,
  shortModelLabel,
} from '../utils/modelCapabilities';
import { defaultResolveModelLabel } from '../views/home/home-view-model';

/** The engine-default entry a Claude Code catalog actually publishes. */
const engineDefault: SelectableModel = {
  id: 'default',
  name: 'Default (recommended)',
  capabilities: {} as never,
};

const resolvedEngineDefault: SelectableModel = {
  ...engineDefault,
  resolvedModel: 'claude-opus-5',
};

const opus: SelectableModel = {
  id: 'claude-opus-5',
  name: 'Opus 5',
  originalId: 'claude-opus-5',
  capabilities: {} as never,
};

describe('modelIdentityLabel', () => {
  test('names the engine default "Default", not the catalog\'s option copy', () => {
    // "(recommended)" is real information on an OPTION and a lie about
    // identity: it tells the reader nothing about what the session runs.
    expect(modelIdentityLabel('default', [engineDefault])).toBe('Default');
  });

  test('prefers the concrete model an alias has resolved to', () => {
    expect(modelIdentityLabel('default', [resolvedEngineDefault, opus])).toBe(
      'Opus 5',
    );
  });

  test('uses structured route fields for labels and leaves an opaque selector intact', () => {
    const id = 'zai-coding-plan/glm-5.3-flash';
    const model = {
      id,
      name: id,
      catalogRoute: { providerId: 'zai-coding-plan', modelId: 'glm-5.3-flash' },
    };
    expect(modelIdentityLabel(id, [model])).toBe('GLM 5.3 Flash');
    expect(modelOptionLabel(model, true)).toBe(
      'GLM 5.3 Flash (zai-coding-plan)',
    );
    expect(modelIdentityLabel(id)).toBe(id);
    expect(model.id).toBe(id);
  });

  test('uses the catalog name for a concrete id', () => {
    expect(modelIdentityLabel('claude-opus-5', [opus])).toBe('Opus 5');
  });

  test('never hands back a bare internal id it can prettify', () => {
    expect(modelIdentityLabel('claude-opus-5')).toBe('Claude Opus 5');
    expect(modelIdentityLabel('claude-opus-5[1m]')).toBe('Claude Opus 5 (1M)');
  });

  test('says nothing was reported rather than inventing a name', () => {
    expect(modelIdentityLabel(undefined)).toBe('Model not reported');
    expect(modelIdentityLabel('   ')).toBe('Model not reported');
  });
});

/**
 * The point of the finding was not any one label but that the labels
 * DISAGREED. Each surface's own entry point is exercised here against the same
 * inputs; a surface that grows a private derivation again fails this.
 */
describe("every surface that names a session's model agrees (#1536 B5)", () => {
  const catalog = [engineDefault, opus];

  test.each([
    ['the engine default with nothing resolved', 'default', 'Default'],
    ['a concrete catalogued model', 'claude-opus-5', 'Opus 5'],
  ])('%s', (_case, modelId, expected) => {
    // Dock header identity row.
    expect(chatModelLabel(modelId, catalog)).toBe(expected);
    // Home's Continue card and the sidebar's Open chats
    // rows, through their catalog-less default (the prettified id path).
    expect(defaultResolveModelLabel(modelId)).toBe(modelIdentityLabel(modelId));
    expect(modelIdentityLabel(modelId, catalog)).toBe(expected);
  });

  test('the dock row shows nothing, rather than a claim, with no model reported', () => {
    // Its one documented departure: "Model not reported" is a claim about the
    // SESSION, which a compact identity row is not entitled to make.
    expect(chatModelLabel(undefined, catalog)).toBeNull();
    expect(defaultResolveModelLabel(undefined)).toBe('Model not reported');
  });
});

/**
 * One model, one name: the pickers read the offered entry, a line under an
 * answer often only has the id. An entry whose name is just its id gave the
 * two different names.
 */
describe('an offered name and the same id read alike', () => {
  const offered = (id: string, name = id, originalId = id) => ({
    id,
    name,
    originalId,
  });

  test.each([
    ['only its id for a name', offered('scripted-long'), 'Scripted Long'],
    [
      'the id it stands for as its name',
      offered('fast', 'claude-opus-5', 'claude-opus-5'),
      'Claude Opus 5',
    ],
    ['an empty name', offered('scripted-long', ''), 'Scripted Long'],
    ['a name of its own', offered('claude-opus-5', 'Shop Opus'), 'Shop Opus'],
    [
      'a name of its own beside a route',
      {
        ...offered('zai/glm-5.3', 'Shop GLM'),
        catalogRoute: { providerId: 'zai', modelId: 'glm-5.3' },
      },
      'Shop GLM',
    ],
    // A tag is part of which model it is, so the id is its most honest name.
    ['a tag', offered('harbor-helper:latest'), 'harbor-helper:latest'],
  ])('%s', (_case, model, expected) => {
    expect(modelOptionLabel(model)).toBe(expected);
    expect(modelIdentityLabel(model.id, [model])).toBe(expected);
    expect(chatModelLabel(model.id, [model])).toBe(expected);
    expect(getUsageModelDisplayName([model], model.id)).toBe(expected);
  });

  test('a list tells apart only two of one connection that read alike', () => {
    const zai = { ...offered('zai/glm', 'GLM'), providerId: 'code' };
    const other = { ...offered('open/glm', 'GLM'), providerId: 'code' };
    const elsewhere = { ...offered('glm', 'GLM'), providerId: 'shop' };
    const nameOf = modelListLabels([zai, other, elsewhere]);
    expect([zai, other, elsewhere].map(nameOf)).toEqual([
      'GLM · zai',
      'GLM · open',
      'GLM',
    ]);
    expect(modelListLabels([zai, elsewhere])(zai)).toBe('GLM');
    // More than the route differs, or there is none: the whole id says it.
    for (const id of ['open/x-glm', 'open/glm:free', 'glm']) {
      const twin = { ...offered(id, 'GLM'), providerId: 'code' };
      expect([zai, twin].map(modelListLabels([zai, twin]))).toEqual([
        'GLM (zai/glm)',
        `GLM (${id})`,
      ]);
    }
    const nested = { ...offered('open/z-ai/glm', 'GLM'), providerId: 'code' };
    expect(modelListLabels([zai, nested])(nested)).toBe('GLM · open/z-ai');
  });

  test('a model no longer offered keeps the readable id everywhere', () => {
    const others = [offered('claude-opus-5', 'Shop Opus')];
    expect(modelIdentityLabel('scripted-long', others)).toBe('Scripted Long');
    expect(getUsageModelDisplayName(others, 'scripted-long')).toBe(
      'Scripted Long',
    );
    expect(modelIdentityLabel('harbor-helper:latest', others)).toBe(
      'harbor-helper:latest',
    );
  });
});

/**
 * A compact identity control shows a `route/model` label as its model. The
 * composer's Agent & model control and a phone chat's identity line both read
 * this one rule.
 */
describe('the short model name a compact control shows', () => {
  test.each([
    ['a route and a model', 'zai-coding-plan/GLM-5.4', 'GLM-5.4'],
    ['a provider name and a model name', 'Z.AI Coding Plan/GLM-5.2', 'GLM-5.2'],
    ['a longer route', 'openrouter/anthropic/claude-opus-5', 'claude-opus-5'],
    [
      'a qualifier after the name',
      'zai/GLM-5.4 · OpenCode',
      'GLM-5.4 · OpenCode',
    ],
  ])('%s reads as the model', (_case, label, expected) => {
    expect(shortModelLabel(label)).toBe(expected);
  });

  test.each([
    ['a plain name', 'GPT 6.3 Astra'],
    [
      'a provider-qualified id without a slash',
      'us.anthropic.claude-sonnet-5-v1:0',
    ],
    ['spaces against the slash', 'Read / write'],
    ['an empty part', 'https://models.example/glm'],
    ['a trailing slash', 'zai-coding-plan/'],
  ])('%s is not a route and stays whole', (_case, label) => {
    expect(shortModelLabel(label, [label, 'other/GLM-5.4'])).toBe(label);
  });

  test('keeps the route when another offered model has the same name', () => {
    const offered = ['zai-coding-plan/GLM-5.4', 'opencode/glm-5.4', 'Opus 5'];
    expect(shortModelLabel('zai-coding-plan/GLM-5.4', offered)).toBe(
      'zai-coding-plan/GLM-5.4',
    );
    // A plain name is the same model name too.
    expect(shortModelLabel('zai/GLM-5.4', ['zai/GLM-5.4', 'GLM-5.4'])).toBe(
      'zai/GLM-5.4',
    );
    // The label's own entry in the list is not a second model.
    expect(
      shortModelLabel('zai-coding-plan/GLM-5.4', [
        'zai-coding-plan/GLM-5.4',
        'zai-coding-plan/GLM-4.7',
      ]),
    ).toBe('GLM-5.4');
    // Its qualifier is not part of the name being compared.
    expect(shortModelLabel('zai/GLM-5.4 · OpenCode', offered)).toBe(
      'zai/GLM-5.4 · OpenCode',
    );
  });

  test("a phone chat's identity line reads the same rule from the chat's models", () => {
    const zai = {
      id: 'zai-coding-plan/glm-5.4',
      name: 'zai-coding-plan/GLM-5.4',
    };
    const other = { id: 'opencode/glm-5.4', name: 'opencode/GLM-5.4' };
    expect(chatIdentityLine('OpenCode', zai.name, [zai, opus])).toBe(
      'OpenCode · GLM-5.4',
    );
    expect(chatIdentityLine('OpenCode', zai.name, [zai, other])).toBe(
      'OpenCode · zai-coding-plan/GLM-5.4',
    );
    expect(chatIdentityLine('Codex', 'GPT 6.3 Astra', [zai])).toBe(
      'Codex · GPT 6.3 Astra',
    );
    expect(chatIdentityLine('Codex', null)).toBe('Codex');
  });
});
