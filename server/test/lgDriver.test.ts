import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { LgDriver, type KeyStore, type LgConfig } from '../src/lg/lgDriver.ts';
import { BUTTONS, TvOffError, type Button } from '../src/types.ts';
import { FakeTv, sleep, until } from './fakeTv.ts';

const CONFIG: LgConfig = {
  id: 'lg', name: 'LG', type: 'lg', host: '127.0.0.1', mac: '20:28:bc:bb:5d:60',
  broadcast: '127.255.255.255', inputs: { hdmi4: 'HDMI_4', ps5: 'HDMI_3' },
};
const POLL = 15;

class MemoryKeys implements KeyStore {
  key: string | undefined = 'valid-key';
  rejections = 0;
  async load() { return this.key; }
  async save(key: string) { this.key = key; }
  async reject() { this.rejections++; this.key = undefined; }
}

let tv: FakeTv;
let keys: MemoryKeys;
let driver: LgDriver;
let wakes: string[];

beforeEach(async () => {
  tv = new FakeTv();
  await tv.start();
  keys = new MemoryKeys();
  wakes = [];
  driver = new LgDriver(CONFIG, keys, {
    url: tv.url, pollMs: POLL, wakePollMs: 5, wakeTimeoutMs: 80, requestTimeoutMs: 60,
    wake: async (mac, broadcast) => { wakes.push(`${mac} ${broadcast}`); },
    log: () => {},
  });
});
afterEach(async () => {
  await driver.stop();
  await tv.stop();
});

const power = () => driver.state().power;
const turnedOn = async () => {
  driver.start();
  await until(() => power() === 'on' && driver.state().volume !== null, 'the TV to be on');
};
const sent = (uri: string) => tv.requests.filter((request) => request.uri === uri);

test('starts out off, and is on once connected', async () => {
  assert.deepEqual(driver.state(), { id: 'lg', name: 'LG', power: 'off', muted: null, volume: null });
  await turnedOn();
  assert.deepEqual(driver.state(), { id: 'lg', name: 'LG', power: 'on', muted: false, volume: 10 });
});

for (const [button, name] of [
  ['up', 'UP'], ['down', 'DOWN'], ['left', 'LEFT'], ['right', 'RIGHT'],
  ['ok', 'ENTER'], ['home', 'HOME'], ['back', 'BACK'], ['exit', 'EXIT'],
] as [Button, string][]) {
  test(`${button} presses ${name}`, async () => {
    await turnedOn();
    await driver.press(button);
    await until(() => tv.buttons.length === 1);
    assert.deepEqual(tv.buttons, [`type:button\nname:${name}\n\n`]);
  });
}

for (const [button, uri, payload] of [
  ['volume-up', 'ssap://audio/volumeUp', undefined],
  ['volume-down', 'ssap://audio/volumeDown', undefined],
  ['mute', 'ssap://audio/setMute', { mute: true }],
  ['hdmi4', 'ssap://tv/switchInput', { inputId: 'HDMI_4' }],
  ['ps5', 'ssap://tv/switchInput', { inputId: 'HDMI_3' }],
] as [Button, string, object | undefined][]) {
  test(`${button} requests ${uri}`, async () => {
    await turnedOn();
    await driver.press(button);
    assert.deepEqual(sent(uri), [{ uri, payload }]);
  });
}

test('mute unmutes when muted, even twice in quick succession', async () => {
  tv.muted = true;
  await turnedOn();
  await driver.press('mute');
  await driver.press('mute');
  assert.deepEqual(sent('ssap://audio/setMute').map((r) => r.payload), [{ mute: false }, { mute: true }]);
});

test('power turns an awake TV off', async () => {
  await turnedOn();
  tv.powerState = 'Active Standby';
  await driver.press('power');
  assert.equal(sent('ssap://system/turnOff').length, 1);
  assert.equal(power(), 'off');
  assert.deepEqual(wakes, []);
  await sleep(POLL * 3);
  assert.equal(power(), 'off');
});

test('power wakes a TV that is off, without waiting for it', async () => {
  tv.refuseConnections = true;
  driver.start();
  await driver.press('power');
  assert.equal(power(), 'waking');
  assert.equal(wakes[0], '20:28:bc:bb:5d:60 127.255.255.255');
  await driver.press('power');
  assert.equal(power(), 'waking');
  tv.refuseConnections = false;
  await until(() => power() === 'on');
});

test('a TV that never wakes goes back to off', async () => {
  tv.refuseConnections = true;
  driver.start();
  await driver.press('power');
  await until(() => power() === 'off');
});

