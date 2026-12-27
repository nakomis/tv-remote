# Apple Watch remote: design

Status: approved by Martin on 27 Dec 2026, with hold-to-switch moved to Next.

"Decided" means Martin said so. "Proposed" is Claude's call, open to correction.

## Intent

Control the television from an Apple Watch, with a 3×3 grid of buttons inspired
by the Stream Deck. It must work when the iPhone is elsewhere (decided), so the
phone cannot be part of the path.

## Goals

- The two pages of buttons below, on the wrist.
- Works with the iPhone off or out of the house, provided the watch is on the
  home Wi-Fi.
- Adding the bedroom TV later needs a new driver and config, not a redesign.

## Non-goals

- Use away from home (decided: home network only).
- Text entry, app launching, complications.
- Changing how the existing iPhone and Mac apps reach the TV. They stay direct.
- The bedroom TV itself, in the first version (decided: "at some point").

## Constraint that shapes everything

watchOS denies WebSockets, `NWConnection` and BSD sockets to ordinary apps; only
HTTP(S) through `URLSession` is allowed (Apple TN3135). The LG's control protocol
(SSAP) is WebSocket-only and Wake-on-LAN is UDP, so the watch cannot reach the TV
itself. **The simulator does not enforce this**, so only a real watch with the
iPhone's Wi-Fi and Bluetooth turned off in Settings proves the app works.

## Approaches

| Approach | Trade-off |
|---|---|
| Relay through the iPhone app | Nothing to host, but fails when the phone is elsewhere. Rejected by Martin |
| Service on Rey, watch connects straight to it | One less dependency, but Rey needs its own certificate and exposed port |
| **Service on Rey, behind the front door on Mace** | Trusted certificate and the usual pattern. Stops working if Mace is down. **Picked** |

Rey was picked over the other hosts because it already runs the NakTV feed, is
general compute, and holds nothing canonical.

```
Watch --HTTPS--> front door (Mace) --HTTP--> tv-remote service (Rey) --SSAP/WoL--> LG B3
                                                                    '--later-----> Bravia
```

## Watch app

```
 Page 1                    Page 2
 Home   ↑     Exit         HDMI 4   Vol+   Power
 ←      OK    →            ·        Mute   ·
 Back   ↓     Next         PS5      Vol−   Next
```

- Decided: every position except Power. "Next" is always bottom right and
  cycles the pages.
- Proposed: Power in page 2's top right. The two `·` slots are blank and inert.
- Pages are data (a list of nine optional buttons), so adding one is a one-line
  change.
- The grid fills the screen. Always dark, using the existing `Theme.swift`.
- Each tap gives an immediate haptic. A failed request gives the failure haptic
  and a brief message over the grid. Presses are sent one at a time, in the order
  tapped. A failed press is not retried, and it discards any still waiting: a
  late "down" is worse than a lost one.
- **Holding an arrow or a volume button repeats it (decided).** Proposed: the
  first press goes at once, repeats start after 0.4 seconds and then run at up to
  about 7 a second. Only one request is in flight at a time, so a slow network
  slows the repeat rather than building a backlog that overshoots after release.
  Release, a failure, or the app leaving the foreground stops it.
- **Turning the Digital Crown presses the top-middle and bottom-middle buttons of
  the current page (decided):** volume on page 2, up and down on page 1 for long
  lists. Proposed: one press per click of the crown, turning up for the top
  button. At most three clicks wait to be sent and the rest are dropped, so the
  TV stops soon after the crown does. Reversing discards any still waiting.
- Other buttons fire once however long they are held. Holding Next is reserved
  for switching TVs (below) and does nothing in the first version.
- The app reads the state when it opens, after each non-navigation press, and
  every 5 seconds while in the foreground. It does nothing in the background.
- Mute shows whether the TV is muted. Power shows off, waking or on. While the
  TV is off, the other buttons are dimmed but Power and Next work.
- Power toggles. Turning off needs no confirmation; the button is on page 2.

It is a new watchOS target in this repo's `project.yml`, embedded in the iPhone
app but marked as able to run independently. Minimum watchOS 10.

## Service

- TypeScript on Node, as Cthulhu is, in `server/` in this repo. One container,
  host networking (Wake-on-LAN is a broadcast), port 9140 (9130 is ATC's on
  Mace, so avoided for clarity).
