import { describe, expect, test } from 'vitest';
import { agentEngineValidationFindings } from '../agent-validation.js';
import {
  deliversAuthoredToolServers,
  ENGINE_CAPABILITY_MATRICES,
} from '../engine-capability-matrix.js';
import {
  arrivingFeatureCount,
  type EngineFeature,
  type EngineFeatureId,
  engineFeatures,
  engineFeaturesBeforeAdding,
} from '../engine-features.js';

const of = (id: string, name: string, type = id) =>
  engineFeatures({ id, name, type });

const feature = (features: EngineFeature[], id: EngineFeatureId) =>
  features.find((entry) => entry.id === id);

describe('engineFeatures', () => {
  test.each(
    Object.keys(ENGINE_CAPABILITY_MATRICES).filter((id) => id !== 'station'),
  )(
    '%s: all six in order, each value its matrix cell, each gap with one sentence',
    (id) => {
      const matrix = ENGINE_CAPABILITY_MATRICES[id]!;
      const features = engineFeatures({ id, name: 'It', engineId: id });
      expect(features.map(({ id: key }) => key)).toEqual([
        'instructions',
        'tools',
        'skills',
        'commands',
        'model',
        'steering',
      ]);
      expect(
        Object.fromEntries(
          features.map((entry) => [entry.id, entry.arrival === 'arrives']),
        ),
      ).toEqual({
        instructions: matrix.systemPrompt.state !== 'unsupported',
        tools: deliversAuthoredToolServers(matrix),
        skills: matrix.skills.state !== 'unsupported',
        commands: matrix.commands.state !== 'unsupported',
        model: matrix.modelSelection.state !== 'unsupported',
        steering: matrix.durability.steerPlacement.state !== 'none',
      });
      for (const entry of features) {
        if (entry.arrival === 'arrives') {
          expect(entry).not.toHaveProperty('sentence');
          expect(entry).not.toHaveProperty('action');
        } else {
          expect(entry.sentence).toMatch(/^[A-Z].*\.$/);
        }
      }
    },
  );

  test.each([
    [
      'codex',
      "It can't look up your skills by itself. You can still call one with /.",
    ],
    ['remote-task', "It doesn't get your skills."],
  ] as const)(
    '%s explains skill delivery the same way in the editor and on the engine page',
    (id, sentence) => {
      const findings = agentEngineValidationFindings(
        ENGINE_CAPABILITY_MATRICES[id],
        { prompt: false, skills: true, tools: false, commands: false },
        'It',
      );
      expect(findings).toEqual([
        { capability: 'skills', engineId: id, message: sentence },
      ]);
      expect(
        feature(engineFeatures({ id, name: 'It', engineId: id }), 'skills'),
      ).toMatchObject({ sentence });
    },
  );

  test('instructions in the first message arrive another way and are not counted', () => {
    const codex = of('codex', 'Codex');
    expect(feature(codex, 'instructions')).toEqual({
      id: 'instructions',
      label: 'Instructions',
      arrival: 'another-way',
      sentence: 'Codex gets your instructions in your first message.',
    });
    const counted = codex.filter(({ arrival }) => arrival === 'arrives');
    expect(arrivingFeatureCount(codex)).toBe(counted.length);
    expect(counted.map(({ id }) => id)).not.toContain('instructions');
  });

  test('an engine that takes only the default Station tools does not get the tool servers', () => {
    expect(feature(of('muse', 'Muse'), 'tools')).toEqual({
      id: 'tools',
      label: 'Tools',
      arrival: 'missing',
      sentence: "Muse doesn't get your tool servers.",
    });
  });

  test("the sentences carry the connection's own name", () => {
    const kiro = engineFeatures({ id: 'kiro', name: 'Kiro', type: 'acp' });
    expect(feature(kiro, 'instructions')).toMatchObject({
      sentence: 'Kiro gets your instructions in your first message.',
    });
  });

  test("Station's own engine gets all six, named by its engine id", () => {
    const station = engineFeatures({
      id: 'station',
      name: 'Station',
      engineId: 'station',
    });
    expect(arrivingFeatureCount(station)).toBe(6);
  });

  test('before it is added, an engine shows what it gets once added over ACP', () => {
    expect(engineFeaturesBeforeAdding({ name: 'Goose' })).toEqual(
      engineFeatures({ id: 'goose', name: 'Goose', type: 'acp' }),
    );
  });

  test('an engine Station does not know gets nothing by guesswork', () => {
    expect(arrivingFeatureCount(of('other', 'Other', 'other'))).toBe(0);
  });

  test('no action is offered while none would help', () => {
    for (const id of Object.keys(ENGINE_CAPABILITY_MATRICES))
      for (const entry of engineFeatures({ id, name: 'It', engineId: id }))
        expect(entry).not.toHaveProperty('action');
  });
});
