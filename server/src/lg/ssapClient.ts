import { WebSocket } from 'ws';
import { registerPayload } from './handshake.ts';

/** The TV refuses this key, or someone declined the prompt. Other faults are plain errors. */
export class RejectedError extends Error {}

// Replies vary by request, and only the caller knows the shape.
type Payload = any;

interface Waiter {
  resolve(payload: Payload): void;
  reject(error: Error): void;
}

interface Options { url: string; requestTimeoutMs?: number; pairingTimeoutMs?: number }

const CONNECT_TIMEOUT_MS = 4000;

/**
 * One SSAP connection: JSON over a WebSocket, where each reply quotes the `id`
 * of the request it answers. Used once; reconnecting means a new client.
 */
export class SsapClient {
  onClose: (() => void) | undefined;

  readonly #url: string;
  readonly #requestTimeoutMs: number;
  readonly #pairingTimeoutMs: number;
  readonly #pending = new Map<string, Waiter>();
  readonly #subscriptions = new Map<string, (payload: Payload) => void>();
  readonly #abort = new AbortController();
  #socket: WebSocket | undefined;
  #nextId = 0;

  constructor({ url, requestTimeoutMs = 8000, pairingTimeoutMs = 60_000 }: Options) {
    this.#url = url;
    this.#requestTimeoutMs = requestTimeoutMs;
    this.#pairingTimeoutMs = pairingTimeoutMs;
  }

  /** Connects and registers. Without a key, the TV shows its pairing prompt. */
  async connect(clientKey?: string, onPrompt?: () => void): Promise<string> {
    const socket = await openTvSocket(this.#url, this.#abort.signal);
    this.#socket = socket;
    socket.on('message', (data) => this.#receive(String(data), onPrompt));
    socket.on('close', () => this.#lost(socket));

    const reply = await this.#send('register', { payload: registerPayload(clientKey) }, this.#pairingTimeoutMs, 'pairing');
    const key: unknown = reply['client-key'];
    if (typeof key !== 'string' || key === '') throw new RejectedError('The TV declined to pair');
    return key;
  }

  request(uri: string, payload?: object): Promise<Payload> {
    return this.#send('request', { uri, payload }, this.#requestTimeoutMs, uri);
  }

  /** Calls `handler` with the current value and every later one. */
  subscribe(uri: string, handler: (payload: Payload) => void): void {
    const id = `subscribe_${++this.#nextId}`;
    this.#subscriptions.set(id, handler);
    this.#socket?.send(JSON.stringify({ type: 'subscribe', id, uri }), () => {});
  }

  /** Also abandons a connection that is still opening. */
  close(): void {
    this.#abort.abort();
    const socket = this.#socket;
    this.#socket = undefined;
    this.#abandon();
    socket?.close();
    // A TV that has gone away never answers the close, so do not wait for it.
    if (socket) setTimeout(() => socket.terminate(), 1000).unref();
  }

  #send(type: string, body: object, timeoutMs: number, what: string): Promise<Payload> {
    const socket = this.#socket;
    if (!socket) return Promise.reject(new Error('The connection to the TV is closed'));

    const id = `${type}_${++this.#nextId}`;
    return new Promise<Payload>((resolve, reject) => {
      const timer = setTimeout(() => settle(() => reject(new Error(`The TV did not answer ${what} in time`))), timeoutMs);
      const settle = (finish: () => void) => {
        clearTimeout(timer);
        this.#pending.delete(id);
        finish();
      };
      this.#pending.set(id, {
        resolve: (payload) => settle(() => resolve(payload)),
        reject: (error) => settle(() => reject(error)),
      });
      socket.send(JSON.stringify({ type, id, ...body }), (error) => {
        if (error) this.#pending.get(id)?.reject(error);
      });
    });
  }

  #receive(text: string, onPrompt?: () => void): void {
    let frame: { id?: string; type?: string; error?: string; payload?: Payload } | null;
    try {
      frame = JSON.parse(text);
    } catch {
      return;
    }
    if (typeof frame !== 'object' || frame === null) return;
    const id = frame.id ?? '';
    const payload = frame.payload ?? {};
    const waiter = this.#pending.get(id);
    const registering = id.startsWith('register_');

    if (frame.type === 'error') {
      const reason = frame.error ?? 'The TV refused';
      waiter?.reject(registering && /^40[13]\b/.test(reason) ? new RejectedError(reason) : new Error(reason));
      return;
    }
    this.#subscriptions.get(id)?.(payload);
    if (!waiter) return;

    // Pairing is answered twice: first "the prompt is up", later the key.
    if (registering && payload.pairingType && !payload['client-key']) {
      onPrompt?.();
      return;
    }
    if (payload.returnValue === false) waiter.reject(new Error(payload.errorText ?? 'The TV refused'));
    else waiter.resolve(payload);
  }

  #lost(socket: WebSocket): void {
    if (this.#socket !== socket) return;
    this.#socket = undefined;
    this.#abandon();
    this.onClose?.();
  }

  #abandon(): void {
    this.#subscriptions.clear();
    for (const waiter of [...this.#pending.values()]) waiter.reject(new Error('The connection to the TV closed'));
  }
}

/**
 * Opens a WebSocket to the TV. Its certificate is self-signed, so it cannot be
 * verified. That exception applies to these sockets and nothing else.
 */
export function openTvSocket(url: string, signal?: AbortSignal): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url, { rejectUnauthorized: false, handshakeTimeout: CONNECT_TIMEOUT_MS });
    // Stays attached: an 'error' with no listener would end the process. After
    // opening, 'close' always follows and carries the news.
    socket.on('error', reject);
    signal?.addEventListener('abort', () => {
      if (socket.readyState === WebSocket.CONNECTING) socket.terminate();
    }, { once: true });
    socket.once('open', () => resolve(socket));
  });
}
