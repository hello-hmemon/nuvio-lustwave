# Architecture — Nuvio LustWave

> **Status:** M3 complete (2026-12-29) — **M1 HTTP addon server skeleton, M2 stable `lw:v1` ID codec + `node:sqlite` persistence foundation, and M3 fail-closed Content Safety Gate (text normalizer, versioned blocklists, multi-signal classifier, additive `v2` manual denylist + append-only audit trail, and five-boundary enforcers) are implemented and verified.** **M4+ functionality (mock/fixture provider & app smoke, real provider adapters, and optional proxy) remains unimplemented.**
>
> **Status labels used throughout this document:**
> - **VERIFIED** — Directly confirmed from local files, official Nuvio release source code, or repository metadata.
> - **PLANNED** — Approved architectural or design requirement not yet implemented.
> - **UNKNOWN** — Not yet empirically tested, live-verified, or source-confirmed.
> - **BLOCKED** — Cannot proceed until an explicit legal, safety, technical, or approval gate is resolved.

---

## 1. Confirmed Architecture Direction

- **Primary architecture (`PLANNED`, backed by `VERIFIED` platform constraints):**
  - **Runtime:** Node.js + TypeScript
  - **Protocol:** Stremio-compatible HTTP Addon Server
  - **Identifiers:** Custom versioned `lw:` ID namespace (not coupled to TMDB/IMDb IDs)
  - **Providers:** Independent, isolated, clean-room provider adapters
  - **Targets:** `NuvioDesktop 0.1.45-beta` and `NuvioMobile 1.1.0-beta.12` (including PlayStore/AppStore builds)
- **Required addon surface (`PLANNED`):**
  1. **Manifest** (`GET /manifest.json`)
  2. **Catalog** (`GET /catalog/{type}/{catalogId}.json`, pagination/genre extras)
  3. **Search** (`GET /catalog/{type}/{catalogId}/search={query}.json`)
  4. **Metadata** (`GET /meta/{type}/{id}.json`)
  5. **Episodes** (`meta.videos[]` within metadata responses)
  6. **Streams** (`GET /stream/{type}/{id}.json`)
  - **Operational health endpoint (`VERIFIED`, implemented in M1):** `GET /health` returning `{ status: "ok", version, uptimeSeconds }` (non-Stremio operational endpoint).
- **Explicitly rejected as primary architecture (`VERIFIED`):** Nuvio Local JS Plugins (`features/plugins` / QuickJS). They expose only `getStreams(tmdbId, mediaType, season, episode)`, provide no catalog/search/metadata/episode hooks, and are disabled (`pluginsEnabled = false`) on PlayStore and AppStore builds.
- **Note on "Nuvio Mobile Enhanced 1.1.0 beta 12" (`UNKNOWN`):** Official upstream `NuvioMedia/NuvioMobile@1.1.0-beta.12` was verified; any fork-specific modifications beyond upstream remain unverified.

---

## 2. Licensing & Clean-Room Development Policy

- **Reference license status (`VERIFIED` / `BLOCKED` for code reuse):**
  - `definatelynagato/LustWave` — no license file (`license: null`).
  - `definatelynagato/LustWave-Sources` — no license file (`license: null`).
  - `definatelynagato/Unified-Provider` — no license file (`license: null`).
  - `reference/hentai scraping.zip` — no license file inside the archive.
- **Mandatory clean-room rules (`PLANNED`):**
  1. Do **not** copy or adapt implementation code from any unlicensed reference repository or archive.
  2. Do **not** copy substantial code fragments, regex bundles, or obfuscated endpoint vaults.
  3. Use reference materials **only** to understand high-level documented behavior and interface expectations.
  4. Write all server, adapter, utility, and test code independently from scratch.
  5. Keep `reference/` strictly excluded from Git (`.gitignore`) and separated from `src/` and `tests/`.
  6. Do **not** treat any upstream provider as legally or technically approved without documented evidence and review.
- **Ecosystem references (`VERIFIED`):**
  - `NuvioMedia/NuvioDesktop` and `NuvioMedia/NuvioMobile`: GPL-3.0 (inspected solely for protocol compatibility; no Nuvio source copied into this project).
  - `tapframe/NuvioStreamsAddon`: MIT (general reference for Stremio-protocol Node.js HTTP addon deployment structure).

---

## 3. Module Responsibilities

Aligned with the existing workspace layout (`VERIFIED`):

```text
nuvio-lustwave/
├── src/
│   ├── catalog/     # Manifest catalog definitions, pagination (page size 100), genre & home rows
│   ├── search/      # Cross-provider search fan-out, normalization, ranking, deduplication
│   ├── metadata/    # Metadata aggregation, normalized series details, safe image/text fields
│   ├── episodes/    # Episode normalization, deterministic ordering, episode ID mapping
│   ├── streams/     # Stream resolution, compatibility-first sorting, subtitles, optional proxy hints
│   ├── providers/   # Clean-room adapter contract, provider registry, individually gated adapters
│   ├── db/          # node:sqlite DatabaseSync lifecycle, schema migrations, ID mapping repository
│   └── utils/       # Safe HTTP client, circuit breaker, stable ID codec, persistence interface,
│                    # content-safety classifier/gate, proxy SSRF validator, cache, structured logger
├── tests/           # Offline unit, safety, ID, SSRF, and protocol contract tests (fixture-based)
├── docs/            # Feasibility audit & architecture specification
└── reference/       # Git-ignored local reference materials (never imported by src/ or tests/)
```

