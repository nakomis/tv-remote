import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { RejectedError, SsapClient } from '../src/lg/ssapClient.ts';
import { FakeTv, until } from './fakeTv.ts';

let tv: FakeTv;
let client: SsapClient;

beforeEach(async () => {
  tv = new FakeTv();
  await tv.start();
  client = new SsapClient({ url: tv.url, requestTimeoutMs: 60 });
});
afterEach(async () => {
  client.close();
  await tv.stop();
});

test('a valid key registers without a prompt', async () => {
  let prompted = 0;
  assert.equal(await client.connect('valid-key', () => prompted++), 'valid-key');
  assert.equal(prompted, 0);
});

test('pairing without a key prompts once and returns the new key', async () => {
  let prompted = 0;
  assert.equal(await client.connect(undefined, () => prompted++), 'valid-key');
  assert.equal(prompted, 1);
});

test('a stale key is rejected', async () => {
  await assert.rejects(client.connect('stale'), RejectedError);
});

test('only an authorisation error condemns the key', async () => {
  tv.registrationError = '500 internal error';
  await assert.rejects(client.connect('stale'), (error) => !(error instanceof RejectedError));
});

test('closing abandons a connection that is still opening', async () => {
  tv.ignoreUpgrades = true;
  const connecting = client.connect('valid-key');
  await until(() => tv.attempts.length === 1);
  client.close();
  await assert.rejects(connecting);
});

test('survives frames that are not objects', async () => {
  await client.connect('valid-key');
  for (const frame of ['null', '7', '"text"', '[]', 'not json', '{"payload":null}']) tv.sendRaw(frame);
  assert.equal((await client.request('ssap://test/first')).echo, 'ssap://test/first');
});

test('a refused connection is a failure, but not a rejection', async () => {
  tv.refuseConnections = true;
  await assert.rejects(client.connect('valid-key'), (error) => !(error instanceof RejectedError));
});

test('replies reach the request they belong to, whatever their order', async () => {
  await client.connect('valid-key');
  tv.hold = true;
  const first = client.request('ssap://test/first');
  const second = client.request('ssap://test/second');
  await until(() => tv.held.length === 2);
  tv.held[1]!();
  tv.held[0]!();
  assert.equal((await first).echo, 'ssap://test/first');
  assert.equal((await second).echo, 'ssap://test/second');
});

test('a refusal carries the reason the TV gave', async () => {
  await client.connect('valid-key');
  await assert.rejects(client.request('ssap://test/refuse'), /computer says no/);
});

test('a request the TV ignores times out', async () => {
  await client.connect('valid-key');
  tv.silent.add('ssap://test/quiet');
  await assert.rejects(client.request('ssap://test/quiet'), /in time/);
});

test('subscriptions deliver the first value and later ones', async () => {
  await client.connect('valid-key');
  const levels: number[] = [];
  client.subscribe('ssap://audio/getVolume', (payload) => levels.push(payload.volumeStatus.volume));
  await until(() => levels.length === 1);
  tv.volume = 11;
  tv.emitVolume();
  await until(() => levels.length === 2);
  assert.deepEqual(levels, [10, 11]);
});

test('a dropped socket fails pending requests and reports the loss once', async () => {
  await client.connect('valid-key');
  let closes = 0;
  client.onClose = () => closes++;
  tv.silent.add('ssap://test/quiet');
  const pending = client.request('ssap://test/quiet');
  await until(() => tv.requests.length === 1);
  tv.dropAll();
  await assert.rejects(pending, /closed/);
  await until(() => closes === 1);
  await assert.rejects(client.request('ssap://test/first'), /closed/);
  assert.equal(closes, 1);
});

test('closing on purpose is not reported as a loss', async () => {
  await client.connect('valid-key');
  let closes = 0;
  client.onClose = () => closes++;
  client.close();
  await until(() => tv.controlConnections === 0);
  assert.equal(closes, 0);
});
