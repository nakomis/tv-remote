import type { WebSocket } from 'ws';
import { openTvSocket } from './ssapClient.ts';

/**
 * The TV's second socket, which takes remote-control buttons as plain
 * `key:value` lines. It acknowledges nothing, so a sent button is not proof the
 * TV acted on it. The TV also hangs up when it has been idle for a few minutes.
 */
export class PointerClient {
  #socket: WebSocket | undefined;

  get connected(): boolean {
    return this.#socket !== undefined;
  }

  async connect(url: string): Promise<void> {
    this.close();
    const socket = await openTvSocket(url);
    this.#socket = socket;
    socket.on('close', () => {
      if (this.#socket === socket) this.#socket = undefined;
    });
  }

  button(name: string): Promise<void> {
    const socket = this.#socket;
    if (!socket) return Promise.reject(new Error('The button socket is closed'));
    return new Promise((resolve, reject) => {
      socket.send(`type:button\nname:${name}\n\n`, (error) => (error ? reject(error) : resolve()));
    });
  }

  close(): void {
    this.#socket?.terminate();
    this.#socket = undefined;
  }
}