> **Note (`VERIFIED` / `PLANNED`):** Minimal TypeScript project foundation (`tsconfig.json`, `package.json` metadata/scripts, `.env.example`, `data/` ignore rule) was established in M0. The M1 HTTP addon server skeleton (`src/index.ts`, `src/server.ts`, `src/router.ts`), config validation, structured logging with redaction, graceful keep-alive shutdown, `lw:` syntax boundary, empty provider registry, fail-closed safety stub, and route handlers (`/manifest.json`, `/health`, `/catalog`, `/meta`, `/stream`) are **implemented and verified in M1**. The M2 stable `lw:v1` ID codec (`src/utils/id-codec.ts`), `node:sqlite` database lifecycle & migration runner (`src/db/database.ts`, `src/db/migrations.ts`), and parameterized `id_mappings` repository with collision refusal (`src/db/id-mapping-repository.ts`) are **implemented and verified in M2**. Full content-safety classifier/blocklists, mock/fixture provider, real provider adapters, and optional proxy remain deferred to **M3+ (`PLANNED`)**.

---

## 4. Data Flow

1. **Installation:** User registers `https://<host>/manifest.json` (or `http://127.0.0.1:<port>/manifest.json` / LAN URL for local testing) in Nuvio Desktop or Mobile.
2. **Catalog:** `GET /catalog/{type}/{catalogId}.json` (optional `/skip={n}.json` or `/genre={g}.json`).
   - Calls enabled providers with bounded timeouts → normalizes items → runs **mandatory Content Safety Gate** → assigns/resolves deterministic `lw:` IDs → deduplicates → caches → returns `{ metas: [...] }`.
3. **Search:** `GET /catalog/{type}/{catalogId}/search={query}.json`.
   - Fans out across enabled providers within fan-out budget → normalizes → runs **mandatory Content Safety Gate** → maps deterministic `lw:` IDs → ranks and deduplicates → returns `{ metas: [...] }`.
4. **Metadata & Episodes:** `GET /meta/{type}/{id}.json`.
   - Validates `lw:` ID syntax and version → resolves provider mapping (reconstructible or persisted) → fetches detail & episodes → runs **mandatory Content Safety Gate** on series metadata **and** every episode entry → returns `{ meta: { id, type, name, ..., videos: [...] } }`.
5. **Streams:** `GET /stream/{type}/{episodeId}.json`.
   - Validates `lw:` episode ID → resolves parent series & episode safety status (**re-checks safety gate; rejects if unverified/blocked**) → resolves stream candidates → ranks by player compatibility → returns `{ streams: [...] }` (with `subtitles` and `behaviorHints.proxyHeaders` when appropriate).
6. **Optional Proxy (disabled by default):** Only active if explicitly enabled via configuration and only for pre-approved provider origins passing every SSRF guard in Section 7.

---

## 5. Content Safety Design (`PLANNED` — Fail-Closed)

> **Policy:** Only clearly adult-oriented content may be exposed. Minors and age-ambiguous sexual content are strictly excluded. **No classification or scraping code is implemented in this phase.**

### 5.1 Multi-Signal Classification Policy

Do **not** rely solely on filename matching or a naive keyword list. Every item must pass a structured multi-signal evaluation producing one of three states:

- **`ALLOW`** — Positively verified as clearly adult-oriented with zero disqualifying signals.
- **`REJECT`** — Any disqualifying signal present (immediate hard block).
- **`UNKNOWN`** — Insufficient metadata, missing rating/genre/description signals, conflicting signals, or unparseable tags.

**Fail-closed rule:** Both **`REJECT`** and **`UNKNOWN`** are excluded. If classification is uncertain, **reject the item**.

Evaluation signals required for `ALLOW` (combined, not single-signal):
1. **Explicit provider/source classification** (adult-designated catalog section, explicit age-rating or adult classification metadata where provided by the source).
2. **Structured taxonomy signals** (normalized genres, categories, and tags checked against explicit blocklists for minor-related and age-ambiguous terms **and** synonyms/obfuscations/romanizations, plus review of character/setting metadata).
3. **Title, synopsis, and episode-level metadata** (checked independently across primary title, alternate titles, synopsis, and individual episode titles/descriptions — not just series titles).
4. **Source trust posture** (providers with missing/unstructured metadata or poor tagging hygiene default to higher rejection thresholds or remain disabled).
5. **Manual/override denylist** (persistent local blocklist keyed by canonical `lw:` series ID and provider key, taking precedence over automated signals).

### 5.2 Mandatory Enforcement Points

The Content Safety Gate runs **before** any response is serialized at **every** resource boundary:

| Boundary | Enforcement |
| :--- | :--- |
| **Catalog** | Filter out `REJECT` and `UNKNOWN` items before pagination/return. |
| **Search** | Filter out `REJECT` and `UNKNOWN` items; optionally reject prohibited search queries before fanning out to providers. |
| **Metadata** | Re-evaluate series metadata; return empty/404 if `REJECT` or `UNKNOWN`. |
| **Episodes** | Evaluate every episode entry independently; omit blocked/uncertain episodes and exclude the series if none remain safe or if series-level check fails. |
| **Streams** | Verify parent series and episode safety decision (re-check or validated persisted verdict) before calling provider stream resolvers; return `{ streams: [] }` if not `ALLOW`. |

---

