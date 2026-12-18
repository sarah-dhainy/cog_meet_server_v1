# v1 requirements coverage

Where each item of [`requirements.md`](requirements.md) is met in
`cog_meet_server` v1.0.0 (with the media engine of decision D10, proposed).

**Unit** = `npm test` (fake engine). **LiveKit** = `npm run test:livekit` (real
LiveKit 1.14, real participants via `@livekit/rtc-node`).

## Server API

| ID | Requirement | Where | Proved by |
|---|---|---|---|
| S1 | Create room, empty timeout, max participants | `POST /v1/rooms` → `rooms.service.ts createRoom`; default 600 s, cap from the plan | Unit, LiveKit |
| S2 | Delete room, everyone disconnected "room deleted" | `DELETE /v1/rooms/{room}` | LiveKit: client gets `ROOM_DELETED` |
| S3 | List participants | `GET /v1/rooms/{room}/participants` | Unit, LiveKit |
| S4 | Replace the whole permission set + attributes | `PUT …/participants/{identity}`; the engine unpublishes revoked sources server-side | LiveKit: mic track removed < 1.5 s after revoke |
| S5 | Data on a named topic | `POST …/data` (`chat`, `chat_state`), ≤15 KB | Unit, LiveKit: received with topic |
| S6 | Authenticated with the app's key and secret | `tenants.service.ts authenticate`: HS256 JWT, `iss` = key id, ≤10 min | Unit (missing, unknown key, wrong secret, expired, too long, no exp) |

## Tokens

| ID | Requirement | Where | Note |
|---|---|---|---|
| T1 | Short-lived HS256 JWT | `POST …/tokens`, 4 h | **Changed (D10):** cog_meet signs the token, the app asks for it with its key. Keeps tenants apart. |
| T2 | Grants incl. sources and hidden | `livekit.engine.ts createJoinToken` | LiveKit: locked student can't publish; hidden parent invisible |
| T3 | `role` attribute | `role` field → attribute | Unit, LiveKit |
| T4 | Rejoin keeps current rights | `RightsStore` (in memory), used when the token request has no `permission` | Unit, LiveKit |

## Webhooks

| ID | Requirement | Where | Proved by |
|---|---|---|---|
| W1 | The five events with room, identity, timestamps | LiveKit → `/internal/livekit/webhook` (verified) → event bus → `webhooks.service.ts` | Unit, LiveKit (events from a real session) |
| W2 | Signed: JWT with the app secret + SHA-256 of the body | `webhooks.signing.ts` | Unit (tampered body and wrong secret fail), LiveKit |
| W3 | Unique id, retries until 2xx | Exponential backoff, same id, delivery log | Unit (retry, give up, duplicate) |

## Media and clients (by the engine and its SDKs)

| ID | Requirement | How |
|---|---|---|
| C1 | Mic and camera | LiveKit SDK `setMicrophoneEnabled`, `setCameraEnabled`, camera switch |
| C2 | Screen share (Android, iOS in-app, browsers, screen audio) | LiveKit SDK `setScreenShareEnabled`; sources `screen_share`, `screen_share_audio` in the grant |
| C3 | iOS whole-device share | Later (Broadcast Upload Extension, supported by `livekit_client`) |
| C4 | Simulcast | LiveKit default for cameras |
| C5 | Adaptive stream, dynacast | Client `RoomOptions(adaptiveStream: true, dynacast: true)` |
| C6 | Client events | LiveKit SDK events (reconnecting, disconnected with reason, permissions, attributes, data with topic, tracks, active speakers, quality) |
| C7 | Audio-only mode | Client unsubscribes video tracks |
| C8 | Hidden participants | `hidden: true` → receive-only grant + hidden | LiveKit test |
| C9 | Flutter iOS/Android/web, plain JS | `livekit_client` (Flutter, incl. web), `livekit-client` (JS) |

## Networks

| ID | Requirement | How |
|---|---|---|
| N1 | Direct UDP | LiveKit `rtc.udp_port` / port range |
| N2 | TURN over TLS on 443 | LiveKit's embedded TURN (`turn.enabled`, `tls_port: 443`, certificate): production config in `cog_meet_infra` |
| N3 | Audio first | LiveKit congestion control prioritises audio; simulcast layers drop first |
| N4 | Network switch without rejoin | LiveKit ICE restart / resume; permissions are kept by the server |

## Operations

| ID | Requirement | Where |
|---|---|---|
| O1 | Own VPS, never `144.91.73.1` | Deployment (`cog_meet_infra`) |
| O2 | Prometheus metrics, structured logs | `cogmeet_*` on `/internal/metrics` (private port): rooms, participants, tokens, refused joins, webhooks, HTTP, process CPU/memory. Bitrate, packet loss and per-node CPU from LiveKit's own `prometheus_port`. JSON logs per conventions §11 |
| O3 | No database | Tenants from `COGMEET_TENANTS_FILE`; rooms in LiveKit; rights, webhook queue and log in memory (lost on restart: rights fall back to locked, pending webhooks are dropped) |
| O4 | Several servers | Later: Redis for rights/queue, LiveKit multi-node with Redis |

## Pilot acceptance (§4)

| Step | Covered by |
|---|---|
| 1 Students join locked | Default permission; LiveKit test |
| 2 Allow mic, revoke, cut off immediately | S4; LiveKit test (< 1.5 s) |
| 3 Mute all | S4 per student |
| 4 Screen share | Teacher token with `screen_share` |
| 5 Chat + lock | S5 `chat` / `chat_state` |
| 6 Hidden parent | C8; LiveKit test |
| 7 Weak link, audio stays | N3 (engine) |
| 8 Port 443 only | N2 (production TURN/TLS) |
| 9 Attendance from webhooks | W1–W3 |
| 10 End lesson | S2; LiveKit test |

Steps 4, 7, 8 need real phones and the production deployment: they are the
`e2e/` and on-site tests, not this repo's automated tests.
