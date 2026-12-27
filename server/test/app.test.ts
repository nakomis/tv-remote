import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, test } from 'node:test';
import { createApp } from '../src/app.ts';
import { TvOffError, type Button, type TvDriver, type TvState } from '../src/types.ts';

const TOKEN = 'a'.repeat(64);
const STATE: TvState = { id: 'lg', name: 'LG', power: 'on', muted: false, volume: 12 };

class FakeDriver implements TvDriver {
  readonly id = 'lg';
  pressed: Button[] = [];
  failure: Error | undefined;
  state() { return STATE; }
  async press(button: Button) {
    if (this.failure) throw this.failure;
    this.pressed.push(button);
  }
  start() {}
  async stop() {}
}

let driver: FakeDriver;
let app: ReturnType<typeof createApp>;
let base: string;

beforeEach(async () => {
  driver = new FakeDriver();
  app = createApp({ drivers: [driver], token: TOKEN });
  await new Promise<void>((resolve) => app.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
});

afterEach(async () => {
  app.closeAllConnections();
  await new Promise((resolve) => app.close(resolve));
});

const auth = { authorization: `Bearer ${TOKEN}` };
const press = (body: string, headers: Record<string, string> = auth, id = 'lg') =>
  fetch(`${base}/api/tvs/${id}/press`, { method: 'POST', headers, body });

async function assertError(response: Response, status: number) {
  assert.equal(response.status, status);
  assert.equal(typeof ((await response.json()) as { error: unknown }).error, 'string');
}

test('health needs no token', async () => {
  const response = await fetch(`${base}/health`);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true });
});

test('the API refuses a missing token', async () => {
  await assertError(await fetch(`${base}/api/tvs`), 401);
  await assertError(await press('{"button":"up"}', {}), 401);
  assert.deepEqual(driver.pressed, []);
});

test('the API refuses wrong tokens of any length', async () => {
  for (const token of ['b'.repeat(64), 'short', '']) {
    await assertError(await fetch(`${base}/api/tvs`, { headers: { authorization: `Bearer ${token}` } }), 401);
  }
});

test('lists every TV and its state', async () => {
  const response = await fetch(`${base}/api/tvs`, { headers: auth });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { tvs: [STATE] });
});

test('passes a press to the TV', async () => {
  assert.equal((await press('{"button":"up"}')).status, 204);
  assert.deepEqual(driver.pressed, ['up']);
});

test('says 409 when the TV is off', async () => {
  driver.failure = new TvOffError('The TV is off');
  await assertError(await press('{"button":"up"}'), 409);
});

test('says 502 when the TV fails', async () => {
  driver.failure = new Error('socket went away');
  await assertError(await press('{"button":"up"}'), 502);
});

test('refuses unknown buttons and malformed bodies', async () => {
  for (const body of ['{"button":"sideways"}', '{"button":7}', '{}', 'null', '{"button":', '']) {
    await assertError(await press(body), 400);
  }
  assert.deepEqual(driver.pressed, []);
});

test('refuses a body over 1 KB', async () => {
  await assertError(await press(JSON.stringify({ button: 'up', padding: 'x'.repeat(1100) })), 413);
  assert.deepEqual(driver.pressed, []);
});

test('says 404 for unknown TVs and paths', async () => {
  await assertError(await press('{"button":"up"}', auth, 'nope'), 404);
  await assertError(await fetch(`${base}/api/elsewhere`, { headers: auth }), 404);
  await assertError(await fetch(`${base}/`), 404);
});