## 6. Stable ID and Persistence Strategy (`PLANNED`)

IDs **must** remain deterministic and stable across server restarts and **must not** rely on volatile in-memory maps.

### 6.1 ID Format & Versioning

Use a structured, versioned, URL-safe format under the `lw:` prefix:

- **Series ID:**
  ```text
  lw:v1:{providerCode}:{contentKey}
  ```
  Example shape (illustrative only): `lw:v1:hv:s_9f86d081884c7d65`
- **Episode ID:**
  ```text
  lw:v1:{providerCode}:{contentKey}:s{season}:e{episode}
  ```
  Example shape (illustrative only): `lw:v1:hv:s_9f86d081884c7d65:s1:e1`

Where:
- `lw` — Addon namespace declared in `manifest.json` (`idPrefixes: ["lw:"]`).
- `v1` — Schema version tag. Future breaking changes to ID derivation increment to `v2`, allowing dual-read migration without silently invalidating bookmarked/library items.
- `{providerCode}` — Short, stable ASCII identifier assigned to each approved provider adapter (lowercase `[a-z0-9]`).
- `{contentKey}` — Deterministic identifier derived from the provider's canonical native content ID (e.g., slug or numeric ID), encoded without raw URLs:
  - If the native key is already short, ASCII-safe, and free of sensitive data/paths, sanitize or hash it.
  - Otherwise derive a truncated cryptographic digest (e.g., SHA-256 hex prefix of `"{providerCode}\0{canonicalNativeId}"`, ≥16 hex chars / 64+ bits, configurable up to 24–32 hex chars if corpus size warrants).
- **Episode relationship:** Episode IDs strictly embed their parent series prefix (`lw:v1:{providerCode}:{contentKey}`) plus integer `s{season}:e{episode}` (with specials/OVAs mapped deterministically, e.g., `s0:e{n}` or documented numbering).

### 6.2 Security & Privacy Rules for IDs

- **Never** embed raw upstream URLs, hostnames, query tokens, session IDs, cookies, or credentials inside `lw:` IDs.
- Validate IDs strictly against an anchored regex before lookup or decoding; reject malformed IDs, path-traversal tokens, or unknown versions with HTTP 400/404.
- All IDs must survive `encodeAddonPathSegment()` in Nuvio's `AddonTransportUrls.kt` (`VERIFIED`: safe characters are `a-z`, `A-Z`, `0-9`, `-`, `_`, `.`, `~`; `:` is percent-encoded cleanly).

### 6.3 Persistence & Reconstruction

Two cases exist depending on whether a provider's upstream identifier can be reconstructed from `{contentKey}`:

1. **Reconstructible providers (preferred):** Provider API exposes a stable, immutable native ID (e.g., integer ID or stable slug). If hashed, or if a provider requires an opaque path/slug lookup, store the forward mapping in persistent storage.
2. **Non-reconstructible providers (hash/merged/multi-mirror IDs):**
   - **Locked M0 persistence decision (`VERIFIED`, implemented in M2):**
     - **Engine:** SQLite via Node.js built-in **`node:sqlite`** API (using **`DatabaseSync`**).
     - **Database location:** `${DATA_DIR}/app.db` (excluded from Git via `data/` in `.gitignore`; directory created lazily only when `openDatabase()` runs).
     - **Dependencies:** **No** `better-sqlite3`, ORM, or other external database dependency.
     - **Compatibility caveat (`VERIFIED`):** `node:sqlite` is currently **Stability 1.2 (Release Candidate)** and requires a compatible Node.js runtime (`>=22.13.0` for unflagged usage on 22.x; `>=23.4.0` on 23.x; verified available unflagged locally on Node `v26.13.1`, SQLite `3.54.1`).
     - **Implemented schema (`VERIFIED` in M2, migration `001_initial_id_mappings`):**
       - `schema_migrations` (`version`, `name`, `applied_at`) — ordered, transactional, refuses downgrade if DB version > supported.
       - `id_mappings`:
         - `id` (primary key, `lw:v1:...`)
         - `provider_code`
         - `native_key` (canonical provider identifier — URLs/query strings/fragments/control chars rejected)
         - `schema_version` (`'v1'`)
         - `safety_status` (`CHECK (safety_status IN ('ALLOW', 'REJECT', 'UNKNOWN'))`, defaults to `'UNKNOWN'`) + `safety_evaluated_at`
         - `created_at` / `updated_at`
       - Unique index `idx_id_mappings_provider_native (provider_code, native_key)` and lookup index `idx_id_mappings_provider_version (provider_code, schema_version)`.
   - Must support atomic writes, restart survival, and optional backup/export.
   - Multi-mirror merged IDs (if introduced later in Stage 3) must use a persistent mapping table linking canonical `lw:v1:m:{mergeKey}` → constituent provider mappings, rather than ephemeral in-memory caches.

### 6.4 Collision Handling

- Normalize `(providerCode, canonicalNativeId)` before hashing or lookup (lowercase provider code, trim whitespace, canonicalize trailing slashes/encoding).
- Before inserting a new mapping in persistent storage, verify whether `id` already exists:
  - If `native_key` matches → idempotent reuse.
  - If `native_key` differs → hash collision detected: log an error, refuse silent overwrite, and extend the digest / record a deterministic disambiguation suffix (e.g., persisted collision sequence or full SHA-256 key migration under next ID version).
