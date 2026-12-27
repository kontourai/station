import { type ChildProcess, spawn } from 'node:child_process';
import { once } from 'node:events';

/** A process that holds this home's one lock, as a running Station does. */
export async function holdStationHome(home: string): Promise<ChildProcess> {
  const child = spawn(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `import { lockHome } from ${JSON.stringify(import.meta.resolve('@kontourai/station-supervisor/home-lock'))};
       const lock = lockHome(process.argv[1]);
       console.log(lock ? 'holds' : 'refused');
       setInterval(() => lock?.intact(), 1000);`,
      home,
    ],
    { stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true },
  );
  const [said] = await once(child.stdout, 'data');
  if (!String(said).startsWith('holds')) throw new Error('the home is taken');
  return child;
}
