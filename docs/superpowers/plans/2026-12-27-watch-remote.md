# Watch Remote Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Control the LG from an Apple Watch, without the iPhone, through a small service on Rey.

**Architecture:** The watch calls an HTTPS API at `tv.home.nakomis.com`. The front door on Mace passes it to a TypeScript service on Rey, which holds the LG's WebSocket open and sends Wake-on-LAN. The watch app is a new target in this repo.

**Tech Stack:** Node 25 (runs TypeScript directly, no build step), `ws`, `node --test`; SwiftUI, Swift Testing, XcodeGen; Ansible, nginx, CDK.

**Spec:** `docs/superpowers/specs/2026-12-27-watch-remote-design.md`

## Global Constraints

- British English. Commits and PRs carry no Co-Authored-By or "Generated with" lines.
- watchOS 10 minimum. The watch uses only HTTP(S) through `URLSession`.
- Service port 9140. Hostname `tv.home.nakomis.com`. Token in SSM `/tv-remote/api-token` (SecureString, eu-west-2, profile `nakom.is-admin`), 64 hex characters.
- This repo is **public**: never commit the token or a pairing key.
- Buttons, exactly: `up down left right ok home back exit volume-up volume-down mute power hdmi4 ps5`.
- Power states, exactly: `on off waking`.
- LG: host `172.29.0.19`, MAC `20:28:bc:bb:5d:60`, broadcast `172.29.255.255`, `wss://` port 3001 with a self-signed certificate.
- Existing iPhone and Mac behaviour does not change.
- `home-infra` is in use on another branch: work in a separate git worktree from `origin/main`.

## Review Focus

1. The LG is turned on with its own remote: the watch shows it on within about 5 seconds. (Task 3)
2. The service has no pairing key, or a rejected one: the TV is not prompted repeatedly. (Task 3)
3. The TV drops the idle pointer socket: the next press still works. (Task 3)
4. Several quick taps: they arrive in the order tapped. (Task 7)
5. The finger lifts while a request is slow: no press is sent afterwards. (Task 7)

## Delivery order

midichlorian deploys only merged code, so there are three PRs:

| PR | Repo | Tasks |
|---|---|---|
| A: service | tv-remote, `feat/watch-app` | 1–4 |
| B: deployment | home-infra, `feat/tv-remote-service` | 5–6 |
| C: watch app | tv-remote, `feat/watch-app-ui` | 7–9 |

Martin reviews and merges each one. Do not merge or deploy without his say-so.

## Files

```
server/tvs.json                 the TV list (LG only)
server/src/types.ts             buttons, state, TvDriver, errors
server/src/app.ts               HTTP API and auth
server/src/wol.ts               magic packet
server/src/lg/handshake.ts      registration manifest
server/src/lg/ssapClient.ts     request/reply/subscribe over the WebSocket
server/src/lg/pointerClient.ts  button socket
server/src/lg/lgDriver.ts       state, reconnecting, button mapping
server/src/config.ts, main.ts, pair.ts
server/test/                    one test file per source file, plus fakeTv.ts
TVRemote/WatchCore/             watch logic with no UI, also compiled into the tests
TVRemote/watchOS/               watch app and views
```

---

### Task 1: The HTTP API

**Files:** Create `server/package.json`, `server/tsconfig.json`, `server/src/types.ts`, `server/src/app.ts`, `server/test/app.test.ts`. Modify `.gitignore` (`server/node_modules/`, `server/state/`).

**Interfaces — produces:**

```ts
export const BUTTONS = ['up','down','left','right','ok','home','back','exit',
  'volume-up','volume-down','mute','power','hdmi4','ps5'] as const;
export type Button = (typeof BUTTONS)[number];
export type Power = 'on' | 'off' | 'waking';
export interface TvState { id: string; name: string; power: Power; muted: boolean | null; volume: number | null }
export interface TvDriver {
  readonly id: string;
  state(): TvState;
  press(button: Button): Promise<void>;
  start(): void;
  stop(): Promise<void>;
}
export class TvOffError extends Error {}
export function createApp(options: { drivers: TvDriver[]; token: string }): http.Server; // app.ts
```