- Holds the SSAP connection and pointer socket open, reconnecting every 5
  seconds while the TV is unreachable. The pitfalls recorded in this repo's
  `CLAUDE.md` and Swift sources apply: port 3001 with a self-signed certificate,
  dropped idle pointer sockets, `volumeStatus` nesting, the permission list in
  `SSAPHandshake`, and the /16 broadcast address.
- Reuses the Mac app's existing pairing key (Martin's suggestion), copied once
  from the Mac's login keychain to a persistent volume on Rey, so the TV need not
  prompt. If the TV will not accept it from a second client at the same time,
  the service pairs for itself instead, with one prompt. Without a valid key it
  stays idle, because retrying would put the prompt on the TV over and over.

### API

| Call | Meaning |
|---|---|
| `GET /api/tvs` | Every TV: id, name, power (`on`, `off`, `waking`), muted, volume |
| `POST /api/tvs/{id}/press` with `{"button": "up"}` | One press |
| `GET /health` | Service is up. Healthy even when the TV is off |

Buttons are `up down left right ok home back exit volume-up volume-down mute
power hdmi4 ps5`. They are intents: the service maps them to each TV's protocol.
A press returns once it has been sent. `power` returns immediately and the state
moves through `waking`. Navigation is unacknowledged by the TV, so success means
"sent", not "obeyed". Pressing anything but `power` while the TV is off returns
409.

On the LG, `hdmi4` is input `HDMI_4` and `ps5` is `HDMI_3`. These are config, by
id, never by label.

### Security

- `tv.home.nakomis.com` on the front door, forwarding only `/api/`.
- **Its own DNS record: `tv.home` → `172.29.0.3`** (Mace), beside the `*.home`
  wildcard in `home-infra-stack.ts`. The wildcard points at the public address,
  so without this the watch would go out through the router and back, and could
  arrive with an address the allowlist rejects. The existing wildcard
  certificate already covers the name. Private addresses do survive the home DNS
  (checked from the Mac, 27 Dec 2026).
- The router still forwards port 443 to Mace, so someone outside could ask for
  this hostname. The vhost therefore accepts only `172.29.0.0/16` and denies
  the router itself (`172.29.0.1`), in case it rewrites outside traffic to its
  own address.
- The front door normally requires a client certificate. This path is exempt, as
  OctoPrint's `/api/` is, because installing one on a watch is awkward. In
  exchange the service requires a bearer token on every `/api/` call.
- The token lives in SSM. Ansible gives it to the service; a git-ignored
  xcconfig gives it to the watch build. Rotating it means reinstalling the app.

### Deployment

In `home-infra`, as its own PR: a compose project and tagged tasks in Rey's
playbook following Cthulhu's pattern, deployed by midichlorian, plus the vhost on
Mace, deployed with `scripts/mace-ansible.sh`. Each task needs its `dr_ec2`
decision; proposed: the service does not run on a stand-in.

## Second TV (later, but allowed for now)

NakTV's docs describe a Sony BRAVIA KD-49XH81 on Android TV (API 28) at
`172.29.0.13`, which Martin confirms is the bedroom TV. It does not speak SSAP. Sony
sets offer an HTTP control interface using a pre-shared key; whether this one
does everything needed is untested and is the first job of that phase.

What the first version does for it:

- The service has a `TvDriver` interface (state, press) with the LG as its only
  implementation. TVs are a config list.
- The API carries a TV id, and the watch never assumes there is just one.
- Button names are intents. Each TV's config says what each input button does.

What that phase adds:

- **Automatic choice (decided):** when the app opens, if exactly one TV is on,
  use it. Proposed: if both or neither are on, use the last one used.
- **Click and hold (decided):** holding Next, on either page, opens the list of
  TVs. The hold must not also turn the page.
- Proposed: a manual choice lasts until the app is next opened, and the TV's
  name appears briefly whenever the selection changes.

## Testing

- Service: unit tests for the button mapping, state and auth, against a fake
  driver. The real LG is checked by hand, as `scripts/probe.py` does now.
- Watch: Swift Testing for the page model, API client, state handling and
  hold-to-repeat (timing, one request at a time, stops on release).
- Acceptance: every button on a real watch, with the iPhone's Wi-Fi and
  Bluetooth turned off in Settings, including power on from standby.
- Exposure: from outside the network, a request for `tv.home.nakomis.com` sent to
  the public address must get 403, with and without the token.

## Left to the builder

Library choices, file layout, reconnect internals, timeouts, message wording,
and icon details.
