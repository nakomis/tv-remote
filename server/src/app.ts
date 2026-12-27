import { createHash, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { BUTTONS, TvOffError, type Button, type TvDriver } from './types.ts';

const MAX_BODY_BYTES = 1024;

class HttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export function createApp({ drivers, token }: { drivers: TvDriver[]; token: string }): Server {
  const expected = digest(`Bearer ${token}`);

  async function handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const path = new URL(request.url ?? '/', 'http://localhost').pathname;

    // Healthy means the service is up. A television that is off is normal.
    if (request.method === 'GET' && path === '/health') return send(response, 200, { ok: true });
    if (!path.startsWith('/api/')) throw new HttpError(404, 'Not found');

    if (!timingSafeEqual(digest(request.headers.authorization ?? ''), expected)) {
      throw new HttpError(401, 'Missing or wrong token');
    }

    if (request.method === 'GET' && path === '/api/tvs') {
      return send(response, 200, { tvs: drivers.map((driver) => driver.state()) });
    }

    const id = /^\/api\/tvs\/([^/]+)\/press$/.exec(path)?.[1];
    const driver = drivers.find((candidate) => candidate.id === id);
    if (request.method !== 'POST' || !driver) throw new HttpError(404, 'Not found');

    const button = parseButton(await readBody(request));
    try {
      await driver.press(button);
    } catch (error) {
      if (error instanceof TvOffError) throw new HttpError(409, 'The TV is off');
      console.error(`${driver.id}: ${button} failed:`, error instanceof Error ? error.message : error);
      throw new HttpError(502, 'The TV did not accept that');
    }
    response.writeHead(204).end();
  }

  return createServer((request, response) => {
    handle(request, response).catch((error: unknown) => {
      if (error instanceof HttpError) return send(response, error.status, { error: error.message });
      console.error('Unexpected failure:', error);
      send(response, 500, { error: 'Something went wrong' });
    });
  });
}

/** Hashing first gives `timingSafeEqual` the equal lengths it insists on. */
function digest(value: string): Buffer {
  return createHash('sha256').update(value).digest();
}

function send(response: ServerResponse, status: number, body: object): void {
  response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
}

async function readBody(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY_BYTES) {
      request.resume();
      throw new HttpError(413, 'Body too large');
    }
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks).toString('utf8');
}

function parseButton(body: string): Button {
  let button: unknown;
  try {
    button = (JSON.parse(body) as { button?: unknown } | null)?.button;
  } catch {
    throw new HttpError(400, 'The body is not JSON');
  }
  if (!BUTTONS.includes(button as Button)) throw new HttpError(400, 'Unknown button');
  return button as Button;
}