- [ ] **Step 1: Set up the package.** `"type": "module"`, `packageManager: pnpm@11.5.1`, `engines.node >=25`, dependency `ws`, dev dependencies `typescript`, `@types/node`, `@types/ws`. Scripts: `test` = `node --test 'test/**/*.test.ts'`, `typecheck` = `tsc --noEmit`, `start` = `node src/main.ts`. tsconfig: `strict`, `erasableSyntaxOnly`, `allowImportingTsExtensions`, `noEmit`, module `nodenext`.
- [ ] **Step 2: Write failing tests** against a fake driver on an ephemeral port. Every response is JSON; errors are `{"error": string}`.

| Request | Expect |
|---|---|
| `GET /health`, no token | 200 `{"ok":true}` |
| `GET /api/tvs`, no token / wrong token | 401 |
| `GET /api/tvs`, `Authorization: Bearer <token>` | 200 `{"tvs":[TvState]}` |
| `POST /api/tvs/lg/press` `{"button":"up"}` | 204, and the driver received `up` |
| same, driver throws `TvOffError` | 409 |
| same, driver throws anything else | 502 |
| `{"button":"sideways"}`, or malformed JSON | 400, driver not called |
| body over 1 KB | 413 |
| `/api/tvs/nope/press` | 404 |

- [ ] **Step 3:** Run `cd server && pnpm install && pnpm test`. Expected: FAIL, `app.ts` missing.
- [ ] **Step 4: Implement** with `node:http`, no framework. Compare tokens with `timingSafeEqual` over SHA-256 digests, so unequal lengths do not throw. Never log the token.
- [ ] **Step 5:** `pnpm test && pnpm typecheck`. Expected: PASS.
- [ ] **Step 6:** Commit `feat(server): HTTP API for pressing TV buttons`.

### Task 2: Wake-on-LAN and the SSAP client

**Files:** Create `server/src/wol.ts`, `server/src/lg/handshake.ts`, `server/src/lg/ssapClient.ts`, `server/src/lg/pointerClient.ts`, `server/test/fakeTv.ts`, and tests for `wol`, `ssapClient` and `pointerClient`.

**Interfaces — produces:**

```ts
export function magicPacket(mac: string): Buffer;             // throws on a malformed MAC
export function wake(mac: string, broadcast: string): Promise<void>;
export function registerPayload(clientKey?: string): object;  // port of SSAPHandshake.swift
export class RejectedError extends Error {}
export class SsapClient {
  constructor(options: { url: string; requestTimeoutMs?: number; pairingTimeoutMs?: number }); // 8000, 60000
  connect(clientKey?: string, onPrompt?: () => void): Promise<string>;  // resolves to the key to store
  request(uri: string, payload?: object): Promise<any>;                 // resolves to the reply's payload
  subscribe(uri: string, handler: (payload: any) => void): void;
  close(): void;
  onClose: (() => void) | undefined;                                    // not called for close()
}
export class PointerClient {
  readonly connected: boolean;
  connect(url: string): Promise<void>;
  button(name: string): Promise<void>;
  close(): void;
}
export class FakeTv { /* test only: plain ws:// on an ephemeral port */ }
```

`FakeTv` offers `url`, `requests` (URIs and payloads received), `buttons`, `prompts` (count), `validKey`, `powerState`, `volume`, `muted`, `emitVolume()`, `emitPower()`, `dropPointer()`, `dropAll()` and `refuseConnections`.

