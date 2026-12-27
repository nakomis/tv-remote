import { TvOffError, type Button, type Power, type TvDriver, type TvState } from '../types.ts';
import { wake } from '../wol.ts';
import { PointerClient } from './pointerClient.ts';
import { RejectedError, SsapClient } from './ssapClient.ts';

export interface KeyStore {
  load(): Promise<string | undefined>;
  save(key: string): Promise<void>;
  /** The TV no longer accepts the key: stop offering it. */
  reject(): Promise<void>;
}

export interface LgConfig {
  id: string;
  name: string;
  type: 'lg';
  host: string;
  mac: string;
  broadcast: string;
  /** SSAP input ids, not the labels the TV shows. */
  inputs: { hdmi4: string; ps5: string };
}

interface Options {
  url?: string;
  pollMs?: number;
  wakePollMs?: number;
  wakeTimeoutMs?: number;
  /** For this long after waking the TV, losing it again means it was still shutting down. */
  wakeSettleMs?: number;
  /** Limit on connecting and registering. Keep it under `pollMs`. */
  attemptTimeoutMs?: number;
  requestTimeoutMs?: number;
  wake?: (mac: string, broadcast: string) => Promise<void>;
  log?: (message: string) => void;
}

const POWER_STATE = 'ssap://com.webos.service.tvpower/power/getPowerState';
const VOLUME = 'ssap://audio/getVolume';
const POINTER_SOCKET = 'ssap://com.webos.service.networkinput/getPointerInputSocket';

/** webOS keeps answering in several states where the set is off or on its way there. */
const ASLEEP = new Set(['activestandby', 'standby', 'suspend', 'poweroff', 'off']);

export class LgDriver implements TvDriver {
  readonly id: string;

  readonly #config: LgConfig;
  readonly #keys: KeyStore;
  readonly #options: Required<Options>;
  readonly #pointer = new PointerClient();

  #power: Power = 'off';
  #muted: boolean | null = null;
  #volume: number | null = null;

  /** Set only while the TV is on. */
  #client: SsapClient | undefined;
  /** The attempt in progress, if any, so `stop` can cut it short. */
  #connecting: SsapClient | undefined;
  #running = false;
  #ticking: Promise<void> | undefined;
  #timer: NodeJS.Timeout | undefined;
  #wakeDeadline = 0;
  #wakeSettles = 0;
  /** Remembered in case the store cannot set the key aside: offering it again would prompt again. */
  #rejectedKey: string | undefined;
  #lastFailure: string | undefined;
  /** Navigation presses go out one behind another, to keep their order. */
  #navigation: Promise<unknown> = Promise.resolve();

