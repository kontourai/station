import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  parseExampleTypecheckProjects,
  runTypecheckAggregate,
  TYPECHECK_LANES,
  typecheckConcurrency,
} from '../typecheck-aggregate.mjs';

const root = resolve(import.meta.dirname, '../..');

type Tsconfig = {
  extends?: string;
  compilerOptions?: Record<string, unknown>;
  include?: string[];
  exclude?: string[];
};

function tsconfig(name: string): Tsconfig {
  return JSON.parse(readFileSync(resolve(root, name), 'utf8')) as Tsconfig;
}

/**
 * `typecheck:server` (`tsc -p tsconfig.json`) was dropped from the aggregate
 * because `typecheck:server-tests` compiles a strict superset of the same
 * program under the same options. That is only true while the two configs
 * keep this shape, so the shape is what these tests pin. If one fails, the
 * production program is no longer contained in the tests program: restore
 * the `typecheck:server` lane (and its package.json script) rather than
 * adjusting the assertion.
 */
describe('the server tests program contains the production server program', () => {
  const production = tsconfig('tsconfig.json');
  const tests = tsconfig('tsconfig.tests.json');

  it('inherits every compiler option and overrides none', () => {
    expect(tests.extends).toBe('./tsconfig.json');
    expect(tests.compilerOptions).toBeUndefined();
  });

  it('includes every production root and excludes nothing production keeps', () => {
    expect(production.include?.length).toBeGreaterThan(0);
    for (const pattern of production.include ?? [])
      expect(tests.include).toContain(pattern);
    // Anything the tests program excludes must already be excluded from the
    // production program, or a production file could drop out of both.
    for (const pattern of tests.exclude ?? [])
      expect(production.exclude).toContain(pattern);
  });

  it('runs the tests program and not the redundant production lane', () => {
    const scripts = JSON.parse(
      readFileSync(resolve(root, 'package.json'), 'utf8'),
    ).scripts as Record<string, string>;
    const ids = TYPECHECK_LANES.map((lane) => lane.id);
    expect(ids).toContain('typecheck:server-tests');
    expect(scripts['typecheck:server-tests']).toBe(
      'node scripts/tsc-slot.mjs -p tsconfig.tests.json --noEmit',
    );
    expect(ids).not.toContain('typecheck:server');
  });
});

it('keeps peak-memory compilers solo on statics while running lightweight lanes up to 2 slots, including after a failure', async () => {
  const started: string[] = [];
  const active = new Set<string>();
  let peakLightweight = 0;
  let overlapWithHeavy = 0;
  const heavy = new Set(['typecheck:server-tests', 'typecheck:ui']);
  const env = { STATION_TYPECHECK_SLOTS: '2' };
  expect(typecheckConcurrency({ env })).toBe(2);
  expect(
    typecheckConcurrency({ env: { ...env, STATION_CI_FAST_SCOPE: 'statics' } }),
  ).toBe(1);
  const ok = await runTypecheckAggregate({
    env: { ...env, STATION_CI_FAST_SCOPE: 'statics' },
    spawnFn: (_bin: string, args: string[]) => {
      const script = args[2];
      started.push(script);
      active.add(script);
      if (heavy.has(script) && active.size > 1) overlapWithHeavy += 1;
      for (const h of heavy) {
        if (active.has(h) && active.size > 1) overlapWithHeavy += 1;
      }
      if (!heavy.has(script))
        peakLightweight = Math.max(peakLightweight, active.size);
      const child = new EventEmitter();
      queueMicrotask(() => {
        active.delete(script);
        child.emit('close', script === 'typecheck:server-tests' ? 1 : 0);
      });
      return child;
    },
    log: () => {},
    logError: () => {},
  });
  expect(overlapWithHeavy).toBe(0);
  expect(peakLightweight).toBe(2);
  expect(new Set(started)).toEqual(
    new Set(TYPECHECK_LANES.map((lane) => lane.script)),
  );
  expect(started).toHaveLength(TYPECHECK_LANES.length);
  expect(ok).toBe(false);
});

it('expands typecheck:examples into parallel sub-projects and folds any failing example into typecheck:examples', async () => {
  const scripts = JSON.parse(
    readFileSync(resolve(root, 'package.json'), 'utf8'),
  ).scripts as Record<string, string>;
  const projects = parseExampleTypecheckProjects(scripts['typecheck:examples']);
  expect(projects?.length).toBeGreaterThanOrEqual(2);
  expect(parseExampleTypecheckProjects('echo custom && tsc')).toBeNull();

  const seenProjects: string[] = [];
  const errors: string[] = [];
  const ok = await runTypecheckAggregate({
    cwd: root,
    env: { STATION_TYPECHECK_SLOTS: '2', STATION_CI_FAST_SCOPE: 'statics' },
    expandExamples: true,
    spawnFn: (_bin: string, args: string[]) => {
      const child = new EventEmitter() as EventEmitter & {
        stdout: EventEmitter;
        stderr: EventEmitter;
      };
      child.stdout = new EventEmitter();
      child.stderr = new EventEmitter();
      const project = args[0] === 'scripts/tsc-slot.mjs' ? args[3] : undefined;
      if (project) seenProjects.push(project);
      queueMicrotask(() => {
        if (project === projects![1]) {
          child.stderr.emit(
            'data',
            Buffer.from(`${project}(1,1): error TS2322: fixture break\n`),
          );
          child.emit('close', 2);
        } else {
          child.emit('close', 0);
        }
      });
      return child;
    },
    log: () => {},
    logError: (line: string) => errors.push(line),
  });
  expect(ok).toBe(false);
  expect(seenProjects).toEqual(projects);
  expect(errors).toEqual([
    'FAIL: typecheck -- 1 lane(s) failed: typecheck:examples',
  ]);
});