- [ ] **Step 1: Write failing tests:**
  - `magicPacket('20:28:bc:bb:5d:60')` is 102 bytes: six `0xFF`, then the MAC 16 times. `'nonsense'` throws.
  - Connecting with a valid key resolves to it, with no prompt. Without one, `onPrompt` fires once and the promise resolves to the new key.
  - An `error` reply to registration rejects with `RejectedError`.
  - Two concurrent requests answered in reverse order each get their own reply.
  - A `returnValue: false` reply rejects with its `errorText`. No reply rejects after `requestTimeoutMs`.
  - A dropped socket rejects pending requests and calls `onClose` once.
  - `button('UP')` sends exactly `type:button\nname:UP\n\n`. After `dropPointer()`, `connected` becomes false.
- [ ] **Step 2:** `pnpm test`. Expected: FAIL.
- [ ] **Step 3: Implement**, following `SSAPClient.swift`, `SSAPHandshake.swift` and `PointerInputClient.swift`. Pass `rejectUnauthorized: false` to `ws` for these sockets only, never process-wide. The first registration reply has `pairingType` and no `client-key`: keep waiting. `wake` sends to `broadcast` and `255.255.255.255`, on ports 9 and 7, and succeeds if any send does.
- [ ] **Step 4:** `pnpm test && pnpm typecheck`. Expected: PASS.
- [ ] **Step 5:** Commit `feat(server): SSAP client and Wake-on-LAN`.

### Task 3: The LG driver

**Files:** Create `server/src/lg/lgDriver.ts`, `server/test/lgDriver.test.ts`.

**Interfaces — consumes:** Tasks 1 and 2. **Produces:**

```ts
export interface KeyStore { load(): Promise<string | undefined>; save(key: string): Promise<void>; reject(): Promise<void> }
export interface LgConfig { id: string; name: string; type: 'lg'; host: string; mac: string; broadcast: string;
  inputs: { hdmi4: string; ps5: string } }
export class LgDriver implements TvDriver {
  constructor(config: LgConfig, keys: KeyStore, options?: { url?: string; pollMs?: number;
    wakePollMs?: number; wakeTimeoutMs?: number; wake?: typeof wake });  // 5000, 2000, 30000
}
```

| Button | Sent to the TV |
|---|---|
| `up down left right home back exit` | pointer socket, name in capitals |
| `ok` | pointer socket, `ENTER` |
| `volume-up`, `volume-down` | `ssap://audio/volumeUp`, `ssap://audio/volumeDown` |
| `mute` | `ssap://audio/setMute` `{"mute": !muted}` |
| `hdmi4`, `ps5` | `ssap://tv/switchInput` `{"inputId": config.inputs[button]}` |
| `power` when on | `ssap://system/turnOff`, then disconnect |
| `power` when off | wake; `waking` until connected, or `off` after the timeout |
| `power` when waking | nothing |

- [ ] **Step 1: Write failing tests** using `FakeTv` and short timings:
  - Every row of the table above.
  - Any button but `power` rejects with `TvOffError` when off or waking.
  - `power` when off resolves at once, before the TV answers; state is `waking`, then `on`. If the TV never answers, state returns to `off`.
  - State is `on` only after registration **and** a power state that is awake. `Active`, `Screen Off`, `Screen Saver` and unknown values are awake; `Active Standby`, `Suspend` and `Power Off` are not.
  - Volume and mute are read from both `volumeStatus.{volume,muteStatus}` and the flat `volume`/`muted`, and follow later updates.
  - *Review Focus 1:* the TV starts accepting connections with no press sent: state becomes `on` within one poll.
  - *Review Focus 2:* with no key, or after a `RejectedError`, `prompts` stays 0 across five polls. `reject()` is called once for a rejected key. A key saved later is picked up by the next poll.
  - *Review Focus 3:* after `dropPointer()`, the next `up` arrives, exactly once.
- [ ] **Step 2:** `pnpm test`. Expected: FAIL.
- [ ] **Step 3: Implement.** Subscribe to `ssap://com.webos.service.tvpower/power/getPowerState` and `ssap://audio/getVolume`. Get the pointer URL from `ssap://com.webos.service.networkinput/getPointerInputSocket` (`socketPath`) on first use; on a send failure, fetch a new one and retry once. When a power update says not awake, disconnect and keep polling. Allow one connection attempt at a time.
- [ ] **Step 4:** `pnpm test && pnpm typecheck`. Expected: PASS.
- [ ] **Step 5:** Commit `feat(server): drive the LG over SSAP`.

