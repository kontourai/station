// feed.mjs <port> <folder>: offers what <folder>/offer.json names: { version, file, signature }. Writes each download to downloads.txt.
import { appendFileSync, createReadStream, existsSync, readFileSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { basename, join } from 'node:path';
const [port, folder] = process.argv.slice(2);
createServer((request, response) => {
  const offer = existsSync(join(folder, 'offer.json')) ? JSON.parse(readFileSync(join(folder, 'offer.json'), 'utf8')) : null;
  if (!offer) return response.writeHead(204).end();
  if (request.url === '/latest.json') {
    const url = `http://127.0.0.1:${port}/${encodeURIComponent(basename(offer.file))}`;
    response.setHeader('content-type', 'application/json');
    return response.end(JSON.stringify({ version: offer.version, notes: 'Trial', pub_date: new Date().toISOString(), platforms: { 'windows-x86_64': { url, signature: offer.signature } } }));
  }
  if (request.url === `/${encodeURIComponent(basename(offer.file))}`) {
    appendFileSync(join(folder, 'downloads.txt'), `${offer.version}\n`);
    response.setHeader('content-length', statSync(offer.file).size);
    return createReadStream(offer.file).pipe(response);
  }
  response.writeHead(404).end();
}).listen(Number(port), '127.0.0.1');
