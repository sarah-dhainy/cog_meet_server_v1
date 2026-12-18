# Server API v1

What a project backend (edu_lab's Laravel) calls. Base URL: the cog_meet
server, e.g. `https://meet.lightschool.example`, path prefix `/v1`. JSON in and
out, `snake_case`, times in ISO 8601 UTC. Envelopes and status codes follow
[`conventions.md` §9](conventions.md).

## Authentication (S6)

Every call carries `Authorization: Bearer <jwt>`:

- HS256, signed with the project's **secret** (from `tenants.local.yaml`);
- `iss` = the project's **key id**;
- `iat` and `exp`, at most 10 minutes apart (sign a fresh one per call, 60 s is plenty).

The secret never travels. In PHP with `firebase/php-jwt`:

```php
$jwt = JWT::encode(['iss' => $keyId, 'iat' => time(), 'exp' => time() + 60], $secret, 'HS256');
```

For trying calls by hand: `npm run sign-request -- <key-id>` prints a 5-minute token.

Optional: send `X-Trace-Id` (8–128 of `A-Z a-z 0-9 . _ -`); it comes back in the
response header and appears in every log line and webhook for that request.

## Rooms

### `POST /v1/rooms` (S1) → 201 `room_created`

```json
{ "name": "lesson-42", "empty_timeout": 600, "max_participants": 100 }
```

`name`: letters, digits, `_`, `-`, at most 64. `empty_timeout` (seconds, default
600): an empty room closes itself after this. `max_participants`: default and
cap = the tenant plan's `max_participants_per_room`; above it → 409
`limit_reached`. Creating a room that exists returns it.

```json
{ "success": true, "message": "room_created",
  "data": { "room": { "name": "lesson-42", "created_at": "2026-12-16T08:00:00.000Z",
                      "empty_timeout": 600, "max_participants": 100, "num_participants": 0 } } }
```

### `GET /v1/rooms` → `rooms_listed`, `GET /v1/rooms/{room}` → `room_found`

Only your project's rooms. Another project's room is 404 `room_not_found`.

### `DELETE /v1/rooms/{room}` (S2) → `room_deleted`

Everyone is disconnected with reason `ROOM_DELETED` (the app shows "The lesson
has ended"). 404 if the room isn't open.

## Join tokens (T1–T4)

### `POST /v1/rooms/{room}/tokens` → 201 `token_created`

```json
{
  "identity": "user-7",
  "name": "Lina",
  "role": "student",
  "attributes": { "class_id": "3" },
  "hidden": false,
  "permission": {
    "can_publish": false,
    "can_publish_sources": [],
    "can_subscribe": true,
    "can_publish_data": true
  }
}
```

| Field | |
|---|---|
| `identity` | Required. Your user id, e.g. `user-7` (letters, digits, `_ . @ : -`, ≤128) |
| `name` | Display name; defaults to `identity` |
| `role` | Put in the `role` attribute (T3): `teacher`, `student`, `parent`… |
| `attributes` | More attributes everyone in the room can read (snake_case keys, ≤20) |
| `hidden` | `true`: receive only, invisible to everyone else (C8). Forces a receive-only permission |
| `permission` | The rights to join with. **Omit it** and the participant gets their **current** rights if they were in this room before (T4: a revoked mic stays revoked on rejoin), otherwise the locked default: subscribe + data, no publishing |

Sources: `microphone`, `camera`, `screen_share`, `screen_share_audio`. With
`can_publish: true` you must list at least one (an empty list would mean "all"
in the engine, so it is refused with 422).

```json
{ "success": true, "message": "token_created",
  "data": { "token": "eyJ…", "url": "wss://meet.lightschool.example", "room": "lesson-42",
            "identity": "user-7", "expires_at": "2026-12-16T12:00:00.000Z", "hidden": false,
            "permission": { "can_publish": false, "can_publish_sources": [],
                            "can_subscribe": true, "can_publish_data": true } } }
```

Give the client `url` and `token`; it connects with the LiveKit client SDK
(`livekit_client` in Flutter): `room.connect(url, token)`. Lifetime: 4 hours
(`COGMEET_TOKEN_TTL_MINUTES`).

Refusals: 404 `room_not_found` (start the lesson first), 409 `limit_reached`
with `errors.limit` = `max_participants_per_room` (room full; someone already
inside can always get a new token) or `max_room_minutes` (the lesson ran past
the plan's limit).

## Participants

### `GET /v1/rooms/{room}/participants` (S3) → `participants_listed`

```json
{ "participants": [ { "identity": "user-7", "name": "Lina", "state": "active",
    "joined_at": "…", "hidden": false,
    "permission": { "can_publish": true, "can_publish_sources": ["microphone"], "can_subscribe": true, "can_publish_data": true },
    "attributes": { "role": "student" },
    "tracks": [ { "sid": "TR_…", "source": "microphone", "kind": "audio", "muted": false } ] } ] }
```

### `PUT /v1/rooms/{room}/participants/{identity}` (S4) → `participant_updated`

```json
{ "permission": { "can_publish": true, "can_publish_sources": ["microphone"],
                  "can_subscribe": true, "can_publish_data": true },
  "attributes": { "hand": "" } }
```

`permission` **replaces the whole set**. Revoking a source unpublishes it on the
server at once: the student is cut off even if their app ignores the change
(tested: under 1.5 s). The new rights are remembered for rejoins (T4).
`attributes` are merged; an empty string removes a key (clear a raised hand).
Send either or both. 404 `participant_not_found` if they aren't in the room.

"Mute all" (pilot test 3) = this call for each student from S3's list.

## Data (S5)

### `POST /v1/rooms/{room}/data` → `data_sent`

```json
{ "topic": "chat", "payload": { "from": "user-1", "text": "Welcome" },
  "destination_identities": ["user-7"] }
```

`payload`: a string, or JSON (sent as its JSON text). At most 15 000 bytes
(413 `payload_too_large`). `destination_identities` optional: omit for everyone.
Topics are yours: edu_lab uses `chat` and `chat_state`. Clients receive it on
the `dataReceived` event with the topic.

## Webhooks (W1–W3)

When a project has `webhook_url`, cog_meet POSTs:

```json
{ "id": "EV_N8cbWEXPgefo", "event": "participant_left", "created_at": "2026-12-16T08:44:10.000Z",
  "tenant": "light-school", "project": "edulab",
  "room": { "name": "lesson-42", "created_at": "2026-12-16T08:00:00.000Z", "num_participants": 9 },
  "participant": { "identity": "user-7", "name": "Lina", "joined_at": "2026-12-16T08:01:02.000Z",
                   "attributes": { "role": "student" }, "disconnect_reason": "client_initiated" } }
```

Events: `room_started`, `participant_joined`, `participant_left`,
`participant_connection_aborted`, `room_finished`.

**Verify it (W2)**: the `Authorization` header is a JWT (no `Bearer ` prefix,
the same scheme LiveKit uses), HS256 with your project secret, `iss` = your key
id, and a `sha256` claim = base64 of the SHA-256 of the raw body. Check the JWT,
then compare the hash of the exact bytes you received:

```php
$claims = JWT::decode($request->header('Authorization'), new Key($secret, 'HS256'));
abort_unless($claims->iss === $keyId, 401);
abort_unless(hash_equals($claims->sha256, base64_encode(hash('sha256', $request->getContent(), true))), 401);
```

**Retries (W3)**: until you answer 2xx, with backoff 1 s, 2 s, 4 s … up to 10
minutes, `COGMEET_WEBHOOK_MAX_ATTEMPTS` times (default 15). The same event keeps
the same `id`: store ids and ignore repeats. Also sent: `X-Cogmeet-Webhook-Id`,
`X-Trace-Id`.

### `GET /v1/webhooks/deliveries` → `deliveries_listed`

Your project's recent deliveries (id, event, room, status `delivered`/`failed`,
attempts, last HTTP status or error). In memory: cleared by a restart.

## Errors

| Status | `message` | When |
|---|---|---|
| 401 | `unauthorized` | No/bad/expired token; `errors.reason` says which |
| 404 | `room_not_found`, `participant_not_found`, `not_found` | |
| 409 | `limit_reached` | Plan limit; `errors.limit`, `errors.allowed` |
| 413 | `payload_too_large` | Data over 15 000 bytes, body over 64 KB |
| 422 | `validation_failed` | `errors` per field |
| 429 | `rate_limited` | Over `COGMEET_RATE_LIMIT_PER_MINUTE` for this key; `Retry-After` header |
| 500 | `server_error` | Logged with the trace id |