### Task 4: Run it, pair it, package it (ends with PR A)

**Files:** Create `server/tvs.json`, `server/src/config.ts`, `server/src/main.ts`, `server/src/pair.ts`, `server/Dockerfile`, `server/.dockerignore`, `server/README.md`, `server/test/config.test.ts`. Modify `.github/workflows/ci.yml`.

**Interfaces — produces:** environment `API_TOKEN` (required), `PORT` (9140), `STATE_DIR` (`/state`); image entry point `node src/main.ts`; pairing command `node src/pair.ts lg`; `node src/pair.ts lg --import` instead saves a key read from standard input.

- [ ] **Step 1: Write failing tests** for `loadConfig(env, tvsPath): Config` and `fileKeyStore(dir, id): KeyStore`: a missing token, or one that is not 64 hex characters, throws without quoting it; an unknown TV `type` throws; a saved key survives a new store and its file mode is 0600; `reject()` renames `lg.key` to `lg.key.rejected`. Test `--import` too: a trimmed key is saved, an empty one exits non-zero and leaves any existing key alone.
- [ ] **Step 2:** `pnpm test`. Expected: FAIL.
- [ ] **Step 3: Implement.** `tvs.json` holds one entry: id `lg`, name `LG`, the Global Constraints values, inputs `HDMI_4` and `HDMI_3`. `main.ts` starts the drivers and stops cleanly on SIGTERM. `pair.ts` connects without a key, prints "Accept the prompt on the TV", and saves the key. With `--import` it reads the key from standard input, trims it, refuses an empty one, saves it without contacting the TV, and never prints it.
- [ ] **Step 4: Dockerfile:** `node:25-bookworm-slim`, pnpm through corepack as in `cthulhu/docker/Dockerfile`, production dependencies only, `/state` created and owned by `node`, user `node`.
- [ ] **Step 5: CI:** add a `server` job on `ubuntu-latest`: Node 25, install with a frozen lockfile, test, typecheck, `docker build server`.
- [ ] **Step 6:** `pnpm test && pnpm typecheck && docker build --platform linux/amd64 -t tv-remote:dev server`. Expected: PASS.
- [ ] **Step 7: Check against the real LG, with Martin present.** From the Mac, using a throwaway token and `STATE_DIR=server/state`: import the Mac app's key, start, then use `curl` to press `volume-up`, `volume-down`, `mute` twice, `home`, `exit`, `hdmi4`, `ps5`, then `power` off and on. Record what each did in the PR.

  The key goes straight through a pipe, never to the screen or a file in the repo. macOS will ask Martin to allow access to it:

  ```bash
  security find-generic-password -s com.nakomis.tvremote.clientkey -a '172.29.0.19#manifest2' -w \
    | STATE_DIR=server/state node server/src/pair.ts lg --import
  ```

  Then, with the service still connected, open the Mac app and check that both control the TV and neither is disconnected or prompted. If they conflict, pair the service for itself and say so in the PR.
- [ ] **Step 8:** Commit, push, open PR A `feat(server): TV control service for the watch`. Stop for review.

### Task 5: Deploy the service to Rey

**Files (home-infra):** Create `rey/deployment/tv-remote/docker-compose.yml`. Modify `rey/ansible/playbook.yml`, `rey/CLAUDE.md`.

**Interfaces — consumes:** Task 4's image and environment. **Produces:** `http://172.29.0.36:9140`.

