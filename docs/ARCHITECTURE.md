# Architecture — Nuvio LustWave

> **Status:** Proposed architecture based on Phase 2 compatibility audit (2026-12-28). **Pending review before any implementation begins.**
>
> **Evidence labels:**
> - **VERIFIED FACT** — Directly observed in Nuvio or reference source code.
> - **INFERENCE** — Design recommendation derived from verified facts.
> - **UNKNOWN / NOT VERIFIED** — Requires empirical testing in a later phase.

---

## 1. Architectural Decision

- **Recommended approach (INFERENCE):** Build a **Stremio-compatible HTTP Addon Server** (Node.js + TypeScript/ESM) rather than a Nuvio Local JS Plugin.
- **Why (VERIFIED FACT):**
  - Only HTTP addons support all five project goals (`catalog`, `search`, `metadata`, `episodes`, and `streams`) in both `NuvioDesktop 0.1.45-beta` and `NuvioMobile 1.1.0-beta.12`.
  - HTTP addons work across **all** builds, including PlayStore and AppStore builds where `AppFeaturePolicy.pluginsEnabled` is `false`.
  - HTTP addons allow custom `idPrefixes` (e.g., `lw:`), removing the TMDB-ID coupling that breaks local JS plugins for niche adult anime.
  - Server-side execution enables safe per-provider HTTP timeouts, cookie/CSRF session handling (if permitted), circuit breakers, response caching, strict content filtering, and optional stream proxying when players cannot send required headers.
- **Fallback (not recommended as primary):** A local QuickJS plugin (`getStreams(tmdbId, mediaType, season, episode)`) can only return streams, is disabled on store builds, and lacks catalog/episode discovery.

---

## 2. Module Responsibilities

Aligned with the existing repository layout (no structural changes required):

```text
nuvio-lustwave/
├── src/
│   ├── catalog/     # Manifest catalog definitions, pagination (page size 100), genre & home rows
│   ├── search/      # Cross-provider search fan-out, query normalization, ranking, deduplication
│   ├── metadata/    # Series detail aggregation, normalized metadata, poster/background/genres
│   ├── episodes/    # Episode list normalization, ordering, mapping to internal episode IDs
│   ├── streams/     # Stream resolution, quality/container sorting, subtitle & proxyHeaders formatting
│   ├── providers/   # Clean-room provider adapter interface + registry + individual adapters
│   └── utils/       # HTTP client (timeouts, retries, circuit breaker), URL/ID codecs, content-safety filter, cache, logger
├── tests/           # Unit & contract tests using recorded fixtures (no live scraping in CI)
├── docs/            # Audit & architecture documentation
└── reference/       # Git-ignored local archives and reference materials
```

An HTTP entrypoint (e.g., `src/index.ts` or `src/server.ts`, added only once implementation is approved) will expose the Nuvio/Stremio addon routes over HTTP(S).

---

## 3. Data Flow

1. **Registration:** User installs `https://<host>/manifest.json` (or `http://<lan-ip>:<port>/manifest.json` locally) in Nuvio Desktop/Mobile.
2. **Home / Catalog:** Nuvio requests `GET /catalog/{type}/{catalogId}.json` (optionally with `/skip={n}.json` or `/genre={g}.json`).
   - `catalog/` queries enabled providers via `providers/`, applies content-safety filtering, deduplicates by normalized key, caches results, and returns `{ metas: [...] }`.
3. **Search:** Nuvio requests `GET /catalog/{type}/{catalogId}/search={query}.json`.
   - `search/` fans out with bounded timeouts and a short grace window, filters results, merges mirrors, scores relevance, and returns `{ metas: [...] }`.
4. **Metadata & Episodes:** Nuvio requests `GET /meta/{type}/{lwId}.json`.
   - `metadata/` and `episodes/` resolve series details and sorted episode lists, returning `{ meta: { id, type, name, ..., videos: [...] } }`.
