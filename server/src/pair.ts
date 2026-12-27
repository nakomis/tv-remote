/**
 * Gives the service a pairing key for a TV.
 *
 *   node src/pair.ts lg            ask the TV, which shows a prompt to accept
 *   node src/pair.ts lg --import   read an existing key from standard input
 *
 * The running service picks the key up by itself within a few seconds.
 */
import { text } from 'node:stream/consumers';
import { fileKeyStore, loadTvs, stateDir } from './config.ts';
import { SsapClient } from './lg/ssapClient.ts';

const [id, flag] = process.argv.slice(2);
const tvs = loadTvs();
const tv = tvs.find((candidate) => candidate.id === id);
if (!tv || (flag !== undefined && flag !== '--import')) {
  fail(`Usage: node src/pair.ts <${tvs.map((known) => known.id).join('|')}> [--import]`);
}

let key: string;
if (flag === '--import') {
  key = (await text(process.stdin)).trim();
  if (key === '') fail('No key on standard input; nothing changed.');
} else {
  const client = new SsapClient({ url: `wss://${tv.host}:3001/` });
  try {
    key = await client.connect(undefined, () => console.log('Accept the prompt on the TV'));
  } catch (error) {
    fail(`Pairing failed: ${error instanceof Error ? error.message : error}`);
  } finally {
    client.close();
  }
}
await fileKeyStore(stateDir(process.env), tv.id).save(key);
console.log(`Saved the key for ${tv.name}.`);

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}
