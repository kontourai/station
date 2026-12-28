/** Starts tracking in a process of its own, for a test that ends it hard. */
import { existsSync } from 'node:fs';
import { TrackChanges } from '../../track-changes.js';

const [folder = '', stationHome = '', stopAt = ''] = process.argv.slice(2);
const changes = new TrackChanges({
  stationHome,
  workIn: async () => 'nobody',
  onStep: async (step) => {
    console.log(`at ${step}`);
    // Ended here, unless the test wants the step itself to be cut short.
    if (step === stopAt) await new Promise(() => setInterval(() => {}, 1_000));
  },
});
const offer = await changes.offer(folder);
const seen = offer.state === 'offer' ? offer.fingerprint : undefined;
console.log((await changes.start(folder, seen, async () => true)).state);
while ((await changes.offer(folder)).state === 'saving')
  await new Promise((resolve) => setTimeout(resolve, 20));
console.log(existsSync(folder) ? 'done' : 'gone');