5. **Streams:** Nuvio requests `GET /stream/{type}/{lwEpisodeId}.json`.
   - `streams/` resolves playable streams from matching provider mirrors, attaches subtitles and `behaviorHints.proxyHeaders` where needed (which automatically marks `notWebReady: true` in Nuvio's `StreamParser.kt`), and returns `{ streams: [...] }`.
6. **Optional Stream Proxy:** If a client player cannot send required `Referer`/`Origin`/`Cookie` headers or fails CORS/range checks, an optional server route (`/proxy/...`) forwards the stream with allowed headers (strictly host-allowlisted to prevent open-proxy SSRF).

---

## 4. Provider Abstraction

Each provider is implemented as an isolated, clean-room adapter conforming to a single interface (defined in design, not yet implemented):

- **Identity:** `id`, `name`, `baseUrl`, `capabilities` (`catalog`, `search`, `detail`, `streams`), `requiresProxy`, `enabledByDefault`.
- **Operations:**
  - `getCatalog({ page, genre, signal })` → normalized summary items + pagination indicator.
  - `search({ query, page, signal })` → normalized summary items.
  - `getDetail({ ref, signal })` → normalized metadata + ordered episode references.
  - `getStreams({ episodeRef, signal })` → normalized stream candidates (`url`, `quality`, `container`, `headers`, `subtitles`).
- **Isolation rules:**
  - One failing or slow provider never crashes or blocks the whole response.
  - Providers return **normalized internal models**, never Nuvio/Stremio JSON directly.
  - All outbound requests pass through the shared HTTP utility (`utils/`).
  - No provider may bypass DRM, authentication, paywalls, or anti-bot gates.

---

## 5. Catalog and Search Design

- **VERIFIED FACT:** Nuvio's `CatalogData.kt` uses `CATALOG_PAGE_SIZE = 100` and supports `genre`, `search`, and `skip` extras. `HomeCatalogParser.kt` requires `id`, `type`, and `name` on each item.
- **Design (INFERENCE):**
  - Declare `idPrefixes: ["lw:"]`, `types: ["series"]` (or `["anime"]` — verify Nuvio UI display label before finalizing), and `behaviorHints: { adult: true, configurable: false, p2p: false }` in `manifest.json`.
  - Expose at least one merged catalog (`lw-latest`) supporting `search`, `skip`, and optional `genre` extras; optionally expose per-source catalogs only after stability is proven.
  - **Opaque stable IDs:** Encode canonical series keys as `lw:{slug}` (backed by short-lived in-memory/KV ref maps) rather than embedding raw upstream URLs inside URL path segments.
  - **Content-safety gate:** Run a mandatory allowlist/blocklist filter in `utils/` before returning any item in catalog, search, or metadata responses. Exclude minors and age-ambiguous sexual content unconditionally.

---

## 6. Metadata and Episode Handling

- **VERIFIED FACT:** `MetaDetailsParser.kt` requires `meta.{id,type,name}` and per-video `{id, title|name}` with optional `season`, `episode`, `released`, `thumbnail`, `overview`, `runtime`, `rating`, `streams`.
- **Design (INFERENCE):**
  - Map single-series episodic entries to `season: 1` with numeric `episode` ordering (`1, 2, ...`), or integer-safe fallback for special/OVA numbering.
  - Format episode IDs deterministically as `lw:{slug}:1:{ep}` (compatible with `buildAddonResourceUrl` path encoding in `AddonTransportUrls.kt`).
  - Merge metadata across mirrors conservatively: prefer longest non-empty synopsis, first valid poster/background, union of deduplicated allowed genres.
  - Cache merged details briefly (e.g., 5–15 min TTL) to avoid redundant upstream fetches when users navigate back/forth.

---

## 7. Stream Resolution

- **VERIFIED FACT:** `StreamParser.kt` parses `url`, `name`, `title`, `description`, `subtitles[]` (`url`, `lang`/`language`, `label`/`name`), and `behaviorHints` (`proxyHeaders: { request, response }`, `notWebReady`, `bingeGroup`, `videoSize`, `filename`). Setting `proxyHeaders` automatically sets `notWebReady = true`.
- **Design (INFERENCE):**
  - Rank streams by reliability and player compatibility first: HLS (`m3u8`) and MP4 ahead of AV1 DASH (`mpd`) until DASH playback is verified on both Desktop and Mobile.
  - Return accurate labels including provider alias, resolution, container, and whether proxied.
  - Emit `behaviorHints.proxyHeaders.request` for direct streams needing `Referer`/`Origin`/`User-Agent`.
  - Use an optional **allowlisted** proxy route only for streams that require cookies/stateful headers or fail direct playback — **never** expose an unrestricted open proxy.
  - Validate subtitle format compatibility (`.vtt`/`.srt` preferred over `.ass` where mobile players have partial styling support).

---

## 8. Error Handling, Timeouts, and Resilience

- **VERIFIED FACT:** Nuvio's `OkHttpClient` uses a **60s** timeout on both Desktop and Android addons.
- **Design (INFERENCE):** Keep addon server response latency well below 60s:
  - Per-request HTTP timeout: `8–12s` (shortened to `4s` for optional HEAD probes).
  - Global fan-out budget: `10–15s` with partial-result settlement (return healthy providers immediately when the budget expires).
  - Per-provider circuit breaker: open after consecutive failures (e.g., 2–3 failures or HTTP 5xx/429/403), cool down with backoff (e.g., 30–60s), and skip while open.
  - Never retry HTTP 401/403/451/anti-bot challenges; fail cleanly and log structured errors without leaking cookies, tokens, or credentials.

---

## 9. Configuration and Deployment

- **Configuration via `.env` (never committed):**
  - `PORT`, `HOST`, `BASE_URL` (public or LAN URL for generating proxy links if enabled)
  - `ENABLED_PROVIDERS` (comma-separated allowlist)
  - `ENABLE_PROXY` (`false` by default for safety)
  - `REQUEST_TIMEOUT_MS`, `FANOUT_BUDGET_MS`, `CACHE_TTL_MS`
  - `LOG_LEVEL`
- **Deployment options:**
  1. **Local dev / LAN testing:** Node.js server reachable at `http://<lan-ip>:<port>/manifest.json` (Nuvio Desktop on same host can use `http://127.0.0.1:<port>/manifest.json`).
  2. **Self-hosted container (recommended):** Docker / Docker Compose on a private VPS or home server behind HTTPS reverse proxy.
  3. **Cloud PaaS:** Any Node.js host — note that datacenter IPs are more likely to be rate-limited or blocked by upstream sites (**UNKNOWN / NOT VERIFIED** per provider).
- **Security hardening:** Rate limiting, strict host allowlist if `/proxy` is enabled (blocking RFC-1918/loopback targets to prevent SSRF), minimal CORS headers, no credential logging.

---

## 10. Desktop / Mobile Compatibility

| Aspect | Nuvio Desktop `0.1.45-beta` | Nuvio Mobile `1.1.0-beta.12` | Audit Status |
| :--- | :--- | :--- | :--- |
| HTTP Addon manifest/catalog/search/meta/stream | Supported | Supported (all flavors) | **VERIFIED FACT** |
| Local JS Plugin (`quickjs-kt`) | Enabled (`AppFeaturePolicy.desktop.kt`) | Enabled on Full; **disabled** on PlayStore/AppStore | **VERIFIED FACT** |
| HTTP `CookieJar` on client | None | None | **VERIFIED FACT** |
| Redirect following (`OkHttpClient`) | `true` (HTTP & HTTPS) | `true` (HTTP & HTTPS) | **VERIFIED FACT** |
| `proxyHeaders.request` in player | Passed to `libmpv` (sanitized) | Passed via `PlayerPlaybackNetworking` (Android) | **VERIFIED FACT** |
| AV1 DASH (`manifest.mpd`) playback | Depends on bundled `libmpv` / decoder | Depends on ExoPlayer / device AV1 support | **UNKNOWN / NOT VERIFIED** |
| `.ass` external subtitle rendering | Depends on `libmpv` (`libass`) | Depends on player engine / Enhanced fork | **UNKNOWN / NOT VERIFIED** |
| `behaviorHints.adult` UI gating | Parsed into model | Parsed into model | **UNKNOWN / NOT VERIFIED** |
| "Enhanced" fork differences | N/A | Upstream verified; fork diffs unverified | **UNKNOWN / NOT VERIFIED** |

---

## 11. Testing Strategy

1. **Unit tests (offline, deterministic):**
   - Title normalization, episode number extraction, deduplication, and mirror merging.
   - Content-safety allowlist/blocklist enforcement (must reject prohibited/ambiguous items).
   - Circuit breaker state transitions, timeouts, and partial settlement.
   - ID encoding/decoding and URL safety (no SSRF or path traversal).
2. **Adapter contract tests (offline, recorded fixtures):**
   - Mocked HTTP responses verifying each provider adapter produces valid internal models and fails gracefully on HTTP errors, malformed HTML/JSON, and missing fields.
   - No live adult-site requests in automated CI.
3. **Protocol contract tests (against Nuvio parsers' verified schemas):**
   - Validate JSON responses for `manifest.json`, `/catalog/...`, `/meta/...`, and `/stream/...` against the exact required fields observed in `AddonManifestParser.kt`, `HomeCatalogParser.kt`, `MetaDetailsParser.kt`, and `StreamParser.kt`.
4. **Manual smoke matrix (post-implementation, opt-in):**
   - Install locally in **Nuvio Desktop `0.1.45-beta`** and **Nuvio Mobile Enhanced `1.1.0-beta.12`**.
   - Test catalog load, pagination, search, metadata/episodes, direct MP4, HLS (`m3u8`), DASH (`mpd`), `.vtt`/`.ass` subtitles, and `proxyHeaders` forwarding.