- `registerExplicitMapping` trust boundary (`src/db/id-mapping-repository.ts`): `providerCode` and `nativeKey` are normalized/canonicalized (`normalizeProviderCode`, `normalizeNativeKey`) before the expected series ID is derived with `buildSeriesId`; the caller-supplied series ID must exactly match that derived ID — it is parsed/validated but never silently rewritten or normalized. Mismatched ID/nativeKey pairs are rejected with `ValidationError` before any database lookup or write; the supplied series ID itself is never silently rewritten, normalized, or repurposed. Provider code must match the ID prefix. Provider-native key canonicalization rules apply: trailing slashes are collapsed and whitespace trimmed before the derived ID is compared. Existing valid mappings are preserved; idempotent reuse and collision refusal (`IdCollisionError` for hash collision and duplicate native key) are unchanged. These rules cover in-band operations only; a privileged owner of the SQLite database file (`${DATA_DIR}/app.db`) can still mutate rows out-of-band, so the audit trail below should not be treated as tamper-proof against such direct file access.
- SQLite audit triggers (`trg_safety_denylist_audit_no_update`, `trg_safety_denylist_audit_no_delete` in migration `002_safety_denylist`) abort UPDATE/DELETE on `safety_denylist_audit`, and `denylist_id REFERENCES safety_denylist(id) ON DELETE RESTRICT` prevents audit orphanage. These triggers protect ordinary application operations from silent audit corruption; they do not protect against a privileged database-file owner editing `app.db` directly with an external SQLite tool.
- Provider-native identity limitations: the `(providerCode, nativeKey)` association is trustworthy only as far as the provider adapter attests to it. When a persisted `(providerCode, nativeKey)` mapping exists, the classifier uses the authoritative persisted mapping for identity and denylist lookups. When no mapping exists, caller-supplied provider/native identity is checked against the parsed and derived ID identity, and any mismatch fails closed as `UNKNOWN` (not `ValidationError` — `ValidationError` applies to `registerExplicitMapping` validation, not classifier signal evaluation). A spoofed `source.providerCode` / `source.nativeKey` cannot bypass a provider-native denylist entry: caller-supplied source fields are still checked as additional denylist pairs alongside the persisted mapping (see `src/db/id-mapping-repository.ts`, `src/safety/classifier.ts`). `nativeKey` still cannot carry URLs, query strings, fragments, or control characters; providers whose upstream identifiers contain such material must hash/sanitize them before registration.
- Using ≥24 hex chars (96 bits) or safe sanitized native keys makes accidental collisions negligible while keeping URLs compact.

---

## 7. Proxy Security Design (`PLANNED` — Disabled by Default)

- **Default state:** `ENABLE_PROXY=false`. When disabled, the proxy route **must not be registered** (returns 404).
- **No arbitrary URL proxying:** The proxy **must never** accept an unvalidated target URL from a client request. Every proxied target must either:
  1. Be looked up server-side from an opaque, short-lived, signed/HMAC-verified token tied to a resolved stream record, **and**
  2. Pass every SSRF guard below **on every request and every redirect hop**.

### 7.1 Mandatory SSRF Protections

| Control | Requirement |
| :--- | :--- |
| **Host allowlisting** | Explicit per-provider hostname allowlist (exact match or strictly anchored subdomain match). Reject any unlisted host. |
| **HTTPS-only policy** | Require `https://` for upstream fetches by default. Permit `http://` only via explicit per-host exception documented and approved in config (never implicit). |
| **IP range rejection** | Reject private, loopback, link-local, multicast, unspecified, carrier-grade NAT, and cloud metadata IPs — covering **IPv4** (`0.0.0.0/8`, `10.0.0.0/8`, `100.64.0.0/10`, `127.0.0.0/8`, `169.254.0.0/16`, `172.16.0.0/12`, `192.168.0.0/16`, `224.0.0.0/4`, `240.0.0.0/4`) and **IPv6** (`::`, `::1`, `fc00::/7`, `fe80::/10`, `ff00::/8`, IPv4-mapped `::ffff:0:0/96` unwrapped and re-checked). |
| **DNS resolution validation** | Resolve target hostname **before** connecting; validate **every** returned A/AAAA record against the IP rejection list. Pin/connect to the validated IP (with proper TLS SNI / `Host` header) to defeat DNS rebinding (TOCTOU). |
| **Redirect handling** | Disable automatic redirect following. Enforce a strict max redirect hop limit (e.g., 3–5 hops). |
| **Post-redirect revalidation** | On every `3xx` response, parse `Location`, resolve relative URLs safely, and **re-run the full scheme, allowlist, DNS resolution, and IP rejection pipeline** before following the next hop. Strip sensitive headers (`Cookie`, `Authorization`) across cross-origin redirects. |
| **Timeouts** | Strict connection timeout (e.g., 5s), first-byte/header timeout (e.g., 10s), and idle read/total request timeout (e.g., 30s per segment or bounded stream duration). |
| **Response size limits** | Enforce hard byte caps (e.g., small cap such as 2–5 MiB for playlists/subtitles; configurable ceiling + streaming backpressure for video segments without buffering entire files in memory). |
| **Content-type allowlist** | Restrict proxied responses to expected media/subtitle MIME types (e.g., `application/vnd.apple.mpegurl`, `application/x-mpegurl`, `application/dash+xml`, `video/mp4`, `video/webm`, `video/mp2t`, `audio/*`, `text/vtt`, `text/plain` only for validated `.srt`/`.ass` paths). Reject `text/html`, `application/javascript`, `image/svg+xml`, etc. |
| **Header hygiene** | Forward only explicitly allowlisted request/response headers (e.g., `Range`, `Content-Range`, `Content-Type`, `Content-Length`, `Accept-Ranges`). Never leak server environment variables, internal errors, or `Set-Cookie` to clients. |
| **Abuse protection** | Require rate limiting and short-lived HMAC-signed proxy tokens so third parties cannot abuse the server as an open relay. |

