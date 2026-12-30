# URL Shortener with Click Analytics

A small but production-minded URL shortener built with the **Node.js standard
library only** — zero npm dependencies, so it runs and tests completely
offline. It creates short links (generated or custom alias), redirects with
click tracking, supports expiring links, rate-limits link creation, and
exposes per-link analytics: total clicks, clicks by day, by referrer host,
and by device class (derived from the User-Agent).

Built by **Edla Ankit** as a backend/system-design portfolio project: the
interesting parts are the trade-offs, which are documented below the way an
interviewer would probe them.

## Features

- **Short-code generation** — random base62 codes (default 7 chars,
  62⁷ ≈ 3.5 trillion combinations) with collision retry and automatic
  length growth if a length gets crowded.
- **Custom aliases** — 3–32 chars, `[A-Za-z0-9_-]`, reserved words
  (`api`, `health`, …) rejected, duplicates return `409`.
- **Redirects** — `302` with `Cache-Control: no-store`, so every visit is
  counted and links can still expire or change destination.
- **Expiring links** — set `expiresAt` (ISO timestamp) or `ttlSeconds`;
  expired links return `410 Gone`, distinct from `404` for unknown codes.
- **Click analytics** — total, by UTC day, by referrer hostname
  (`direct` when absent), by device class (`mobile` / `tablet` /
  `desktop` / `bot` / `unknown`, classified from the User-Agent; raw
  user-agent strings and full referrer URLs are deliberately not stored).
- **Rate limiting** — in-memory fixed window per client IP on link
  creation (default 30/minute), with `X-RateLimit-*` headers and
  `429` + `Retry-After` when exceeded.
- **Input validation** — only `http://` / `https://` destinations;
  `javascript:`, `data:`, `file:` and credential-embedded URLs are
  rejected; request bodies are size-capped.
- **Pluggable storage** — a small repository interface with in-memory
  (tests) and atomic JSON-file (single instance) implementations.
- **Tests, Docker, CI** — `node:test` suite (unit + HTTP integration),
  a non-root Dockerfile, and GitHub Actions across Node 20/22.

## Architecture

```mermaid
flowchart LR
    Client -->|POST /api/links| App[HTTP app<br/>src/app.js]
    Visitor -->|GET /:code| App
    Owner -->|GET /api/links/:code/analytics| App
    App --> RL[Rate limiter<br/>src/rateLimit.js]
    App --> SC[Short codes<br/>src/shortcode.js]
    App --> AN[Analytics<br/>src/analytics.js]
    App --> Repo[(Repository interface<br/>src/store.js)]
    Repo --> Mem[InMemoryStore<br/>tests]
    Repo --> Json[JsonFileStore<br/>atomic file writes]
    Repo -.->|scaling path| PG[(Postgres + Redis)]
```

| File | Responsibility |
| --- | --- |
| `src/server.js` | Entry point: reads env config, wires store + limiter, listens |
| `src/app.js` | HTTP routing, status codes, request/response handling |
| `src/shortcode.js` | Base62 generation, collision handling, alias validation |
| `src/validate.js` | Destination-URL and expiry validation |
| `src/analytics.js` | Device classification, referrer reduction, click aggregation (pure functions) |
| `src/rateLimit.js` | Fixed-window rate limiter |
| `src/store.js` | Repository interface: in-memory + JSON-file implementations |
| `test/` | `node:test` unit and HTTP integration tests |

## Quick start

Requires Node.js ≥ 20. No `npm install` step — there are no dependencies.

```bash
npm start            # listens on http://0.0.0.0:3000
npm test             # run the test suite
```

With configuration (see `.env.example`):

```bash
cp .env.example .env
node --env-file=.env src/server.js
```

With Docker:

```bash
docker build -t url-shortener-analytics .
docker run -p 3000:3000 -v shortener-data:/app/data url-shortener-analytics
```

## API

| Method & path | Description | Success | Errors |
| --- | --- | --- | --- |
| `POST /api/links` | Create a short link | `201` | `400` invalid input · `409` alias taken · `413` body too large · `429` rate limited |
| `GET /:code` | Redirect to destination, record click | `302` | `404` unknown code · `410` expired |
| `GET /api/links/:code/analytics` | Click analytics for a link | `200` | `404` unknown code |
| `GET /health` | Liveness check | `200` | — |

### Create a link

```bash
curl -i -X POST http://localhost:3000/api/links \
  -H 'Content-Type: application/json' \
  -d '{"url": "https://example.com/some/very/long/path"}'
```

```json
{
  "code": "aB3x9Qz",
  "shortUrl": "http://localhost:3000/aB3x9Qz",
  "originalUrl": "https://example.com/some/very/long/path",
  "createdAt": "2026-01-01T00:00:00.000Z",
  "expiresAt": null
}
```

Custom alias and expiry (either `expiresAt` or `ttlSeconds`):

```bash
curl -X POST http://localhost:3000/api/links \
  -H 'Content-Type: application/json' \
  -d '{"url": "https://example.com/promo", "customAlias": "promo", "ttlSeconds": 86400}'
```

### Redirect

```bash
curl -i http://localhost:3000/promo
# HTTP/1.1 302 Found
# Location: https://example.com/promo
```

### Analytics

```bash
curl http://localhost:3000/api/links/promo/analytics
```

