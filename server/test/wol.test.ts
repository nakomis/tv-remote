import assert from 'node:assert/strict';
import { test } from 'node:test';
import { magicPacket, wake } from '../src/wol.ts';

const MAC = '20:28:bc:bb:5d:60';

test('a magic packet is six FF bytes then the MAC sixteen times', () => {
  const packet = magicPacket(MAC);
  assert.equal(packet.length, 102);
  assert.equal(packet.toString('hex'), 'ff'.repeat(6) + '2028bcbb5d60'.repeat(16));
});

test('a malformed MAC throws', () => {
  for (const mac of ['nonsense', '', '20:28:bc:bb:5d', `${MAC}:00`]) assert.throws(() => magicPacket(mac), /MAC/);
});

test('wake tries both broadcast addresses on both ports', async () => {
  const sent: string[] = [];
  await wake(MAC, '172.29.255.255', async (packet, address, port) => {
    assert.equal(packet.length, 102);
    sent.push(`${address}:${port}`);
  });
  assert.deepEqual(sent.sort(), ['172.29.255.255:7', '172.29.255.255:9', '255.255.255.255:7', '255.255.255.255:9']);
});

test('wake succeeds if any packet goes out, and fails if none do', async () => {
  await wake(MAC, '172.29.255.255', async (_packet, address) => {
    if (address === '255.255.255.255') throw new Error('EACCES');
  });
  await assert.rejects(wake(MAC, '172.29.255.255', async () => { throw new Error('no route'); }), /no route/);
});
