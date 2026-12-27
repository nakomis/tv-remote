# TV service

Presses buttons on the television for clients that cannot reach it themselves:
the Apple Watch, because watchOS does not allow WebSockets. It runs on Rey,
behind the front door at `tv.home.nakomis.com`, and is deployed from
`home-infra`.

## API

Every `/api/` call needs `Authorization: Bearer <token>`.

| Call | Result |
|---|---|
| `GET /api/tvs` | `{"tvs":[{"id","name","power","muted","volume"}]}`; `power` is `on`, `off` or `waking` |
| `POST /api/tvs/{id}/press` with `{"button":"up"}` | 204 once sent; 409 if the TV is off; 502 if it failed |
| `GET /health` | 200 while the service is up, whatever the TV is doing |

Buttons: `up down left right ok home back exit volume-up volume-down mute power
hdmi4 ps5`. The TV does not acknowledge navigation buttons, so 204 means sent,
not obeyed.

## Running it

Node 25 runs the TypeScript directly.

```sh
pnpm install
pnpm test && pnpm typecheck
API_TOKEN=$(openssl rand -hex 32) STATE_DIR=state pnpm start
```

`PORT` defaults to 9140 and `STATE_DIR` to `/state`. The TVs are in `tvs.json`.

## Pairing

The service needs a key the TV recognises. Without one it does nothing, because
trying would put the pairing prompt on the TV every few seconds.

```sh
# Reuse the key the Mac app already has. macOS asks for permission.
security find-generic-password -s com.nakomis.tvremote.clientkey \
  -a '172.29.0.19#manifest2' -w | STATE_DIR=state node src/pair.ts lg --import

# Or pair afresh, and accept the prompt on the TV.
STATE_DIR=state node src/pair.ts lg
```

If the TV stops accepting a key, the service sets it aside as
`lg.key.rejected` and waits to be paired again.