  constructor(config: LgConfig, keys: KeyStore, options: Options = {}) {
    this.id = config.id;
    this.#config = config;
    this.#keys = keys;
    this.#options = {
      url: `wss://${config.host}:3001/`,
      pollMs: 5000,
      wakePollMs: 2000,
      wakeTimeoutMs: 30_000,
      wakeSettleMs: 10_000,
      attemptTimeoutMs: 4000,
      requestTimeoutMs: 8000,
      wake,
      log: (message) => console.log(`${new Date().toISOString()} ${config.id}: ${message}`),
      ...options,
    };
  }

  state(): TvState {
    return { id: this.id, name: this.#config.name, power: this.#power, muted: this.#muted, volume: this.#volume };
  }

  start(): void {
    if (this.#running) return;
    this.#running = true;
    this.#tick();
  }

  async stop(): Promise<void> {
    this.#running = false;
    clearTimeout(this.#timer);
    this.#connecting?.close();
    this.#disconnect();
    await this.#ticking;
  }

  async press(button: Button): Promise<void> {
    if (button === 'power') return this.#pressPower();
    const client = this.#client;
    if (!client) throw new TvOffError('The TV is off');

    switch (button) {
      case 'volume-up': return void (await client.request('ssap://audio/volumeUp'));
      case 'volume-down': return void (await client.request('ssap://audio/volumeDown'));
      case 'mute': return this.#toggleMute(client);
      case 'hdmi4':
      case 'ps5': return void (await client.request('ssap://tv/switchInput', { inputId: this.#config.inputs[button] }));
      case 'ok': return this.#navigate(client, 'ENTER');
      default: return this.#navigate(client, button.toUpperCase());
    }
  }

  // --- Power -----------------------------------------------------------------

  async #pressPower(): Promise<void> {
    if (this.#power === 'waking') return;

    const client = this.#client;
    if (client) {
      try {
        await client.request('ssap://system/turnOff');
      } catch (error) {
        // The TV may hang up before it replies, which is success.
        if (this.#client === client) throw error;
      }
      this.#wakeSettles = 0;
      this.#disconnect();
      return;
    }

    this.#power = 'waking';
    this.#wakeDeadline = Date.now() + this.#options.wakeTimeoutMs;
    this.#wakeSettles = Date.now() + this.#options.wakeSettleMs;
    try {
      await this.#options.wake(this.#config.mac, this.#config.broadcast);
    } catch (error) {
      if (this.#client === undefined) this.#power = 'off';
      throw error;
    }
    this.#tick();
  }

  // --- Staying connected -----------------------------------------------------

  /** Checks on the TV now, then keeps doing so. Never overlaps itself. */
  #tick(): void {
    if (!this.#running || this.#ticking) return;
    clearTimeout(this.#timer);
    const started = Date.now();
    this.#ticking = this.#check()
      .catch((error: unknown) => this.#options.log(`check failed: ${message(error)}`))
      .finally(() => {
        this.#ticking = undefined;
        if (!this.#running) return;
        // From the start of the check, so a slow failure does not delay the next.
        const interval = this.#power === 'waking' ? this.#options.wakePollMs : this.#options.pollMs;
        this.#timer = setTimeout(() => this.#tick(), Math.max(0, started + interval - Date.now()));
      });
  }

  /** The connection ended without anyone here asking for that. */
  #lost(): void {
    this.#disconnect();
    // Turned off then straight on: the TV answers while still on its way down,
    // so the wake appears to work and then the TV goes. Carry on waking it.
    if (Date.now() < this.#wakeSettles) {
      this.#power = 'waking';
      this.#tick();
    }
  }

  async #check(): Promise<void> {
    const client = this.#client;
    if (client) {
      // Losing mains power never closes the socket, so only asking reveals it.
      try {
        this.#powerReported(client, await client.request(POWER_STATE));
      } catch {
        if (this.#client === client) this.#lost();
      }
      return;
    }

    if (await this.#connect()) return;
    if (this.#power !== 'waking') return;
    if (Date.now() >= this.#wakeDeadline) {
      this.#power = 'off';
      this.#options.log('did not wake');
    } else {
      await this.#options.wake(this.#config.mac, this.#config.broadcast);
    }
  }

  async #connect(): Promise<boolean> {
    const key = await this.#keys.load();
    if (key === undefined) {
      // Connecting without a key would put the prompt on the TV every time.
      this.#rejectedKey = undefined;
      return this.#failed('not paired: run pair.ts');
    }
    if (key === this.#rejectedKey) return false;

    const { url, requestTimeoutMs, attemptTimeoutMs } = this.#options;
    const client = new SsapClient({ url, requestTimeoutMs, pairingTimeoutMs: requestTimeoutMs });
    this.#connecting = client;
    const deadline = setTimeout(() => client.close(), attemptTimeoutMs);
    let prompted = false;
    try {
      const current = await client.connect(key, () => {
        prompted = true;
        client.close();
      });
      if (current !== key) await this.#keys.save(current);
      if (!isAwake(await client.request(POWER_STATE)) || !this.#running) {
        client.close();
        return this.#failed('the TV is in standby');
      }
    } catch (error) {
      client.close();
      if (prompted || error instanceof RejectedError) {
        this.#rejectedKey = key;
        this.#failed('the TV rejected the pairing key: run pair.ts');
        await this.#keys.reject();
        return false;
      }
      return this.#failed(`cannot connect: ${message(error)}`);
    } finally {
      clearTimeout(deadline);
      this.#connecting = undefined;
    }

    this.#client = client;
    this.#power = 'on';
    this.#lastFailure = undefined;
    client.onClose = () => {
      if (this.#client === client) this.#lost();
    };
    client.subscribe(POWER_STATE, (payload) => this.#powerReported(client, payload));
    client.subscribe(VOLUME, (payload) => {
      if (this.#client === client) this.#volumeReported(payload);
    });
    this.#options.log('connected');
    return true;
  }

  /** Logs a reason once, not every few seconds all night. */
  #failed(reason: string): false {
    if (reason !== this.#lastFailure) this.#options.log(reason);
    this.#lastFailure = reason;
    return false;
  }

  #disconnect(): void {
    const client = this.#client;
    this.#client = undefined;
    this.#power = 'off';
    this.#muted = null;
    this.#volume = null;
    this.#pointer.close();
    client?.close();
    if (client) this.#options.log('disconnected');
  }

  #powerReported(client: SsapClient, payload: { state?: unknown }): void {
    if (this.#client === client && !isAwake(payload)) this.#lost();
  }

  #volumeReported(payload: VolumePayload): void {
    const { volume, muted } = readVolume(payload);
    if (volume !== undefined) this.#volume = volume;
    if (muted !== undefined) this.#muted = muted;
  }

  // --- Buttons ---------------------------------------------------------------

  async #toggleMute(client: SsapClient): Promise<void> {
    const muted = this.#muted ?? readVolume(await client.request(VOLUME)).muted ?? false;
    await client.request('ssap://audio/setMute', { mute: !muted });
    // The TV's own update arrives later; a second press must not repeat the first.
    if (this.#client === client) this.#muted = !muted;
  }

  #navigate(client: SsapClient, name: string): Promise<void> {
    const press = this.#navigation.then(async () => {
      if (!this.#pointer.connected) await this.#openPointer(client);
      try {
        await this.#pointer.button(name);
      } catch {
        // The TV hangs up on an idle socket and its address stops working.
        await this.#openPointer(client);
        await this.#pointer.button(name);
      }
    });
    this.#navigation = press.catch(() => {});
    return press;
  }

  async #openPointer(client: SsapClient): Promise<void> {
    const { socketPath } = await client.request(POINTER_SOCKET);
    if (typeof socketPath !== 'string') throw new Error('The TV offered no button socket');
    await this.#pointer.connect(socketPath);
    if (this.#client !== client) {
      this.#pointer.close();
      throw new TvOffError('The TV went off');
    }
  }
}

interface VolumePayload {
  volume?: number;
  muted?: boolean;
  volumeStatus?: { volume?: number; muteStatus?: boolean };
}

/** webOS moved these into `volumeStatus`, but some sets still send them flat. */
function readVolume(payload: VolumePayload): { volume: number | undefined; muted: boolean | undefined } {
  return {
    volume: payload.volumeStatus?.volume ?? payload.volume,
    muted: payload.volumeStatus?.muteStatus ?? payload.muted,
  };
}

function isAwake(payload: { state?: unknown }): boolean {
  return !ASLEEP.has(String(payload.state).toLowerCase().replaceAll(' ', ''));
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
