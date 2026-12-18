# cog_meet_server

The cog_meet meeting service: video, audio and screen sharing reused across
CogDev projects. edu_lab's live classroom is the first user.

**v1.0.0** is the control plane apps talk to, around a self-hosted
[LiveKit](https://github.com/livekit/livekit) server as the media engine
(decision D10, **proposed**: see [`docs/decisions.md`](docs/decisions.md)):

- the server API for app backends: rooms, join tokens, participants and their
  rights, data messages ([`docs/api.md`](docs/api.md));
- tenants, projects and keys from a config file, with plan limits;
- signed webhooks with retries;
- Prometheus metrics and structured JSON logs.

Media (WebRTC, simulcast, TURN) is LiveKit's, running on our own server. No
LiveKit Cloud, no account, no outside service.
[`docs/requirements-coverage.md`](docs/requirements-coverage.md) maps every v1
requirement to where it is met.

```
app backend ──(signed JWT)──▶ cog_meet_server ──▶ LiveKit server (our VPS)
     ▲                         │     ▲                    ▲
     └──── signed webhooks ────┘     └── room events ─────┤
                                                           │
app client (livekit_client) ───────── token + url ─────────┘
```

## Run it locally (Windows, PowerShell)

You need Node.js 22+ and Docker Desktop.

1. **Start LiveKit** with cog_meet's local config (it sends room events to the
   server on port 8080). If the old `cog_meet_livekit` `--dev` container is
   running, remove it first: `docker rm -f cog_meet_livekit`.

   ```powershell
   docker compose -f deploy/local/docker-compose.yml up -d
   ```

2. **Install and configure**

   ```powershell
   npm install
   Copy-Item .env.example .env
   Copy-Item tenants.example.yaml tenants.local.yaml
   node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
   ```

   Paste the printed secret into `tenants.local.yaml` in place of
   `replace-me-…`. Both files are git-ignored.

3. **Start the server**

   ```powershell
   npm run dev
   ```

   It refuses to start, and says which key, if anything in `.env` or
   `tenants.local.yaml` is missing or wrong.

4. **Try it**

   ```powershell
   $t = npm run -s sign-request -- edulab-local
   $h = @{ Authorization = "Bearer $t" }
   Invoke-RestMethod -Method Post http://localhost:8080/v1/rooms -Headers $h -ContentType 'application/json' -Body '{"name":"lesson-42"}'
   Invoke-RestMethod -Method Post http://localhost:8080/v1/rooms/lesson-42/tokens -Headers $h -ContentType 'application/json' -Body '{"identity":"user-1","name":"Teacher","role":"teacher","permission":{"can_publish":true,"can_publish_sources":["microphone","camera","screen_share"],"can_subscribe":true,"can_publish_data":true}}'
   ```

   Paste the returned `token` and `url` into https://meet.livekit.io (custom
   tab) to join from a browser, or into the Flutter app. Metrics:
   http://localhost:9464/internal/metrics.

## Checks

| Command | What |
|---|---|
| `npm test` | Unit tests (fake engine, no network) |
| `npm run test:livekit` | The API against a real LiveKit with real participants. Set `LIVEKIT_BIN` to a `livekit-server` binary (Linux/macOS, and CI), or run LiveKit yourself and set `LIVEKIT_URL`/`LIVEKIT_API_KEY`/`LIVEKIT_API_SECRET` |
| `npm run lint`, `npm run format:check`, `npm run typecheck` | As in CI (`.github/workflows/checks.yml`) |
| `npm run build`, `npm start` | Compiled server in `dist/` |

## Code

One folder per architecture box, handler → service → store
([`docs/conventions.md`](docs/conventions.md)):

| Folder | Box |
|---|---|
| `src/api/` | Server API: Fastify app, auth, routes, envelopes, request logs |
| `src/tenants/` | Tenants & keys: file loader, request authentication |
| `src/policy/` | Plans & limits: room size and duration |
| `src/rooms/` | Rooms & tokens: business rules, rights kept for rejoin, room sweeper |
| `src/media/` | Media nodes: the `MediaEngine` interface, its LiveKit implementation, a fake for tests |
| `src/webhooks/` | Webhooks: signing, delivery, retries, delivery log |
| `src/events/` | Event bus (in memory) |
| `src/store/memory/` | In-memory stores for the pilot |
| `src/observability/` | Logger, trace ids, metrics |
| `src/config/` | Environment variables, checked at start |

## Docs

| File | What |
|---|---|
| [`docs/start-here.md`](docs/start-here.md) | **New here? Start with this** |
| [`docs/api.md`](docs/api.md) | Server API v1 reference, webhook format and verification |
| [`docs/requirements.md`](docs/requirements.md) | What v1 must do |
| [`docs/requirements-coverage.md`](docs/requirements-coverage.md) | Where each requirement is met |
| [`docs/decisions.md`](docs/decisions.md) | Decisions made, open and proposed (D10) |
| [`docs/stack-decision-brief.md`](docs/stack-decision-brief.md) | The media library spike |
| [`docs/conventions.md`](docs/conventions.md) | Layout, layers, API format, logging, branches |
| [`docs/architecture.html`](docs/architecture.html) | Target architecture ([published copy](https://claude.ai/artifact/QY2diGN8KPyq82seYCTBSV)) |

Related repos: `cog_meet_flutter` (Flutter SDK), `cog_meet_js` (browser SDK),
`cog_meet_infra` (deployment).
