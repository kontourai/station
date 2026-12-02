// Runs the Windows install recipes' shapes against local stand-ins and prints
// their exit codes as JSON. Installs nothing: a local HTTP server answers, a
// stub `npm.cmd` fails, and one port is closed. Run by native-engine-installs.test.ts
// in a process of its own, because the stand-in server must keep answering
// while PowerShell runs.
import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const { vendorCommand, codexCommand } = JSON.parse(process.argv[2]);
const system = process.env.SystemRoot ?? 'C:Windows';
const powershell = join(
  system,
  'System32',
  'WindowsPowerShell',
  'v1.0',
  'powershell.exe',
);

const server = http.createServer((request, response) => {
  if (request.url === '/500') {
    response.statusCode = 500;
    response.end('boom');
  } else if (request.url === '/empty') response.end('');
  else if (request.url === '/exit3')
    response.end('Write-Output "script ran"; exit 3');
  else response.end('Write-Output "script ran"');
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const port = server.address().port;

// Windows sometimes refuses a process creation for a moment (EPERM) while it
// scans the program a second time; a short retry is the honest handling.
const start = async (command, env) => {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return spawn(powershell, ['-NoProfile', '-Command', command], {
        ...(env ? { env } : {}),
        windowsHide: true,
      });
    } catch (error) {
      if (error.code !== 'EPERM' || attempt >= 30) throw error;
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
  }
};
// Spaced out: this host's scanner refuses back-to-back process creation.
const run = async (command, env) => {
  await new Promise((resolve) => setTimeout(resolve, 1500));
  let child;
  try {
    child = await start(command, env);
  } catch (error) {
    // This host kept refusing to create the process: nothing was measured.
    return { code: null, out: '', refused: error.code };
  }
  return new Promise((resolve) => {
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (out += d));
    const timer = setTimeout(() => child.kill(), 60_000);
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, out: out.replace(/\s+/g, ' ').slice(0, 300) });
    });
  });
};
const swap = (address) =>
  vendorCommand.replace('https://claude.ai/install.ps1', address);

const results = {};
results.closedPort = await run(swap('http://127.0.0.1:9/install.ps1'));
results.http500 = await run(swap(`http://127.0.0.1:${port}/500`));
results.empty = await run(swap(`http://127.0.0.1:${port}/empty`));
results.exit3 = await run(swap(`http://127.0.0.1:${port}/exit3`));
results.ok = await run(swap(`http://127.0.0.1:${port}/ok`));

const dir = mkdtempSync(join(tmpdir(), 'recipe-probe-'));
writeFileSync(
  join(dir, 'npm.cmd'),
  '@echo off\r\necho npm failed\r\nexit /b 7\r\n',
);
const base = {
  SystemRoot: system,
  windir: system,
  ComSpec: process.env.ComSpec ?? join(system, 'System32', 'cmd.exe'),
  PATHEXT: process.env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD',
  TEMP: dir,
  TMP: dir,
};
const powershellDirectory = join(
  system,
  'System32',
  'WindowsPowerShell',
  'v1.0',
);
results.codexShimFails = await run(codexCommand, {
  ...base,
  Path: `${dir};${powershellDirectory};${join(system, 'System32')}`,
});
results.codexShimMissing = await run(codexCommand, {
  ...base,
  Path: `${powershellDirectory};${join(system, 'System32')}`,
});
server.close();
console.log(JSON.stringify(results));