```json
{
  "code": "promo",
  "shortUrl": "http://localhost:3000/promo",
  "originalUrl": "https://example.com/promo",
  "createdAt": "2026-01-01T00:00:00.000Z",
  "expiresAt": "2026-01-02T00:00:00.000Z",
  "expired": false,
  "totalClicks": 3,
  "byDay": { "2026-01-01": 3 },
  "byReferrer": { "direct": 2, "news.example.com": 1 },
  "byDevice": { "mobile": 2, "desktop": 1 },
  "lastClickedAt": "2026-01-01T12:00:00.000Z"
}
```

(The JSON above is an illustrative example response, not live data.
`examples/sample-links.json` is likewise clearly-labelled sample data
showing the on-disk storage shape.)

## Configuration

| Variable | Default | Meaning |
| --- | --- | --- |
| `PORT` | `3000` | Listen port |
| `HOST` | `0.0.0.0` | Listen host |
| `BASE_URL` | _(Host header)_ | Public base for building short URLs |
| `DATA_FILE` | `./data/links.json` | JSON persistence file |
| `CODE_LENGTH` | `7` | Generated code length |
| `RATE_LIMIT_MAX` | `30` | Link creations allowed per window per IP |
| `RATE_LIMIT_WINDOW_MS` | `60000` | Rate-limit window size |

## Design trade-offs (the interview questions)

### Random codes vs. a counter vs. hashing the URL

- **Counter + base62 encoding** guarantees uniqueness with no collision
  checks and gives the shortest codes, but codes are sequential:
  anyone can enumerate every link and infer total volume. It also needs
  a shared atomic counter once you run more than one instance.
- **Hashing the URL** (e.g. first 7 chars of SHA-256) is deterministic,
  so the same URL always maps to the same code — but two users shortening
  the same URL collide, custom aliases/expiry per user break, and hash
  truncation still needs collision handling.
- **Random base62 (chosen)**: codes are unguessable and leak nothing.
  The cost is a uniqueness check per insert. At 7 chars the space is
  ~3.5 trillion; by the birthday bound, collision probability stays
  negligible until tens of millions of links, and the generator retries
  on collision and grows the code length if retries keep failing. The
  repository's unique constraint is the final guard (`409` for aliases).

### Why 302, not 301?

A `301` is cached aggressively by browsers, so repeat visits would skip
the server entirely — clicks would stop being counted and an expiring
link would keep working from cache. `302` + `no-store` costs one extra
request per visit and buys correct analytics and expiry.

### Storage: JSON file today, Postgres/Redis tomorrow

The app talks to a four-method repository interface
(`getByCode`, `has`, `insert`, `recordClick`). The JSON-file
implementation rewrites the dataset atomically (temp file + rename) on
each mutation, so a crash can't corrupt existing data. Its limits are
honest ones: single process, whole dataset in memory, O(n) write per
click. The scaling path keeps the same interface:

- **Postgres** for links (`code` as primary key gives the uniqueness
  constraint for free) and click events (append-only table, indexed by
  `code, day` for analytics queries).
- **Redis** as a read-through cache for hot codes on the redirect path
  (the read-heavy path), and as the shared store for rate limiting
  (`INCR` + `EXPIRE`) once there are multiple app instances.
- **Analytics write path**: today a click is appended synchronously
  before redirecting. At scale that couples redirect latency to a
  write; the standard fix is to enqueue the click (queue/stream) and
  aggregate asynchronously into daily rollups, accepting
  seconds-level analytics lag for a faster, more available redirect.

### Rate limiting: fixed window

Fixed-window counting per IP is simple and predictable; the known flaw
is a burst of up to 2× the limit across a window boundary. A token
bucket smooths bursts and a sliding window is fairer, at more state per
client. For link creation (abuse prevention, not billing) fixed window
is the right complexity. It is per-process state: with multiple
instances it must move to Redis, and behind a proxy the client key must
come from a trusted `X-Forwarded-For` hop rather than the socket —
trusting that header unconditionally would let clients spoof keys.

### Privacy choices in analytics

Only the referrer **hostname** is stored (full URLs can leak private
paths/query params), and the User-Agent is reduced to a coarse device
class rather than stored raw. That is enough for product analytics
without building a fingerprinting dataset.

### What this deliberately does not do (yet)

No authentication or per-user ownership (anyone who knows a code can
view its analytics), no link editing/deletion, no malware/phishing URL
screening, and no multi-instance deployment. Those are roadmap items,
not hidden gaps.

## Roadmap

- [ ] User accounts + API keys; analytics restricted to the link owner
- [ ] Postgres store implementation + Redis cache / shared rate limiting
- [ ] Async click pipeline with daily rollup tables
- [ ] Link management: edit destination, delete, list own links
- [ ] Abuse controls: destination blocklist / safe-browsing checks
- [ ] QR code generation for short links

## Testing

```bash
npm test
```

The suite (20 tests) covers code generation and collision retry/length
growth, alias and URL validation, expiry semantics, analytics
aggregation, device classification, rate-limiter windows, store
persistence, and full HTTP flows (create → redirect → analytics,
`409`/`410`/`429` paths) against an ephemeral port. CI runs it on
Node 20 and 22.

## License

MIT — see [LICENSE](LICENSE). Copyright © 2026 Edla Ankit.
