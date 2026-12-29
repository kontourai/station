// config.mjs <version> <public key file> <port> <output>: Station Nightly for Windows as .exe and .msi in one build, with updates
// from a server on this same machine. The key is made in the run and never leaves it.
import { readFileSync, writeFileSync } from 'node:fs';
const [version, key, port, output] = process.argv.slice(2);
writeFileSync(output, JSON.stringify({
  productName: 'Station Nightly', mainBinaryName: 'station-nightly', identifier: 'io.kontourai.station.nightly', version,
  bundle: { targets: ['nsis', 'msi'], createUpdaterArtifacts: true, windows: { nsis: { installMode: 'currentUser' } } },
  plugins: { updater: { pubkey: readFileSync(key, 'utf8').trim(), endpoints: [`http://127.0.0.1:${port}/latest.json`], dangerousInsecureTransportProtocol: true } },
}, null, 2));