> **Status:** Proxy design is `PLANNED`. Do **not** implement the proxy until a specific approved provider empirically requires it and the SSRF controls above have passing unit tests.

---

## 8. Provider Integration Strategy (`PLANNED` — Staged)

Do **not** implement all eight providers up front. Progress strictly in reviewed stages:

### Stage 1 — Core Server & Protocol Skeleton (`PLANNED`)
- Implement Node.js + TypeScript Stremio-compatible HTTP addon server exposing `/manifest.json`, `/catalog`, `/meta`, and `/stream`.
- Implement versioned `lw:` ID codec, persistent mapping interface (with in-memory stub for unit tests + SQLite/file adapter design), and fail-closed Content Safety Gate interface.
- Provide a **mock/fixture provider** (clearly non-production, synthetic test data) with zero live network access.
- Write offline unit & contract tests validating every JSON schema against Nuvio's verified parsers (`AddonManifestParser.kt`, `HomeCatalogParser.kt`, `MetaDetailsParser.kt`, `StreamParser.kt`).
- Verify installation and API round-trips in `NuvioDesktop 0.1.45-beta` and `NuvioMobile 1.1.0-beta.12`.

### Stage 2 — Single-Provider Independent Evaluation (`PLANNED`, currently `UNKNOWN` / pending review)
- Evaluate **one** provider independently before writing any integration code.
- **Candidate for first evaluation:** **Hentaverse** (identified in Phase 2 static audit as using a JSON REST API rather than HTML scraping).
- **Mandatory pre-integration checks (do NOT assume accessible or permitted):**
  1. Verify live availability and response shape.
  2. Review applicable terms of service, access rules, robots/rate limits, and legal constraints.
  3. Confirm no DRM, paywall, login gate, or anti-bot challenge is being bypassed.
  4. Verify whether metadata supports reliable adult-only classification (fail-closed policy).
  5. Test clean-room adapter with recorded fixtures first, then opt-in smoke playback.

### Stage 3 — Incremental Provider Additions (`PLANNED`, gated per provider)
- Evaluate and add remaining providers **one at a time**, only after separate review of licensing/access rules, safety-signal quality, stability, and whether proxying is required.
- Stateful cookie/CSRF providers (e.g., HStream) remain **deferred** until simpler providers and playback compatibility are proven.

---

## 9. Playback Compatibility Test Matrix

> **Rule:** Do **not** claim playback compatibility until empirically tested on real target builds. Every row below is currently **`UNKNOWN`** pending Stage 1/Stage 2 testing.

| Test Category | Desktop (`NuvioDesktop 0.1.45-beta` / `libmpv`) | Mobile (`NuvioMobile 1.1.0-beta.12` / ExoPlayer or `mpv`) | Notes / What to Verify |
| :--- | :---: | :---: | :--- |
| **HLS (`.m3u8`)** | `UNKNOWN` | `UNKNOWN` | Adaptive bitrate switch, seeking, relative segment URLs, VOD end state |
| **DASH (`.mpd`)** | `UNKNOWN` | `UNKNOWN` | Manifest parsing, audio/video muxing, seeking, non-DRM clear streams |
| **AV1 codec** | `UNKNOWN` | `UNKNOWN` | Software vs hardware decode, frame drops, CPU/battery usage (MP4 & DASH) |
| **MP4 (progressive)** | `UNKNOWN` | `UNKNOWN` | HTTP `Range` seeking, start latency, H.264/HEVC/AV1 codecs |
| **External VTT subtitles** | `UNKNOWN` | `UNKNOWN` | Track discovery, language label, UTF-8, sync, header forwarding |
| **External ASS subtitles** | `UNKNOWN` | `UNKNOWN` | `libass` / styling parity, fonts, positioning, fallback if unsupported |
| **`Referer` & `Origin` headers** | `UNKNOWN` | `UNKNOWN` | Delivered directly via `behaviorHints.proxyHeaders.request` on media **and** subtitle requests |
| **Stream proxy headers** | `UNKNOWN` | `UNKNOWN` | Verify `notWebReady` auto-flag behavior (`VERIFIED` in `StreamParser.kt`) and header forwarding on redirects |

**Additional Desktop/Mobile verification items:**
- `VERIFIED`: Both platforms support HTTP addons, follow HTTP/HTTPS redirects on `OkHttpClient`, use 60s client timeouts, and lack a persistent `CookieJar`.
- `VERIFIED`: `StreamParser.kt` accepts `behaviorHints.proxyHeaders.{request,response}` and sets `notWebReady = true` when present.
- `VERIFIED`: `PlayerEngine.desktop.kt` passes sanitized `sourceHeaders` and subtitle headers to `libmpv`.
- `UNKNOWN`: Downstream UI behavior for `behaviorHints.adult: true`.
- `UNKNOWN`: Any fork-specific behavior in "Nuvio Mobile Enhanced 1.1.0 beta 12" vs upstream `NuvioMedia/NuvioMobile@1.1.0-beta.12`.

