import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { PointerClient } from '../src/lg/pointerClient.ts';
import { FakeTv, until } from './fakeTv.ts';

let tv: FakeTv;
let pointer: PointerClient;

beforeEach(async () => {
  tv = new FakeTv();
  await tv.start();
  pointer = new PointerClient();
});
afterEach(async () => {
  pointer.close();
  await tv.stop();
});

test('sends the button frame webOS expects', async () => {
  await pointer.connect(`${tv.url}pointer`);
  await pointer.button('UP');
  await until(() => tv.buttons.length === 1);
  assert.deepEqual(tv.buttons, ['type:button\nname:UP\n\n']);
});

test('notices the TV hanging up, and refuses to send into a dead socket', async () => {
  await pointer.connect(`${tv.url}pointer`);
  assert.equal(pointer.connected, true);
  tv.dropPointer();
  await until(() => !pointer.connected);
  await assert.rejects(pointer.button('UP'));
});

test('a refused connection rejects', async () => {
  tv.refuseConnections = true;
  await assert.rejects(pointer.connect(`${tv.url}pointer`));
  assert.equal(pointer.connected, false);
});
