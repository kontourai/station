import { readFileSync } from 'node:fs';
import { homedir, hostname, userInfo } from 'node:os';
import { join } from 'node:path';
import { addedLines } from '../test-realtime-wait-gate.mjs';
import { execFileSyncBounded, spawnSyncBounded } from './bounded-capture.mjs';

// These short labels are also ordinary words in source and documentation.
// A qualified name containing one of them is still checked.
const GENERIC = new Set([
  'server',
  'studio',
  'desktop',
  'laptop',
  'home',
  'work',
  'local',
  'localhost',
  'station',
  'kontour',
  'kontourai',
  'dev',
  'test',
  'prod',
  'main',
  'mac',
  'macbook',
  'iphone',
  'ipad',
  'windows',
  'linux',
  'github',
  'github.com',
  'gitlab.com',
  'git',
  'default',
]);

function optionalCommand(command, args) {
  const result = spawnSyncBounded(command, args, {
    encoding: 'utf8',
    timeout: 1500,
    maxBuffer: 4 * 1024 * 1024,
  });
  return result.status === 0 ? result.stdout.trim() : '';
}

function readSshConfig() {
  try {
    return readFileSync(join(homedir(), '.ssh', 'config'), 'utf8');
  } catch {
    return '';
  }
}

function readTailnet() {
  try {
    return JSON.parse(optionalCommand('tailscale', ['status', '--json']));
  } catch {
    return null;
  }
}

// Read only local metadata. Never run SSH config directives, log command
// output or write the discovered names to disk.
function localSources() {
  const computer = [hostname()];
  if (process.platform === 'darwin') {
    for (const key of ['ComputerName', 'LocalHostName'])
      computer.push(optionalCommand('/usr/sbin/scutil', ['--get', key]));
  }
  return {
    computer,
    login: userInfo().username,
    ssh: readSshConfig(),
    tailnet: readTailnet(),
  };
}

export function localNamePattern({ computer, login, ssh, tailnet }) {
  const patterns = new Set();
  function add(value) {
    if (typeof value !== 'string') return;
    const name = value.trim().replace(/\.$/, '').toLowerCase();
    if (!name || GENERIC.has(name) || !/\p{L}/u.test(name)) return;
    const parts = name.split(/[-_\s]+/).filter(Boolean);
    if (parts.length)
      patterns.add(parts.map(RegExp.escape).join('(?:[-_.\\s–]|%20|%2d)*'));
  }
  for (const name of computer) {
    add(name);
    add(name.split('.')[0]);
  }
  for (const line of ssh.split('\n')) {
    const match = /^\s*Host(?:Name)?(?:\s*=\s*|\s+)([^#]+)/i.exec(line);
    if (!match) continue;
    for (const host of match[1].trim().split(/\s+/)) {
      if (/^[\w.-]+$/.test(host)) add(host);
    }
  }
  const suffix =
    tailnet?.MagicDNSSuffix ?? tailnet?.CurrentTailnet?.MagicDNSSuffix;
  add(suffix);
  add(suffix?.replace(/\.ts\.net\.?$/i, ''));
  for (const peer of [tailnet?.Self, ...Object.values(tailnet?.Peer ?? {})]) {
    add(peer?.HostName);
    add(peer?.DNSName);
    add(peer?.DNSName?.split('.')[0]);
  }
  // A login on its own may be an ordinary first name.
  patterns.add(
    String.raw`[/\\]+(?:Users|home)[/\\]+${RegExp.escape(login)}(?=$|[^\p{L}\p{N}_.-])`,
  );
  return new RegExp(
    String.raw`(?<![\p{L}\p{N}])(?:${[...patterns].join('|')})(?![\p{L}\p{N}])`,
    'iu',
  );
}

export function localNameFindings(diff, pattern, allowed) {
  const findings = [];
  for (const { file, line, text } of addedLines(diff)) {
    if (!pattern.test(text) || allowed === `${file}:${line}`) continue;
    const path = pattern.test(file) ? '[redacted]' : file;
    findings.push(`${path}:${line}: a name of this computer`);
  }
  return findings;
}

export function checkLocalNames(base, sha) {
  const diff = execFileSyncBounded(
    'git',
    [
      'diff',
      '--no-ext-diff',
      '--no-textconv',
      '--no-color',
      '--dst-prefix=b/',
      '-M',
      '-U0',
      base,
      sha,
      '--',
    ],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
  );
  return localNameFindings(
    diff,
    localNamePattern(localSources()),
    process.env.STATION_ALLOW_LOCAL_NAME,
  );
}