- [ ] **Step 1:** Add a `tv-remote` block, tag `tv-remote`, following the `cthulhu` block: check out on the controller with the origin guard, build for `linux/amd64` with context `server/`, tag with the 12-character SHA, export, ship, load, start, remove superseded tarballs and images at both ends. Variables `tv_remote_*`: dir `/opt/tv-remote`, repo `https://github.com/nakomis/tv-remote.git`, version `main`. Leave out the CIFS, database, Pushover and boot-retry parts.
- [ ] **Step 2:** Gate the whole block with `when: not (dr_ec2 | bool)`.
- [ ] **Step 3:** Fetch `/tv-remote/api-token` with `no_log`; assert it is 64 hex characters without printing it; render it to a 0600 `.env`.
- [ ] **Step 4: Compose:** `network_mode: host`, `restart: unless-stopped`, named volume `tv_remote_state:/state`, a health check on `/health`, and Cthulhu's logging limits. The playbook ends by waiting for `/health` to return 200.
- [ ] **Step 5:** `python3 scripts/dr-check.py` as the pre-commit hook runs it, then `ansible-playbook --syntax-check`. Expected: both pass.
- [ ] **Step 6:** Commit `feat(rey): TV control service for the watch remote`.

### Task 6: Front door and DNS (ends with PR B)

**Files (home-infra):** Create `mace/deployment/gateway/nginx/tv.home.nakomis.com.conf`. Modify `mace/ansible/playbook.yml` (`gateway_nginx_vhosts`), `infra/cdk/lib/home-infra-stack.ts`, `mace/CLAUDE.md`.

- [ ] **Step 1: Vhost.** Copy the TLS settings from `3d.home.nakomis.com.conf`, without the client-certificate lines. Static file, so it goes only in `gateway_nginx_vhosts`.

```nginx
    location /api/ {
        deny  172.29.0.1;       # the router, in case it rewrites outside traffic
        allow 172.29.0.0/16;
        deny  all;
        proxy_pass         http://172.29.0.36:9140;
        proxy_http_version 1.1;
        proxy_set_header   Host $host;
        proxy_connect_timeout 3s;
        proxy_read_timeout 10s;
    }
    location / { return 404; }
```

- [ ] **Step 2: DNS.** In the prod-only section, an `ARecord` `TvHomeARecord`: `recordName: 'tv.home'`, `172.29.0.3`, TTL 5 minutes. Comment on why it bypasses the wildcard.
- [ ] **Step 3:** `cd infra/cdk && pnpm test && pnpm run ci-synth-prod`. Expected: pass; the template gains only that record.
- [ ] **Step 4:** Commit, open PR B `feat: tv.home.nakomis.com for the watch remote`. Stop for review.
- [ ] **Step 5: After both PRs are merged, and with Martin's go-ahead:**
  1. Create the token: `aws ssm put-parameter --name /tv-remote/api-token --type SecureString --value "$(openssl rand -hex 32)" --region eu-west-2 --profile nakom.is-admin`.
  2. Deploy the DNS record by the repo's usual CDK route, Rey through midichlorian (`deploy(["rey"], tags=["tv-remote"])`), and Mace with `scripts/mace-ansible.sh --tags gateway`.
  3. Copy the key across, with the same `security … -w` command piped to `ssh rey docker exec -i tv-remote node src/pair.ts lg --import`. If Task 4 found that sharing conflicts, run `pair.ts lg` there without `--import`, and Martin accepts the prompt.
- [ ] **Step 6: Verify.** From the LAN with the token: `GET https://tv.home.nakomis.com/api/tvs` gives 200, and 401 without it. From outside (a phone hotspot), `curl --resolve tv.home.nakomis.com:443:193.237.192.25 …/api/tvs` gives **403** with and without the token. If outside gets anything else, take the vhost down and stop.

### Task 7: Watch logic

**Files:** Create `TVRemote/WatchCore/{PadButton,TVServiceClient,WatchController,HoldRepeater}.swift` and `TVRemoteTests/Watch{Pages,Client,Controller,HoldRepeater}Tests.swift`. Modify `project.yml`: add `TVRemote/WatchCore` to the sources of both **test** targets, so the logic is tested without a watch test target and stays out of the iPhone and Mac apps.