test('a wake packet that cannot be sent is a failure, not a long wait', async () => {
  await driver.stop();
  driver = new LgDriver(CONFIG, keys, { url: tv.url, wake: async () => { throw new Error('no route'); }, log: () => {} });
  await assert.rejects(driver.press('power'), /no route/);
  assert.equal(power(), 'off');
});

test('only power works while the TV is off or waking', async () => {
  tv.refuseConnections = true;
  driver.start();
  const others = BUTTONS.filter((button) => button !== 'power');
  for (const button of others) await assert.rejects(driver.press(button), TvOffError);
  await driver.press('power');
  for (const button of others) await assert.rejects(driver.press(button), TvOffError);
});

for (const state of ['Active', 'Screen Off', 'Screen Saver', 'Something New']) {
  test(`${state} counts as on`, async () => {
    tv.powerState = state;
    await turnedOn();
  });
}
for (const state of ['Active Standby', 'Suspend', 'Power Off']) {
  test(`${state} counts as off`, async () => {
    tv.powerState = state;
    driver.start();
    await until(() => tv.registrations >= 2);
    assert.equal(power(), 'off');
  });
}

test('follows the TV being turned off and on by other means', async () => {
  await turnedOn();
  tv.powerState = 'Suspend';
  tv.emitPower();
  await until(() => power() === 'off');
  assert.deepEqual(driver.state(), { id: 'lg', name: 'LG', power: 'off', muted: null, volume: null });
  tv.powerState = 'Active';
  await until(() => power() === 'on');
});

for (const flat of [false, true]) {
  test(`follows volume and mute sent ${flat ? 'at the top level' : 'in volumeStatus'}`, async () => {
    tv.flatVolume = flat;
    await turnedOn();
    tv.volume = 23;
    tv.muted = true;
    tv.emitVolume();
    await until(() => driver.state().volume === 23);
    assert.equal(driver.state().muted, true);
  });
}

test('notices the TV coming on without a press', async () => {
  tv.refuseConnections = true;
  driver.start();
  await sleep(POLL * 2);
  assert.equal(power(), 'off');
  tv.refuseConnections = false;
  await until(() => power() === 'on');
  assert.deepEqual(wakes, []);
});

test('a dropped connection reads as off, then recovers', async () => {
  await turnedOn();
  tv.refuseConnections = true;
  tv.dropAll();
  await until(() => power() === 'off');
  tv.refuseConnections = false;
  await until(() => power() === 'on');
});

test('a TV that falls silent without hanging up reads as off', async () => {
  await turnedOn();
  tv.silent.add('ssap://com.webos.service.tvpower/power/getPowerState');
  await until(() => power() === 'off');
});

test('never prompts when there is no key, and picks up one saved later', async () => {
  keys.key = undefined;
  driver.start();
  await sleep(POLL * 6);
  assert.equal(tv.registrations, 0);
  assert.equal(tv.prompts, 0);
  keys.key = 'valid-key';
  await until(() => power() === 'on');
});

for (const prompting of [false, true]) {
  test(`gives up on a stale key the TV answers with ${prompting ? 'a prompt' : 'an error'}`, async () => {
    keys.key = 'stale';
    tv.promptForStaleKeys = prompting;
    driver.start();
    await until(() => keys.rejections === 1);
    await sleep(POLL * 6);
    assert.equal(keys.rejections, 1);
    assert.equal(tv.registrations, 1);
    assert.equal(tv.prompts, prompting ? 1 : 0);
  });
}

test('reopens the button socket after the TV drops it, pressing once', async () => {
  await turnedOn();
  await driver.press('up');
  await until(() => tv.buttons.length === 1);
  // The TV hangs up when idle, long before the next press. A press in the same
  // instant is lost: the protocol acknowledges nothing, so nobody could know.
  tv.dropPointer();
  await sleep(10);
  await driver.press('down');
  await until(() => tv.buttons.length === 2);
  await sleep(10);
  assert.deepEqual(tv.buttons.map((frame) => frame.split('\n')[1]), ['name:UP', 'name:DOWN']);
});

test('simultaneous first presses share one button socket and keep their order', async () => {
  await turnedOn();
  await Promise.all([driver.press('up'), driver.press('down'), driver.press('left')]);
  await until(() => tv.buttons.length === 3);
  assert.deepEqual(tv.buttons.map((frame) => frame.split('\n')[1]), ['name:UP', 'name:DOWN', 'name:LEFT']);
  assert.equal(tv.pointerConnections, 1);
});

