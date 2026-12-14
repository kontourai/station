import { buildPlugin } from '@kontourai/station-shared/build';

const result = await buildPlugin(process.cwd(), 'production');
if (!result.built) throw new Error('Missing Meeting Notes entrypoint.');
console.log('Built', result.bundlePath);
