import { createSocket } from 'node:dgram';

type Send = (packet: Buffer, address: string, port: number) => Promise<void>;

/** Six `FF` bytes, then the MAC address sixteen times. */
export function magicPacket(mac: string): Buffer {
  const hex = mac.replace(/[:.-]/g, '');
  if (!/^[0-9a-f]{12}$/i.test(hex)) throw new Error(`"${mac}" is not a valid MAC address`);
  const address = Buffer.from(hex, 'hex');
  return Buffer.concat([Buffer.alloc(6, 0xff), ...Array<Buffer>(16).fill(address)]);
}

/**
 * Broadcasts the magic packet. Firmware varies in which port it listens on, and
 * some networks refuse the global address, so this tries them all and is
 * content if any packet goes out.
 */
export async function wake(mac: string, broadcast: string, send: Send = sendUdp): Promise<void> {
  const packet = magicPacket(mac);
  const attempts = [broadcast, '255.255.255.255'].flatMap((address) =>
    [9, 7].map((port) => send(packet, address, port)));
  try {
    await Promise.any(attempts);
  } catch (error) {
    const reasons = (error as AggregateError).errors.map((e: Error) => e.message);
    throw new Error(`Could not send the wake packet: ${[...new Set(reasons)].join('; ')}`);
  }
}

function sendUdp(packet: Buffer, address: string, port: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const socket = createSocket('udp4');
    const finish = (error?: Error | null) => {
      socket.close();
      if (error) reject(error);
      else resolve();
    };
    socket.once('error', finish);
    socket.bind(() => {
      socket.setBroadcast(true);
      socket.send(packet, port, address, finish);
    });
  });
}
