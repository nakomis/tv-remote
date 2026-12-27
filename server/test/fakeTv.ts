import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { WebSocketServer, type WebSocket } from 'ws';

interface Frame { type: string; id: string; uri: string; payload?: Record<string, unknown> }

/** Enough of a webOS television to test against: SSAP at `/`, the button socket at `/pointer`. */
export class FakeTv {
  validKey = 'valid-key';
  prompts = 0;
  registrations = 0;
  requests: { uri: string; payload: Record<string, unknown> | undefined }[] = [];
  /** Raw frames received on the button socket. */
  buttons: string[] = [];
  powerState = 'Active';
  volume = 10;
  muted = false;
  /** Older webOS sends volume fields at the top level instead of in `volumeStatus`. */
  flatVolume = false;
  refuseConnections = false;
  /** Some sets answer an unknown key with the prompt rather than an error. */
  promptForStaleKeys = false;
  /** Requests to these URIs are recorded but never answered. */
  silent = new Set<string>();
  /** While true, replies queue in `held` for the test to release. */
  hold = false;
  held: (() => void)[] = [];

  #http: Server = createServer();
  #wss = new WebSocketServer({ noServer: true });
  #control = new Set<WebSocket>();
  #pointers = new Set<WebSocket>();
  #subscriptions: { socket: WebSocket; id: string; uri: string }[] = [];

  async start(): Promise<void> {
    this.#http.on('upgrade', (request, socket, head) => {
      if (this.refuseConnections) return socket.destroy();
      this.#wss.handleUpgrade(request, socket, head, (ws) => {
        if (request.url === '/pointer') this.#acceptPointer(ws);
        else this.#acceptControl(ws);
      });
    });
    await new Promise<void>((resolve) => this.#http.listen(0, '127.0.0.1', resolve));
  }

  async stop(): Promise<void> {
    this.dropAll();
    this.#http.closeAllConnections();
    await new Promise((resolve) => this.#http.close(resolve));
  }

  get url(): string {
    return `ws://127.0.0.1:${(this.#http.address() as AddressInfo).port}/`;
  }
  get pointerConnections(): number { return this.#pointers.size; }
  get controlConnections(): number { return this.#control.size; }

  dropPointer(): void { for (const socket of this.#pointers) socket.terminate(); }
  dropAll(): void {
    this.dropPointer();
    for (const socket of this.#control) socket.terminate();
  }
  emitVolume(): void { this.#emit('ssap://audio/getVolume'); }
  emitPower(): void { this.#emit('ssap://com.webos.service.tvpower/power/getPowerState'); }

  #emit(uri: string): void {
    for (const s of this.#subscriptions) {
      if (s.uri === uri) s.socket.send(JSON.stringify({ type: 'response', id: s.id, payload: this.#answer(uri) }));
    }
  }

  #acceptPointer(socket: WebSocket): void {
    this.#pointers.add(socket);
    socket.on('message', (data) => this.buttons.push(String(data)));
    socket.on('close', () => this.#pointers.delete(socket));
  }

  #acceptControl(socket: WebSocket): void {
    this.#control.add(socket);
    socket.on('close', () => {
      this.#control.delete(socket);
      this.#subscriptions = this.#subscriptions.filter((s) => s.socket !== socket);
    });
    socket.on('message', (data) => this.#receive(socket, JSON.parse(String(data)) as Frame));
  }

  #receive(socket: WebSocket, frame: Frame): void {
    const reply = (body: object) => socket.send(JSON.stringify({ id: frame.id, ...body }));

    if (frame.type === 'register') {
      this.registrations++;
      const key = frame.payload?.['client-key'];
      if (key === undefined) {
        this.prompts++;
        reply({ type: 'response', payload: { pairingType: 'PROMPT', returnValue: true } });
      } else if (key !== this.validKey) {
        if (!this.promptForStaleKeys) {
          return reply({ type: 'error', error: '401 invalid client key', payload: {} });
        }
        this.prompts++;
        return reply({ type: 'response', payload: { pairingType: 'PROMPT', returnValue: true } });
      }
      return reply({ type: 'registered', payload: { 'client-key': this.validKey } });
    }

    if (frame.type === 'subscribe') this.#subscriptions.push({ socket, id: frame.id, uri: frame.uri });
    else this.requests.push({ uri: frame.uri, payload: frame.payload });
    if (this.silent.has(frame.uri)) return;

    const send = () => reply({ type: 'response', payload: this.#answer(frame.uri) });
    if (this.hold) this.held.push(send);
    else send();
  }

  #answer(uri: string): object {
    switch (uri) {
      case 'ssap://com.webos.service.tvpower/power/getPowerState':
        return { returnValue: true, state: this.powerState };
      case 'ssap://audio/getVolume':
        return this.flatVolume
          ? { returnValue: true, volume: this.volume, muted: this.muted }
          : { returnValue: true, volumeStatus: { volume: this.volume, muteStatus: this.muted } };
      case 'ssap://com.webos.service.networkinput/getPointerInputSocket':
        return { returnValue: true, socketPath: new URL('/pointer', this.url).href };
      case 'ssap://test/refuse':
        return { returnValue: false, errorText: 'computer says no' };
      default:
        return { returnValue: true, echo: uri };
    }
  }
}

/** Waits for `condition`, failing after a second. */
export async function until(condition: () => boolean, what = 'condition'): Promise<void> {
  const deadline = Date.now() + 1000;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
}
export const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
