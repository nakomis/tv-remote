import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { fileKeyStore, loadConfig } from '../src/config.ts';

const TVS = join(import.meta.dirname, '../tvs.json');
const PAIR = join(import.meta.dirname, '../src/pair.ts');
const TOKEN = '0123456789abcdef'.repeat(4);

let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'tv-remote-')); });
afterEach(() => rmSync(dir, { recursive: true }));

test('the committed TV list loads, with defaults for the rest', () => {
  const config = loadConfig({ API_TOKEN: TOKEN }, TVS);
  assert.equal(config.token, TOKEN);
  assert.equal(config.port, 9140);
  assert.equal(config.stateDir, '/state');
  assert.deepEqual(config.tvs, [{
    id: 'lg', name: 'LG', type: 'lg', host: '172.29.0.19', mac: '20:28:bc:bb:5d:60',
    broadcast: '172.29.255.255', inputs: { hdmi4: 'HDMI_4', ps5: 'HDMI_3' },
  }]);
});

test('the port and state directory can be set', () => {
  const config = loadConfig({ API_TOKEN: TOKEN, PORT: '1234', STATE_DIR: dir }, TVS);
  assert.equal(config.port, 1234);
  assert.equal(config.stateDir, dir);
});

test('a missing or malformed token stops the service without being quoted', () => {
  for (const token of [undefined, '', 'hunter2', `${TOKEN}0`]) {
    assert.throws(() => loadConfig({ API_TOKEN: token }, TVS), (error: Error) =>
      /API_TOKEN/.test(error.message) && !error.message.includes('hunter2') && !error.message.includes(TOKEN));
  }
});

test('an unknown type of TV is refused', () => {
  const path = join(dir, 'tvs.json');
  writeFileSync(path, '[{"id":"x","type":"betamax"}]');
  assert.throws(() => loadConfig({ API_TOKEN: TOKEN }, path), /betamax/);
});

test('a saved key survives a restart and is private', async () => {
  assert.equal(await fileKeyStore(dir, 'lg').load(), undefined);
  await fileKeyStore(dir, 'lg').save('secret');
  assert.equal(await fileKeyStore(dir, 'lg').load(), 'secret');
  assert.equal(statSync(join(dir, 'lg.key')).mode & 0o777, 0o600);
});

test('a rejected key is set aside, not destroyed', async () => {
  const keys = fileKeyStore(dir, 'lg');
  await keys.save('secret');
  await keys.reject();
  assert.equal(await keys.load(), undefined);
  assert.equal(readFileSync(join(dir, 'lg.key.rejected'), 'utf8'), 'secret');
});

const importKey = (input: string, id = 'lg') =>
  spawnSync(process.execPath, [PAIR, id, '--import'], { input, env: { STATE_DIR: dir }, encoding: 'utf8' });

test('--import saves a trimmed key and does not print it', async () => {
  const result = importKey('  secret\n');
  assert.equal(result.status, 0, result.stderr);
  assert.equal(await fileKeyStore(dir, 'lg').load(), 'secret');
  assert.ok(!(result.stdout + result.stderr).includes('secret'));
});

test('--import refuses an empty key and keeps the old one', async () => {
  await fileKeyStore(dir, 'lg').save('secret');
  assert.notEqual(importKey('\n').status, 0);
  assert.equal(await fileKeyStore(dir, 'lg').load(), 'secret');
});

test('pairing an unknown TV fails', () => {
  assert.notEqual(importKey('secret', 'nope').status, 0);
  assert.equal(existsSync(join(dir, 'nope.key')), false);
});
