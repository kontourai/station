import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { trackTempDirs } from '../../src-server/__test-utils__/temp-dirs.js';
import { qualifyRoomCopy } from '../room-copy-platforms.mjs';

const temp = trackTempDirs();
const revision = 'a'.repeat(40);

test('a fresh room accepts only the exact signed move and keeps edits after an activation retry', async () => {
  const directory = temp('room-wire-');
  const receive = ['receive', directory, process.platform];
  await expect(qualifyRoomCopy(receive, revision)).rejects.toMatchObject({
    code: 'ENOENT',
  });
  await qualifyRoomCopy(['produce', directory], revision);
  await qualifyRoomCopy(receive, revision);
  await expect(qualifyRoomCopy(receive, 'b'.repeat(40))).rejects.toThrow(
    'Source revision mismatch',
  );
  const path = join(directory, `${process.platform}.json`);
  const packet = JSON.parse(readFileSync(path, 'utf8'));
  expect(JSON.stringify(packet)).not.toMatch(
    /credential|Bearer |secret|MachineGuid/,
  );
  const save = () => writeFileSync(path, JSON.stringify(packet));
  packet.source = process.platform === 'win32' ? 'linux' : 'win32';
  save();
  await expect(qualifyRoomCopy(receive, revision)).rejects.toThrow(
    'Source OS mismatch',
  );
  packet.source = process.platform;
  packet.frames[2].body += ' ';
  save();
  await expect(qualifyRoomCopy(receive, revision)).rejects.toMatchObject({
    code: 'writer_unavailable',
  });
});
