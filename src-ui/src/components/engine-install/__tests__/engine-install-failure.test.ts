import type { EngineInstallFailure } from '@kontourai/station-contracts/acp';
import { describe, expect, test } from 'vitest';
import { describeInstallFailure } from '../engine-install-failure';

function words(failure: EngineInstallFailure) {
  return describeInstallFailure({
    failure,
    engineName: 'Codex',
    hostName: 'Studio Mac',
  });
}

describe('describeInstallFailure', () => {
  test('a missing npm names the computer and points at Node.js', () => {
    const result = words({ kind: 'missing-node', tool: 'npm', exitCode: 127 });
    expect(result.title).toBe(
      'Codex wasn’t installed: Studio Mac doesn’t have npm',
    );
    expect(result.nodeDownload).toBe('https://nodejs.org/en/download');
  });

  test('a missing node says Node.js, and no download is offered for another program', () => {
    expect(
      words({ kind: 'missing-node', tool: 'node', exitCode: 1 }).title,
    ).toContain('doesn’t have Node.js');
    const curl = words({ kind: 'missing-tool', tool: 'curl', exitCode: 127 });
    expect(curl.title).toBe(
      'Codex wasn’t installed: Studio Mac doesn’t have curl',
    );
    expect(curl.nodeDownload).toBeUndefined();
  });

  test('network and permission failures name their cause and their remedy', () => {
    const network = words({ kind: 'network', exitCode: 6 });
    expect(network.title).toContain('couldn’t reach the download');
    expect(network.body).toBe(
      'Check Studio Mac’s internet connection and proxy settings, then try again.',
    );
    const permissions = words({ kind: 'permissions', exitCode: 1 });
    expect(permissions.title).toBe(
      'Codex wasn’t installed: the installer couldn’t write to its install folder',
    );
    expect(permissions.body).toBe(
      'The account Station runs as on Studio Mac can’t write there. Install into a folder that account owns (for npm, set its prefix), then try again.',
    );
    // Nothing here tells a person to loosen a system folder.
    expect(permissions.body).not.toMatch(/write access|chmod|sudo|chown/i);
  });

  test('an installer that asked says so and sends the person to the install guide', () => {
    const asked = words({ kind: 'needs-answer', exitCode: null });
    expect(asked.title).toBe(
      'Codex wasn’t installed: the installer asked a question',
    );
    expect(asked.body).toBe(
      'Station stopped it, since nobody can answer here. The question is at the end of what it printed.',
    );
    expect(asked.installGuide).toBe(true);
  });

  test('a script PowerShell will not run names the program and sends the person to the install guide', () => {
    const blocked = words({ kind: 'script-blocked', tool: 'npm', exitCode: 1 });
    expect(blocked.title).toBe(
      'Codex wasn’t installed: PowerShell on Studio Mac won’t run npm’s script',
    );
    expect(blocked.installGuide).toBe(true);
    expect(blocked.body).toBe(
      'Windows on Studio Mac is set to block PowerShell scripts, and Station leaves that setting alone. Use the install guide, or choose another engine.',
    );
    expect(blocked.body).not.toMatch(/Set-ExecutionPolicy|Bypass/i);
    expect(words({ kind: 'script-blocked', exitCode: 1 }).title).toContain(
      'won’t run a script the installer needs',
    );
  });

  test('an unknown stop reads "Installer stopped" with its exit code, or without one', () => {
    expect(words({ kind: 'stopped', exitCode: 3 }).title).toBe(
      'Codex wasn’t installed: the installer stopped (exit 3)',
    );
    expect(words({ kind: 'stopped', exitCode: null }).title).toBe(
      'Codex wasn’t installed: the installer stopped',
    );
  });
});