---

## 10. Error Handling, Timeouts, and Resilience (`PLANNED`)

- **Client timeout reference (`VERIFIED`):** Nuvio's `OkHttpClient` uses a **60s** timeout on both Desktop and Android addons.
- **Server budgets (`PLANNED`):**
  - Per-provider HTTP timeout: `8–12s` (HEAD probe if used: `4s`).
  - Fan-out budget (catalog/search/stream): `10–15s` with partial-result settlement.
  - Per-provider circuit breaker: open after 2–3 consecutive failures (HTTP 5xx, network timeout, or connection reset); exponential cooldown (e.g., 30s → 60s → 120s).
  - Do **not** retry HTTP 401/403/451/anti-bot responses; fail cleanly and never attempt bypasses.
  - Structured logging must redact URLs containing tokens, cookies, authorization headers, and credentials.

---

## 11. Configuration & Deployment (`PLANNED`)

- **Environment variables (`.env`, never committed):**
  - `PORT`, `HOST`, `BASE_URL`
  - `DATA_DIR` (persistent storage directory; SQLite database at `${DATA_DIR}/app.db` via built-in `node:sqlite` / `DatabaseSync`, Stability 1.2 RC, Node.js `>=22.13.0`; excluded from Git)
  - `ENABLED_PROVIDERS` (empty or explicit allowlist)
  - `ENABLE_PROXY` (`false` by default)
  - `PROXY_ALLOWED_HOSTS` (empty by default; explicit allowlist required if proxy enabled)
  - `PROXY_SIGNING_SECRET` (required only if proxy enabled; never committed)
  - `REQUEST_TIMEOUT_MS`, `FANOUT_BUDGET_MS`, `CACHE_TTL_MS`
  - `LOG_LEVEL`
- **Deployment targets:**
  1. Localhost / LAN Node.js server for Stage 1 verification.
  2. Self-hosted Docker container behind an HTTPS reverse proxy for ongoing personal use.
  3. Cloud PaaS (note: upstream IP blocks/rate limits from datacenter IPs are `UNKNOWN`).

---

## 12. Implementation Roadmap & Acceptance Criteria

| Milestone | Scope | Status | Acceptance Criteria |
| :--- | :--- | :--- | :--- |
| **M0: Architecture Approval & Foundation** | Review `docs/FEASIBILITY.md` and `docs/ARCHITECTURE.md`; lock all M0 decisions; establish minimal Node.js/TypeScript foundation | `VERIFIED` (complete) | All criteria satisfied: (1) Stage 1 scope approved as documented; (2) fail-closed safety policy approved (`ALLOW` only; `REJECT` and `UNKNOWN` excluded); (3) persistent store locked to Node.js built-in `node:sqlite` (`DatabaseSync`) at `${DATA_DIR}/app.db` with zero external DB deps; (4) M1 boundary preserved (zero server/DB/route/provider/proxy code). |
| **M1: Server Skeleton & Protocol** | Node.js + TypeScript HTTP addon (`/manifest.json`, `/health`, `/catalog`, `/meta`, `/stream`), `.env` config, logging, graceful shutdown, clean build | `VERIFIED` (complete) | TypeScript compiles cleanly (`npm run typecheck`, `npm run build`); `npm test` passes (`38/38`); HTTP smoke passes (`/manifest.json` 200, `/health` 200, `/proxy` 404, graceful shutdown without forced close); manifest exposes `behaviorHints.adult: true` and `idPrefixes: ["lw:"]`; `/proxy` unregistered; deferred M2+ components remain absent. |
| **M2: Stable IDs & Persistence** | `lw:v1:...` codec, strict ID validator, collision checks, restart-safe persistent store (`node:sqlite` / `DatabaseSync`) | `VERIFIED` (complete) | `id-codec.ts` derives deterministic `lw:v1:{providerCode}:s_{24hex}` series IDs & `:s{season}:e{episode}` episode IDs; malformed IDs return `400 BAD_REQUEST` and unknown versions return `404 UNSUPPORTED_ID_VERSION`; collision and duplicate-native-key writes refuse overwrite with `IdCollisionError`; temp-file restart test preserves IDs identically; parameterized SQL exclusively; `npm run typecheck`, `npm run build`, and `npm test` pass (`48/48`). |
| **M3: Content Safety Gate** | Multi-signal fail-closed classifier interface + denylist + enforcement middleware at all 5 boundaries | `VERIFIED` (complete) | Tri-state `ALLOW`/`REJECT`/`UNKNOWN` classifier (`src/safety/classifier.ts`), Unicode/homoglyph/leetspeak/spacing/age normalizer (`src/safety/text-normalizer.ts`), versioned clean-room blocklists (`src/safety/blocklists.ts`), additive migration `002_safety_denylist` + append-only audit repository (`src/db/safety-denylist-repository.ts`), five-boundary enforcers (`src/safety/enforcers.ts`); `createFailClosedSafetyGate()` preserved; zero raw content/query/note/nativeKey leakage in logs; `npm run typecheck`, `npm run build`, and `npm test` pass offline (`68/68`). |
| **M4: Offline Tests & Nuvio Smoke** | Mock fixture provider; unit + protocol contract tests; install in Nuvio Desktop `0.1.45-beta` & Mobile `1.1.0-beta.12` | `PLANNED` | All offline tests pass without network access; manifest installs, catalog/search/meta/episodes/streams render properly in both apps; test playback matrix baseline recorded. |
| **M5: Stage 2 Provider Audit (Hentaverse)** | Live availability check, ToS/access review, safety-signal evaluation (no scraping bypasses) | `PLANNED` / `UNKNOWN` | Written go/no-go decision backed by evidence before any live adapter code is written. |
| **M6: Stage 2 Provider Adapter** | Clean-room adapter (if M5 passes) + fixture tests + live playback matrix update | `BLOCKED` (depends on M4 & M5) | Passes safety gate, restart-stable IDs, timeout/circuit-breaker tests, and updates Section 9 matrix with empirical Desktop/Mobile results. |
| **M7: Optional Hardened Proxy** | Implement SSRF-protected proxy **only if** an approved provider requires it | `PLANNED` (deferred) | Disabled by default; passes SSRF test suite (IPv4/IPv6 private/loopback/link-local, DNS rebinding, redirect revalidation, size cap, MIME allowlist, HMAC token). |
| **M8: Stage 3 Additional Providers** | Individual evaluation and gated integration of further providers | `BLOCKED` (depends on M6) | Each provider passes its own legal/access, safety, clean-room, and playback review. |

