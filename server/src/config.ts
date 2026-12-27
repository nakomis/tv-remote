import { readFileSync } from 'node:fs';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { KeyStore, LgConfig } from './lg/lgDriver.ts';

export type TvConfig = LgConfig;

export interface Config {
  token: string;
  port: number;
  stateDir: string;
  tvs: TvConfig[];
}

export const TVS_PATH = join(import.meta.dirname, '../tvs.json');
type Env = Record<string, string | undefined>;

export function loadConfig(env: Env, tvsPath = TVS_PATH): Config {
  const token = env.API_TOKEN ?? '';
  // Never quote it: this message goes to the log.
  if (!/^[0-9a-f]{64}$/.test(token)) throw new Error('API_TOKEN must be 64 hex characters');
  return { token, port: Number(env.PORT ?? 9140), stateDir: stateDir(env), tvs: loadTvs(tvsPath) };
}

export function stateDir(env: Env): string {
  return env.STATE_DIR ?? '/state';
}

export function loadTvs(path = TVS_PATH): TvConfig[] {
  const tvs = JSON.parse(readFileSync(path, 'utf8')) as { id: string; type: string }[];
  for (const tv of tvs) {
    if (tv.type !== 'lg') throw new Error(`${tv.id}: unknown type of TV "${tv.type}"`);
  }
  return tvs as TvConfig[];
}

/** Keeps a TV's pairing key in `<dir>/<id>.key`. */
export function fileKeyStore(dir: string, id: string): KeyStore {
  const path = join(dir, `${id}.key`);
  return {
    async load() {
      try {
        return (await readFile(path, 'utf8')).trim() || undefined;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
        throw error;
      }
    },
    async save(key) {
      await mkdir(dir, { recursive: true });
      // Written aside then moved, so a crash cannot leave half a key.
      await writeFile(`${path}.new`, key, { mode: 0o600 });
      await rename(`${path}.new`, path);
    },
    reject: () => rename(path, `${path}.rejected`),
  };
}