**Interfaces — produces:**

```swift
struct PadButton: Equatable, Identifiable, Sendable {
    enum Action: Equatable, Sendable { case press(String), nextPage }
    let id: String; let title: String; let symbol: String?; let action: Action; let repeats: Bool
}
enum PadPages { static let all: [[PadButton?]] }   // nine slots a page, row by row
struct WatchTV: Decodable, Equatable, Identifiable, Sendable {
    enum Power: String, Decodable, Sendable { case on, off, waking }
    let id: String; let name: String; let power: Power; let muted: Bool?; let volume: Int?
}
enum ServiceError: Error, Equatable { case unreachable, unauthorised, tvOff, failed }
protocol TVService: Sendable {
    func tvs() async throws -> [WatchTV]
    func press(_ button: String, on tvID: String) async throws
}
struct TVServiceClient: TVService { init(baseURL: URL, token: String, session: URLSession) }
@Observable @MainActor final class WatchController {
    init(service: any TVService)
    private(set) var tv: WatchTV?; private(set) var pageIndex: Int; private(set) var message: String?
    private(set) var failureCount: Int                          // drives the failure haptic
    func isEnabled(_ button: PadButton) -> Bool
    @discardableResult func tap(_ button: PadButton) async -> Bool   // false if it failed or was discarded
    func turnCrown(by clicks: Int) async                        // positive = up; returns when all are sent or dropped
    func refresh() async
    var pollInterval: Duration { get }                          // 5 s, or 2 s while waking
}
@MainActor final class HoldRepeater {
    init(delay: Duration = .milliseconds(400), interval: Duration = .milliseconds(140))
    func begin(_ action: @escaping @MainActor () async -> Bool)
    func end()
}
```

- [ ] **Step 1: Write failing tests:**
  - Page 1 by id: `home up exit / left ok right / back down next`. Page 2: `hdmi4 volume-up power / nil mute nil / ps5 volume-down next`. Only arrows and volume have `repeats`.
  - Client: the URL, method, bearer header and body are right; 401, 409, other statuses and `URLError` map to `unauthorised`, `tvOff`, `failed` and `unreachable`. Presses time out after 3 seconds.
  - Next cycles 0, 1, 0 and works with no TV loaded.
  - With the TV off, only Power and Next are enabled; with no TV loaded, only Next.
  - A failed refresh keeps the last known TV and sets `message`; a good one clears it.
  - A press on page 2 is followed by a refresh; one on page 1 is not.
  - *Review Focus 4:* three taps started together against a slow service arrive in order, never two at once. If the first fails, the other two are discarded and return false.
  - *Review Focus 5:* `end()` during a slow action: that action finishes and no other starts.
  - Crown: `turnCrown(by: 1)` presses `up` on page 1 and `volume-up` on page 2; `-1` presses `down` and `volume-down`. Ten clicks during one slow request send four in all (that one, then the three allowed to wait). Reversing drops the waiting clicks and then sends the new direction. A failure drops the waiting ones. With the TV off, or none loaded, nothing is sent. A burst on page 2 is followed by one refresh, not one per click.
  - A tap shorter than the delay fires exactly once. A hold fires at once, then repeats after the delay. An action returning false stops it.
- [ ] **Step 2:** `xcodegen generate`, then the `xcodebuild test` command in `CLAUDE.md`. Expected: FAIL to compile.
- [ ] **Step 3: Implement.** Messages: `Can't reach the TV service`, `The TV service refused the token`, `The TV is off`, `That didn't work`. `HoldRepeater` ends by setting a flag, not by cancelling its task, which would cancel the request in flight.
- [ ] **Step 4:** Run the tests on iOS and macOS. Expected: PASS.
- [ ] **Step 5:** Commit `feat(watch): button pages, service client and hold-to-repeat`.

### Task 8: Watch app