### M3 Closeout Notes

- **Completed in M3 (`VERIFIED`):**
  - `src/utils/safety-boundary.ts`: extended `SafetyEvaluationInput` with optional M3 signal fields and added `ContentSafetyGate` / `SafetyEvaluationResult` while preserving `SafetyGate`, `createFailClosedSafetyGate()`, and `isSafetyAllowed()` unchanged.
  - `src/safety/text-normalizer.ts`: zero-dependency Unicode NFKC/NFKD normalization, invisible/zero-width stripping, Cyrillic/Greek homoglyph folding, bounded leetspeak and separated-letter collapsing, repeat collapsing, independent numeric-age parsing (with ambiguous age range differentiation), and fail-closed malformed/oversized guards.
  - `src/safety/blocklists.ts`: clean-room versioned (`1.0.0`) structured taxonomy/text/rating rules avoiding raw substring false positives.
  - `src/safety/classifier.ts`: deterministic multi-signal `createContentSafetyGate()` with manual denylist override, persisted `REJECT` check, source trust posture (`verified_adult` alone never sufficient; `standard` requires complete metadata incl. synopsis), conflicting flag detection, fail-closed denylist DB error handling (`UNKNOWN`), and non-leaking structured logs.
  - `src/db/migrations.ts` (`002_safety_denylist`, additive `v2`) & `src/db/safety-denylist-repository.ts`: transactional manual denylist CRUD, soft-remove/restore, append-only `safety_denylist_audit` (`ON DELETE RESTRICT`), episode-to-parent-series matching, and atomic `id_mappings.safety_status` sync (`REJECT` on deny, `UNKNOWN` on remove — never `ALLOW`).
  - `src/safety/enforcers.ts` & boundary wiring (`src/catalog/index.ts`, `src/metadata/index.ts`, `src/streams/index.ts`, `src/index.ts`): reusable enforcers across all 5 boundaries (catalog, search pre-fanout + independent item filtering, metadata, episodes incl. parent check & zero-safe-episode exclusion, streams incl. parent + episode check).
- **M3 Batch 2 (route scope + normalizer performance — `VERIFIED`):**
  - Route-scope trust boundary confirmed: `/proxy` and `/proxy/*` remain unregistered in `src/router.ts`; all five handler boundaries (catalog, search pre-fanout + result filtering, metadata, episodes, streams) are exercised end-to-end through handler-level DTO tests (`tests/safety-route.test.mjs`, `tests/safety-gate.test.mjs`).
  - `bench-text-normalizer.mjs` (run with `node bench-text-normalizer.mjs`): reproducible, dependency-free benchmark using `normalizeTextForSafety()` across 8 KB ordinary text, 8 KB repeated-pattern text, 8 KB adversarial obfuscation, split-word, homoglyph, and benign-control inputs; 100 iterations each with median + max elapsed time, input length, and Node/platform environment; pathological inputs (oversized, malformed, complexity flood) verified fail-closed with bounded processing. Timings are reported as informational only, never asserted; expected outcomes for pathological and benign benchmark cases are hard assertions and exit non-zero on unexpected results.
- **M3 Final Hardening (remaining audit findings — `VERIFIED`):**
  - `registerExplicitMapping` integrity (`src/db/id-mapping-repository.ts`): the supplied series ID must exactly match `buildSeriesId()` over the canonicalized `providerCode` and `nativeKey`; mismatched ID/nativeKey pairs and wrong provider codes are rejected with `ValidationError` before any lookup or write and are never silently rewritten. Idempotent reuse of a valid triple, and `IdCollisionError` refusal for tampered rows (hash collision, duplicate native key), are unchanged (`tests/db.test.mjs`).
  - `bench-text-normalizer.mjs` outcome assertions: pathological expected outcomes (8001 chars → `oversized`, `null` → `malformed`, adversarial 8 KB → `complexity`, complexity flood → `complexity`) and benign-control successful processing are now hard assertions; any unexpected outcome exits non-zero while timing measurements remain informational only.
  - Trust-boundary scope documented in Section 6.4: `registerExplicitMapping` integrity covers in-band operations only; SQLite audit triggers protect ordinary operations, not a privileged database-file owner editing `app.db` directly.
