import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { parse } from 'yaml';

const FOLDER = 'scripts/desktop-scenes/windows';
const files = readdirSync(FOLDER);
const workflow = (name: string) =>
  parse(readFileSync(`.github/workflows/${name}`, 'utf8'));
const { jobs } = workflow('nightly.yml');
const job = jobs['desktop-app-start'];

describe('the installed Windows app in the Nightly', () => {
  test('every scene has its script, and every script is a scene', () => {
    expect(
      job.strategy.matrix.scene.map((name: string) => `${name}.ps1`),
    ).toEqual(files.filter((name) => name !== 'helpers.ps1').sort());
  });

  test('it takes the setup file the build has just uploaded', () => {
    const { steps } = workflow('nightly-native-stage.yml').jobs[
      'stage-windows'
    ];
    const uploaded = steps.at(-1).with;
    const taken = job.steps.find((step: { uses?: string }) =>
      step.uses?.startsWith('actions/download-artifact@'),
    ).with;
    expect(taken.name).toBe(uploaded.name);
    expect(uploaded.path).toContain('cohort-windows/');
    const file = 'station-nightly-desktop-windows-x86_64-setup.exe';
    expect(steps.map((step: { run?: string }) => step.run).join()).toContain(
      file,
    );
    expect(
      job.steps.map((step: { run?: string }) => step.run).join(),
    ).toContain(`built/cohort-windows/${file}`);
  });

  test('it can turn red, and only the retry decision waits for it', () => {
    expect(JSON.stringify(job)).not.toContain('continue-on-error');
    expect(
      Object.keys(jobs).filter((id) =>
        [jobs[id].needs].flat().includes('desktop-app-start'),
      ),
    ).toEqual(['retry']);
  });

  test('the lines it waits for are the ones the app writes', () => {
    const app = readFileSync('src-desktop/src/lib.rs', 'utf8');
    const lines = [
      ...readFileSync(join(FOLDER, 'helpers.ps1'), 'utf8').matchAll(
        /-match '(desktop startup [^']+)'/g,
      ),
    ].map(([, line]) => line!);
    expect(lines).toHaveLength(2);
    for (const line of lines) expect(app).toContain(line);
  });

  // GitHub's Linux machines have PowerShell; a computer without it skips this.
  test.skipIf(spawnSync('pwsh', ['-v'], { windowsHide: true }).status !== 0)(
    'PowerShell can read the scripts, and they refuse any other computer',
    () => {
      for (const file of files) {
        const path = join(FOLDER, file);
        const read = spawnSync(
          'pwsh',
          [
            '-NoProfile',
            '-Command',
            `$e = $null; [void][Management.Automation.Language.Parser]::ParseFile('${path}', [ref]$null, [ref]$e); $e | Out-String; exit $e.Count`,
          ],
          { encoding: 'utf8', windowsHide: true },
        );
        expect(read.status, read.stdout).toBe(0);
      }
      const refused = spawnSync(
        'pwsh',
        ['-NoProfile', '-File', join(FOLDER, 'start-twice.ps1'), 'x', 'y'],
        {
          encoding: 'utf8',
          windowsHide: true,
          env: { PATH: process.env.PATH, HOME: process.env.HOME },
        },
      );
      expect(refused.status).not.toBe(0);
      expect(refused.stdout + refused.stderr).toContain('disposable GitHub');
    },
  );
});