**Files:** Create `TVRemote/watchOS/{TVRemoteWatchApp,GridView,PadButtonView}.swift`, `TVRemote/Resources/watchOS/{Info.plist,Watch.xcconfig,Assets.xcassets}`, `scripts/fetch-watch-token.sh`. Modify `project.yml`, `.gitignore`, `.github/workflows/ci.yml`.

- [ ] **Step 1: Target `TVRemoteWatch`:** application, platform watchOS 10.0, sources `TVRemote/watchOS`, `TVRemote/WatchCore`, `TVRemote/Shared/Theme.swift` and the watch assets; bundle id `com.nakomis.tvremote.watchkitapp`. Info.plist: `WKApplication` true, `WKRunsIndependentlyOfCompanionApp` true, `WKCompanionAppBundleIdentifier` `com.nakomis.tvremote`, `TVServiceToken` `$(TV_SERVICE_TOKEN)`. Add it as a dependency of `TVRemote`, so it is embedded. The icon is `docs/icon/source-1024.png`.
- [ ] **Step 2: Token.** `Watch.xcconfig` contains `TV_SERVICE_TOKEN =` and `#include? "Watch.local.xcconfig"`. The script writes that git-ignored file from SSM. Run `git check-ignore` on it before the first fetch. The base URL is a Swift constant, because `//` starts a comment in an xcconfig.
- [ ] **Step 3: Views.** A 3×3 grid filling the space below the clock, 4 pt gaps, `Theme` colours, OK in the accent colour. Symbols where one exists, text for OK, `HDMI 4` and `PS5`. Mute's symbol follows `muted`; Power is green when on, pulsing while waking, grey when off. Disabled buttons at 0.35 opacity. `message` shows over the grid for 2 seconds.
- [ ] **Step 4: Input.** Repeating buttons use `onLongPressGesture(minimumDuration: .infinity, perform: {}, onPressingChanged:)` to drive `HoldRepeater`; the rest are plain `Button`s. Each has an accessibility label, and repeating ones an accessibility action. The grid is focusable and uses `digitalCrownRotation` with a detent per click and the system's haptics; the whole-number change since the last event goes to `turnCrown(by:)`, and turning the crown towards the top of the watch must mean up (check on the real watch). Click haptic on each touch, failure haptic when `failureCount` changes. Leaving `.active` ends any hold and stops polling; returning refreshes at once.
- [ ] **Step 5:** Build `TVRemoteWatch` for the simulator, and `TVRemote` and `TVRemoteMac` as before. Add the watch build to CI, with no token. Expected: all succeed.
- [ ] **Step 6:** Screenshot both pages on the 42 mm and 49 mm simulators. Nothing clipped, every label legible. Attach them to the PR.
- [ ] **Step 7:** Commit `feat(watch): the 3x3 remote`.

### Task 9: Documentation and acceptance (ends with PR C)

**Files:** Modify `CLAUDE.md`, `README.md`, `docs/architecture/tv-remote.drawio`.

- [ ] **Step 1:** Document the watch path, why it cannot connect directly, that the simulator hides this, the pairing and token steps, and the new layout. Add the watch, Mace and Rey to the diagram; the commit hook makes the SVG.
- [ ] **Step 2:** Run all tests, open PR C `feat(watch): Apple Watch remote`.
- [ ] **Step 3: Acceptance on Martin's watch**, on home Wi-Fi with the iPhone's Wi-Fi and Bluetooth turned off in **Settings** (not Control Centre):
  - [ ] Every button on both pages does what it says.
  - [ ] Holding volume and an arrow repeats, and stops on release.
  - [ ] The crown changes the volume on page 2 and scrolls a long list on page 1, the right way round, and stops promptly.
  - [ ] Power turns the LG off, and on again from standby.
  - [ ] Turning the LG on with its own remote shows up on the watch.
  - [ ] With Wi-Fi off on the watch too, a tap gives a message, not a hang.
- [ ] **Step 4:** Record the results in the PR, including any failures. Stop for review.
