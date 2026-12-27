/** Every button a client may press. These are intents: each driver maps them to its TV's protocol. */
export const BUTTONS = [
  'up', 'down', 'left', 'right', 'ok', 'home', 'back', 'exit',
  'volume-up', 'volume-down', 'mute', 'power', 'hdmi4', 'ps5',
] as const;
export type Button = (typeof BUTTONS)[number];

export type Power = 'on' | 'off' | 'waking';

export interface TvState {
  id: string;
  name: string;
  power: Power;
  /** `null` until the TV has said. */
  muted: boolean | null;
  volume: number | null;
}

export interface TvDriver {
  readonly id: string;
  state(): TvState;
  /** Resolves once the press has been sent, which is not proof the TV obeyed. */
  press(button: Button): Promise<void>;
  start(): void;
  stop(): Promise<void>;
}

/** Anything but `power` was pressed while the TV was not on. */
export class TvOffError extends Error {}