- **Still deferred to M4+:**
  - Provider-to-enforcer integration: enforcers are wired into handlers (`src/catalog/index.ts`, `src/metadata/index.ts`, `src/streams/index.ts`, `src/episodes/index.ts`) and fully tested with handler-supplied DTOs, but no provider adapter exists yet to feed real provider data through them. Mock/fixture provider, live repository-backed `/meta` & `/stream` lookups, and Nuvio Desktop/Mobile verification remain M4; real provider adapters remain M5/M6/M8.
  - Real provider adapters (M5/M6/M8), optional SSRF-hardened proxy (M7), multi-mirror merge mapping table, and SW-01 / SW-02 path hardening.

### M2 Closeout Notes

- **Completed in M2 (`VERIFIED`):**
  - `src/utils/id-codec.ts`: deterministic `lw:v1:{providerCode}:s_{24hex}` series IDs (96-bit SHA-256 of `"{providerCode}\0{nativeKey}"`) and `:s{season}:e{episode}` episode IDs (supporting `s0:e{n}` specials); strict `parseAddonId`/`assertValidV1AddonId` returning `400 BAD_REQUEST` for malformed syntax and `404 UNSUPPORTED_ID_VERSION` for unknown versions; rejects URLs, query strings, fragments, and control chars in `nativeKey`.
  - `src/db/database.ts` & `src/db/migrations.ts`: `node:sqlite` `DatabaseSync` initialization with v22.13-compatible options (`enableForeignKeyConstraints: true`, `enableDoubleQuotedStringLiterals: false`, `allowExtension: false`), WAL/busy_timeout/foreign_keys pragmas, lazy directory creation, safe error wrapping (`DatabaseError`, non-exposed), ordered transactional migrations with rollback and newer-version refusal (`schema_migrations`, `001_initial_id_mappings`).
  - `src/db/id-mapping-repository.ts`: exclusively parameterized SQLite repository with fail-closed `safety_status` default (`UNKNOWN`), idempotent reuse, primary-key collision and duplicate-native-key refusal (`IdCollisionError` + sanitized error logging), episode-to-parent-series lookup, and `updateSafetyStatus`.
  - Lifecycle & HTTP boundary wiring: `src/metadata/index.ts` and `src/streams/index.ts` enforce `assertValidV1AddonId`; `src/utils/shutdown.ts` adds optional `onShutdown` hook with failure escalation; `src/index.ts` initializes the DB on startup and closes it on bind failure and graceful shutdown.
- **Still deferred to M3+:**
  - Full multi-signal content-safety classifier, blocklists, and manual denylist (M3).
  - Mock/fixture provider, live repository-backed `/meta` & `/stream` lookups, and Nuvio Desktop/Mobile verification (M4).
  - Real provider adapters (M5/M6/M8), optional SSRF-hardened proxy (M7), multi-mirror merge mapping table, and SW-01 / SW-02 path hardening.

### M1 Closeout Notes & Deferred Hardening Items

- **Completed in M1 (`VERIFIED`):**
  - HTTP addon server skeleton (`src/index.ts`, `src/server.ts`, `src/router.ts`) with wildcard CORS (no credentials) and security headers across 2xx/4xx/5xx responses.
  - Implemented route inventory: `GET/HEAD/OPTIONS /manifest.json`, `/health`, `/catalog/:type/:id.json`, `/catalog/:type/:id/:extraArgs.json`, `/meta/:type/:id.json`, and `/stream/:type/:id.json`. `/proxy` and `/proxy/*` remain unregistered (`404`).
  - `.env` loading and strict config validation (`src/config.ts`), structured NDJSON logging with secret/URL/header redaction (`src/utils/logger.ts`), error normalization (`src/utils/errors.ts`), HTTP/1.1 keep-alive graceful shutdown with exit-code escalation (`src/utils/shutdown.ts`), bind-failure listener cleanup (`bindServer`), minimal `lw:` ID syntax boundary (`src/utils/id-boundary.ts`), empty provider registry stub (`src/providers/index.ts`), and fail-closed `SafetyGate` stub returning `UNKNOWN` (`src/utils/safety-boundary.ts`).
- **Provisional M1 behavior (to be re-verified in M4):**
  - `GET /meta/:type/:id.json` returns HTTP `404` (`NOT_FOUND` JSON error envelope) for syntactically valid `lw:` IDs that are missing or not `ALLOW`ed in M1 (`src/metadata/index.ts`). Re-verify expected Nuvio client behavior in M4.
- **Not implemented in M1 (deferred to M2+):**
  - SQLite persistence (`node:sqlite` / `DatabaseSync`), `lw:v1:...` codec, and collision handling (M2).
  - Full multi-signal content-safety classifier, blocklists, and manual denylist (M3).
  - Mock/fixture provider and Nuvio Desktop/Mobile end-to-end verification (M4).
  - Real provider adapters (M5/M6/M8) and optional SSRF-hardened proxy (M7).
- **Deferred hardening items tracked for M2/M3:**
  - **SW-01:** Double-encoded dot-segment handling in `extractValidatedPathname` (`src/router.ts`) — defense-in-depth item; non-exploitable in M1 (no filesystem access, no double-decoding, and `lw:` ID boundary rejects `%` and `..`).
  - **SW-02:** Protocol-relative URL (`//...`) rejection in `extractValidatedPathname` (`src/router.ts`) — benign in M1 (`parsed.origin`/`parsed.host` is discarded; only `parsed.pathname` is returned).