test('stopping closes the connection for good', async () => {
  await turnedOn();
  await driver.stop();
  await until(() => tv.controlConnections === 0);
  await sleep(POLL * 3);
  assert.equal(tv.controlConnections, 0);
});

const replaceDriver = async (options: object) => {
  await driver.stop();
  driver = new LgDriver(CONFIG, keys, {
    url: tv.url, pollMs: POLL, wakePollMs: 5, wakeTimeoutMs: 300, requestTimeoutMs: 60,
    wake: async (mac, broadcast) => { wakes.push(`${mac} ${broadcast}`); },
    log: (line) => logged.push(line), ...options,
  });
};
let logged: string[] = [];
beforeEach(() => { logged = []; });

test('a TV that swallows connections does not slow the polling', async () => {
  await replaceDriver({ pollMs: 100, attemptTimeoutMs: 80 });
  tv.ignoreUpgrades = true;
  driver.start();
  await until(() => tv.attempts.length === 5);
  const elapsed = tv.attempts[4]! - tv.attempts[0]!;
  assert.ok(elapsed < 600, `four polls of 100 ms took ${elapsed} ms`);
});

test('a TV that ignores registration is given up on promptly', async () => {
  await replaceDriver({ attemptTimeoutMs: 30, requestTimeoutMs: 5000 });
  tv.ignoreRegistration = true;
  driver.start();
  await until(() => tv.registrations >= 2);
  tv.ignoreRegistration = false;
  await until(() => power() === 'on');
});

test('turning on again while the TV is still shutting down keeps trying', async () => {
  await turnedOn();
  await driver.press('power');
  await driver.press('power');
  // Still "Active" on its way down, so the press seems to have worked at once.
  await until(() => power() === 'on');
  wakes = [];
  tv.powerState = 'Active Standby';
  tv.emitPower();
  await until(() => power() === 'waking');
  await until(() => wakes.length > 0, 'another wake packet');
  tv.powerState = 'Active';
  await until(() => power() === 'on');
});

test('once the TV has settled, turning it off elsewhere does not wake it again', async () => {
  await replaceDriver({ wakeSettleMs: 20 });
  driver.start();
  await driver.press('power');
  await until(() => power() === 'on');
  await sleep(30);
  wakes = [];
  tv.powerState = 'Suspend';
  tv.emitPower();
  await until(() => power() === 'off');
  await sleep(POLL * 3);
  assert.equal(power(), 'off');
  assert.deepEqual(wakes, []);
});

test('pressing power off cancels the wake', async () => {
  tv.refuseConnections = true;
  driver.start();
  await driver.press('power');
  tv.refuseConnections = false;
  await until(() => power() === 'on');
  wakes = [];
  tv.powerState = 'Active Standby';
  await driver.press('power');
  await sleep(POLL * 3);
  assert.equal(power(), 'off');
  assert.deepEqual(wakes, []);
});

test('prompts once even if the rejected key cannot be set aside', async () => {
  keys.key = 'stale';
  keys.reject = async () => { throw new Error('read-only disk'); };
  tv.promptForStaleKeys = true;
  driver.start();
  await until(() => tv.prompts === 1);
  await sleep(POLL * 6);
  assert.equal(tv.prompts, 1);
  keys.key = 'valid-key';
  await until(() => power() === 'on');
});

test('a passing fault while registering does not cost the key', async () => {
  tv.registrationError = '500 internal error';
  tv.validKey = 'not yet';
  driver.start();
  await until(() => tv.registrations >= 2);
  assert.equal(keys.rejections, 0);
  tv.validKey = 'valid-key';
  await until(() => power() === 'on');
});

test('logs why it cannot connect, once per reason', async () => {
  await replaceDriver({});
  tv.registrationError = '500 internal error';
  tv.validKey = 'not yet';
  driver.start();
  await until(() => tv.registrations >= 4);
  assert.equal(logged.filter((line) => line.includes('500 internal error')).length, 1);
});

test('a button socket that opens after the TV has gone is not kept', async () => {
  await turnedOn();
  tv.holdPointers = true;
  const press = driver.press('up');
  await until(() => tv.heldPointers.length === 1);
  tv.powerState = 'Suspend';
  tv.emitPower();
  await until(() => power() === 'off');
  tv.heldPointers[0]!();
  await assert.rejects(press);
  await sleep(10);
  assert.equal(tv.pointerConnections, 0);
  assert.deepEqual(tv.buttons, []);
});
