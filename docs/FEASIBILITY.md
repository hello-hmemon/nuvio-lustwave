# Feasibility Audit — Nuvio LustWave

> **Status:** Audit completed (2026-12-28); architecture revised in Phase 2.1 and all **M0** decisions finalized (Stage 1 scope, fail-closed safety policy, and `node:sqlite` persistent store). Addon server, database, and provider implementation have **not** started (awaiting explicit M1 approval).
>
> **Evidence & status labels used throughout this document:**
> - **VERIFIED** — Directly observed in local files, official GitHub source code, release tags, or API responses.
> - **PLANNED** — Approved design direction or requirement not yet implemented.
> - **UNKNOWN** — Not tested live, not accessible, or lacking empirical/source evidence.
> - **BLOCKED** — Cannot proceed until an explicit legal, safety, technical, or approval gate is resolved.
> - **INFERENCE** — Logical conclusion drawn from verified facts (kept where analytical reasoning is summarized).

---

## 1. Audit Methodology

1. Inspected the local workspace git state (`main`, clean working tree) and verified `reference/hentai scraping.zip` exists (17,718 bytes).
2. Extracted `reference/hentai scraping.zip` into an isolated scratch directory outside the repository root and statically inspected `index.json`, `hpack.js`, and `hpack.test.mjs`. No files were extracted into the project workspace, and no live scraping requests were sent.
3. Inspected the three reference GitHub repositories (`LustWave`, `LustWave-Sources`, `Unified-Provider`) via GitHub API and raw file fetches.
4. Inspected official Nuvio target release source code directly:
   - `NuvioMedia/NuvioDesktop` tag `0.1.45-beta` (released 2026-12-23)
   - `NuvioMedia/NuvioMobile` tag `1.1.0-beta.12` (released 2026-12-26)
5. Cross-checked community Nuvio ecosystem references (`yoruix/nuvio-providers`, `tapframe/NuvioStreamsAddon`).
6. Did **not** run live requests against adult provider sites, did **not** copy scraping logic, and did **not** decode obfuscated endpoint vaults beyond documenting their existence.

---

## 2. Sources Inspected

### 2.1 Local Archive

- **VERIFIED FACT:** `reference/hentai scraping.zip` exists (17,718 bytes; excluded from Git via `.gitignore`).
- **VERIFIED FACT:** Archive entries:
  - `hentai scraping/index.json` (391 bytes) — declares `"H-Pack Local Repo"`, single combined 8-source extension `"H-Pack (8-in-1)"` v`1.2.2` targeting **Zangetsu Desktop** (`"type": "anime"`, `"nsfw": true`, `"file": "hpack.js"`).
  - `hentai scraping/hpack.js` (70,322 bytes; 1,929 lines) — ES5-style Promise-based combined scraper targeting **Zangetsu Desktop (QuickJS / `js_harness`)**. No `module.exports`, no ESM `export`, no `async`/`await`.
  - `hentai scraping/hpack.test.mjs` (4,580 bytes; 78 lines) — Node `node:test` suite with **hardcoded developer-local paths**:
    - `C:/Users/Ajisth/Downloads/Zangetsu-Portable/Zangetsu Portable/Source code/js_harness/host.mjs` (does **not** exist on this machine).
    - `c:/Users/Ajisth/Documents/Amz Addon/zangetsu-extension/hpack.js` (does **not** exist on this machine).
  - **No `LICENSE` file** is present in the archive.
- **VERIFIED FACT:** Static token count on `hpack.js` confirmed reliance on non-standard Zangetsu host globals and features:
  - `htmlText(...)`: 10 calls (not in standard JS or Nuvio `JsBindings`).
  - `absUrl(...)`: 8 calls (not in standard JS or Nuvio `JsBindings`).
  - `fetch(...)`: 5 direct calls plus wrappers (`_getFull`, `_get`, `_headOk`), passing `timeoutMs` and reading `r.body` (standard Fetch uses `r.text()` and `AbortSignal`).
  - `setTimeout` / `clearTimeout`: 1 each (used by `_settle` deadline helper).
  - Cookie / XSRF / CSRF references: `cookie` (7), `Cookie` (6), `XSRF` (3), `CSRF` (1) — used in HStream extraction (`r.headers['set-cookie'] || r.headers['Set-Cookie']`).
  - Media formats referenced: `manifest.mpd` (4), `.m3u8` (5), `.mp4` (3), `.ass` (5).
- **VERIFIED FACT:** Exported/public functions in `hpack.js`: `getInfo()`, `getHome(opts)`, `popular(opts)`, `search(query, page, opts)`, `getDetail(url)`, `getEpisodes(seriesUrl)`, `getVideoSources(episodeUrl)`.
- **VERIFIED:** `hpack.test.mjs` cannot execute in this environment due to missing hardcoded Zangetsu paths; tests were **not** run and live site compatibility is **`UNKNOWN`**.

### 2.2 Reference GitHub Repositories

| Source | URL | Pushed | License | Key Files Inspected |
| :--- | :--- | :--- | :--- | :--- |
| **LustWave** | `https://github.com/definatelynagato/LustWave` | 2026-12-17 | **None (`null`)** | `README.md`, `web/package.json`, `web/src-tauri/Cargo.toml`, `web/src-tauri/src/js_engine.rs`, `web/src/extensionRuntime.ts` |
| **LustWave-Sources** | `https://github.com/definatelynagato/LustWave-Sources` | 2026-12-17 | **None (`null`)** | `repo.json` (raw URL) |
| **Unified-Provider** | `https://github.com/definatelynagato/Unified-Provider` | 2026-12-17 | **None (`null`)** | `README.md`, `repo.json`, `src/package.json`, `src/entry.mjs`, `src/lib/config.mjs`, `src/lib/endpoints.mjs`, `src/lib/http.mjs`, `src/lib/sources/index.mjs`, headers of `src/lib/sources/m1.mjs`–`m13.mjs` |
| **NuvioDesktop** | `https://github.com/NuvioMedia/NuvioDesktop` (`0.1.45-beta`) | 2026-12-27 | GPL-3.0 | `composeApp/build.gradle.kts`, `AppFeaturePolicy.desktop.kt`, `AddonManifestParser.kt`, `AddonModels.kt`, `AddonTransportUrls.kt`, `AddonHttpClient.kt`, `AddonPlatform.desktop.kt`, `CatalogData.kt`, `HomeCatalogParser.kt`, `SearchRepository.kt`, `MetaDetailsParser.kt`, `StreamParser.kt`, `StreamsRepository.kt`, `PluginModels.kt`, `PluginContentIds.kt`, `PluginRuntime.kt`, `PluginRuntime.desktop.kt`, `PluginPlatform.desktop.kt`, `JsBindings.kt`, `PlayerEngine.desktop.kt`, `PlayerPlaybackNetworking.kt` |
| **NuvioMobile** | `https://github.com/NuvioMedia/NuvioMobile` (`1.1.0-beta.12`) | 2026-12-26 | GPL-3.0 | `AppFeaturePolicy.*.kt`, `AddonPlatform.android.kt`, `PluginManifestParser.kt`, `PluginRuntime.kt`, `FetchBridge.kt` |
| **nuvio-providers** | `https://github.com/yoruix/nuvio-providers` | 2026-06-07 | GPL-3.0 | Repo tree & metadata (community provider template) |
| **NuvioStreamsAddon** | `https://github.com/tapframe/NuvioStreamsAddon` | 2026-02-07 | MIT | Repo tree & metadata (Node.js Stremio-protocol HTTP streaming addon) |

#### Findings on `LustWave`, `LustWave-Sources`, and `Unified-Provider`

- **VERIFIED FACT (Architecture):** LustWave uses a 3-layer design:
  1. `LustWave`: Tauri 2 native shell (Windows x64 EXE + Android universal APK) embedding Rust QuickJS (`rquickjs` v0.15), pooled HTTP (`reqwest` v0.12 with `rustls-tls`, `gzip`, `brotli`, `deflate`, `stream`), and a local `axum` v0.7 CORS proxy. Frontend uses React 19, `shaka-player` v4.14.3 (DASH/HLS), and `jassub` v2.5.38 (ASS subtitles).
  2. `LustWave-Sources`: Pure registry `repo.json` pointing to `unified-repo` at `https://raw.githubusercontent.com/definatelynagato/Unified-Provider/main/repo.json` (`priority: true`). Note: repo description still mentions `"8-mirror extension bundle"`, while `repo.json` advertises `"13 Mirrors · 4K, Uncensored, 1080p & 720p"`.
  3. `Unified-Provider`: Standalone ESM package (`src/package.json` name: `"lastgooners-scraper"`) bundled to `dist/unified.mjs` and exporting `default function createUnifiedExtension({ fetchImpl } = {})`.
- **VERIFIED FACT (Lineage):** `Unified-Provider` `src/lib/sources/m1.mjs`–`m8.mjs` directly correspond to the 8 providers in `hpack.js`:
  - `m1` → Oppai Stream, `m2` → HStream, `m3` → Hanimu, `m4` → Hentaimama, `m5` → Hentaverse, `m6` → Hentai Ocean, `m7` → Haho.moe, `m8` → Hentai Bros.
  - It adds 5 additional mirrors (`m9`–`m13`), whose exact upstream sites were **not decoded** because `src/lib/endpoints.mjs` obfuscates endpoint metadata via XOR + Base64 (`VAULT_KEY`, `VAULT_B64`).
- **VERIFIED FACT (Proxy & HTTP):** `Unified-Provider` uses `AbortController` timeouts, a per-site circuit breaker (`streakFail >= 2`, 15s cooldown), `settleFast()` grace window, `getSetCookie()` header normalization, and marks `m2, m4, m5, m7, m8, m9, m10, m13` as `DIRECT_VIDEO_SITES` (the remaining sources set `needsProxy: true`, expecting LustWave's local proxy).
- **VERIFIED FACT (Incompatibility):** Neither `LustWave-Sources/repo.json` nor `Unified-Provider/repo.json` matches Nuvio's `PluginManifest` (`scrapers[]`) or Stremio Addon `manifest.json` (`id`, `resources`, `types`, `catalogs`).
- **UNKNOWN / NOT VERIFIED:** Whether `m9`–`m13` in `Unified-Provider` correspond to reliable adult-only sources or whether any of `m1`–`m13` currently work live.

---

## 3. Nuvio Compatibility Findings

### 3.1 Target Versions & Fork Caveat

- **VERIFIED FACT:** `NuvioMedia/NuvioDesktop` release `0.1.45-beta` and `NuvioMedia/NuvioMobile` release `1.1.0-beta.12` both use a shared Kotlin Compose Multiplatform (`composeApp`) architecture.
- **UNKNOWN / NOT VERIFIED:** The user referenced **"Nuvio Mobile Enhanced 1.1.0 beta 12"**. The official release `1.1.0-beta.12` exists at `NuvioMedia/NuvioMobile`; third-party forks (e.g., `aicon/NuvioMobile-MT`, `illuminati945/NuvioMobile-iOS`) also exist. Any fork-specific changes beyond upstream `NuvioMedia/NuvioMobile@1.1.0-beta.12` were **not verified**.

### 3.2 Two Distinct Extension Systems in Nuvio

Nuvio supports **two fundamentally different** extension protocols. Do **not** conflate them:

| Capability | Option A: HTTP Addon (Stremio Protocol) | Option B: Local JS Plugin (`features/plugins`) |
| :--- | :--- | :--- |
| **Runtime** | External HTTP(S) server returning JSON | Embedded QuickJS (`quickjs-kt`) on device |
| **NuvioDesktop `0.1.45-beta`** | **Supported** | **Supported** (`pluginsEnabled = true`) |
| **NuvioMobile `1.1.0-beta.12` (Android Full / iOS Full)** | **Supported** | **Supported** (`pluginsEnabled = true`) |
| **NuvioMobile `1.1.0-beta.12` (PlayStore / AppStore)** | **Supported** | **Disabled** (`pluginsEnabled = false`) |
| **Manifest** | `id`, `name`, `version`, `resources`, `types`, `catalogs`, `behaviorHints` | `name`, `version`, `scrapers[]` (`id`, `name`, `version`, `filename`, `supportedTypes`) |
| **Catalog** | **Yes** (`catalog/{type}/{id}.json`, `metas[]`, page size 100) | **No** |
| **Search** | **Yes** (catalog `extra` with `search`) | **No** |
| **Metadata** | **Yes** (`meta/{type}/{id}.json`, `meta` object) | **No** |
| **Episodes** | **Yes** (`meta.videos[]` with `id`, `title`/`name`, `season`, `episode`, etc.) | **No** |
| **Streams** | **Yes** (`stream/{type}/{id}.json`, `streams[]`) | **Yes** (`getStreams(tmdbId, mediaType, season, episode)`) |
| **ID System** | Custom `idPrefixes` supported | Coupled to `tmdbId` (strips `tmdb:` / `tmdb/` & `:S:E`) |
| **Proxy / Custom Headers** | `behaviorHints.proxyHeaders.{request,response}` (sets `notWebReady = true`) | `headers` map on stream & subtitle objects |
| **Subtitles** | `subtitles[]` (`url`, `lang`/`language`, `label`/`name`) | `subtitles[]` (`url`, `language`, `name`, `headers`) |
| **Adult Flag** | `behaviorHints.adult` parsed by `AddonManifestParser.kt` | None in `PluginManifest` |

- **VERIFIED FACT (HTTP Addon Protocol Details):**
  - `AddonTransportUrls.kt` builds `{baseUrl}/{resource}/{type}/{encodedId}.json` (or `.../{extraPathSegment}.json`) and preserves query strings from the manifest URL (enabling user configuration tokens in the URL).
  - `HomeCatalogParser.kt` requires `id`, `type`, `name` per item in `metas[]`; accepts `poster`, `banner`/`background`/`landscapePoster`, `logo`, `posterShape`, `description`, `releaseInfo`, `released`, `imdbRating`, `genres`.
  - `CatalogData.kt` defines `CATALOG_PAGE_SIZE = 100` and supports `genre`, `search`, and `skip` parameters.
  - `MetaDetailsParser.kt` requires `meta.{id,type,name}`; each entry in `videos[]` requires `id` and `title`/`name` and accepts `season`, `episode`, `released`, `available`, `thumbnail`, `seasonPoster`, `overview`, `runtime`, `rating`, `streams` (embedded), `imdb_id`, `imdbSeason`, `imdbEpisode`.
  - `StreamParser.kt` requires at least one of `url`, `infoHash`, `externalUrl`, `ytId`, `clientResolve`, or `nzbUrl`. Supports `behaviorHints.proxyHeaders.{request,response}`, `notWebReady`, `bingeGroup`, `videoSize`, `videoHash`, `filename`, `clearKeys`.
  - `AddonManifestParser.kt` parses `behaviorHints.configurable`, `configurationRequired`, `adult`, and `p2p`.
  - **INFERENCE:** Nuvio's HTTP addon protocol is broadly Stremio-protocol compatible with Nuvio-specific extensions (`player`/`library` tracking resources, `clientResolve`, `nzbUrl`, `clearKeys`, `seasonPoster`). Note: **we verified this directly in Nuvio source code rather than assuming Stremio compatibility.**
- **VERIFIED FACT (Network, Headers, Cookies, Redirects):**
  - Both `AddonPlatform.desktop.kt` and `AddonPlatform.android.kt` use `OkHttpClient` with IPv4-first DNS, **60s** connect/read/write timeouts, `followRedirects(true)`, `followSslRedirects(true)`, and default `User-Agent` when unset.
  - **No `CookieJar`** is attached to `OkHttpClient` in either desktop or android addon clients.
  - `FetchBridge.kt` in `PluginRuntime` accepts `followRedirects` boolean per request, lowercases response headers, and truncates any response header value exceeding **8,192 characters** (`MAX_FETCH_HEADER_VALUE_CHARS`). On Desktop, duplicate headers are joined with `","`. It exposes `body` and `bodyBase64`, and does **not** honor JS-supplied `timeoutMs`.
  - `PluginRuntime.kt` limits concurrency (`MAX_CONCURRENT_PLUGINS = 10`), enforces `PLUGIN_TIMEOUT_MS = 60_000L`, and on Desktop serializes execution via `limitedParallelism(1)`.
  - `PlayerPlaybackNetworking.kt` (Android) sanitizes headers, strips `Range`, defaults `User-Agent`, and includes fallback UA retry on rejection codes. `PlayerEngine.desktop.kt` (Desktop) passes `sourceHeaders` (sanitized via `sanitizePlaybackHeaders`) and subtitle headers to `libmpv`, and accepts `sourceResponseHeaders`.
- **VERIFIED FACT (Deployment & Hosting):**
  - Option A (HTTP Addon) requires an externally reachable HTTP(S) server (self-hosted Node.js/Docker, LAN URL for local testing, or cloud host). `tapframe/NuvioStreamsAddon` demonstrates this exact deployment model under MIT license.
  - Option B (Local JS Plugin) can be hosted as static files (`manifest.json` + `.js` scraper), **but cannot provide catalogs, search, metadata, or episodes**, and is disabled on PlayStore/AppStore builds.
- **UNKNOWN / NOT VERIFIED:**
  - Exact `libmpv` (Desktop) vs ExoPlayer/mpv (Mobile) playback behavior for every combination of AV1 DASH (`manifest.mpd`), `.ass` external subtitles, and `proxyHeaders.request` containing `Referer`/`Origin`/`Cookie`.
  - Whether Nuvio's UI applies any filtering or special grouping when `behaviorHints.adult: true` is set (parsed into `AddonBehaviorHints`, downstream UI gating not fully traced).
  - Exact `DesktopQuickJsLibrary` / `NuvioDesktop` packaging behavior for `pluginsEnabled` across all OS builds (code sets `pluginsEnabled = true` in `AppFeaturePolicy.desktop.kt`, not runtime-tested).

---

## 4. Provider-by-Provider Audit (`hpack.js`)

> **Important:** Live reachability and playback were **not** tested in Phase 2. All findings below are **VERIFIED FACT** from static inspection of `hpack.js`, with live status marked **UNKNOWN / NOT VERIFIED**.

| # | Provider | Domain | Discovery / Search | Extraction Mechanism | Streams & Subtitles | Headers / Cookies Required | Archive vs Nuvio Plugin Runtime | Live Status |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| 1 | **Oppai Stream** | `oppai.stream` | HTML scrape + `POST /api/search.php` + `/category/uncensored` | Regex JS vars (`folder`, `storageBase`, `ep`, `layout`, `resList`) + `HEAD` probes | HLS (`m3u8`), DASH (`mpd`), MP4/WebM; `.ass` & `<track>` subs | `Referer`, `Origin`, `User-Agent` | Rewrite required (Zangetsu globals, `timeoutMs`, `r.body`) | **UNKNOWN / NOT VERIFIED** |
| 2 | **Hentaverse** | `hentaverse.com` | JSON REST API (`apiv2.hentaverse.com/api/v1/content`) | JSON API detail (`mp4Path`, `subtitles[]`) | Direct MP4 (`720p`/`1080p`); `.vtt` subs | `Origin`, `Referer`, `User-Agent` | Cleanest candidate; still needs Nuvio interface rewrite | **UNKNOWN / NOT VERIFIED** |
| 3 | **Hentai Ocean** | `hentaiocean.com` | HTML scrape (`/` + `/explore`, in-memory cache) | `/embed/` regex -> `w<N>.hentaiocean.com/video/...` | 720p AV1 MP4; no subs | `Referer`, `User-Agent` | Rewrite required; in-memory cache lost across stateless calls | **UNKNOWN / NOT VERIFIED** |
| 4 | **Hentai AHO** | `haho.moe` | HTML scrape (`/` + `/anime?q=`) | Episode page -> iframe `/embed` -> `<source>` tags | MP4; `<track>` subs | `Referer`, `User-Agent` | Rewrite required; 2-hop fetch with 15–18s timeouts | **UNKNOWN / NOT VERIFIED** |
| 5 | **Hentai Bros** | `hentaibros.net` | WordPress HTML scrape (`/?s=`) | Regex `data-item` JSON attribute | 720p HLS or MP4; no subs | `Referer`, `User-Agent` | Rewrite required; fragile regex parsing | **UNKNOWN / NOT VERIFIED** |
| 6 | **Hentaimama** | `hentaimama.io` | WordPress HTML scrape (`/?s=`) | `POST /wp-admin/admin-ajax.php` + embed fetch + `gdvid.info` fallback | 1080p MP4/HLS; VTT/ASS captions | `Referer`, `Origin`, `X-Requested-With`, `User-Agent` | Rewrite required; multi-hop + fragile third-party embed regex | **UNKNOWN / NOT VERIFIED** |
| 7 | **Hanimu** | `hanimu.tv` | HTML scrape + hashed JS catalog bundle (`/assets/hea-catalog-0-*.js`) | `og:image` / HTML regex -> `/stream/<id>/master.m3u8` | 1080p HLS; no subs | `Referer`, `Origin`, `User-Agent` | Rewrite required; fragile bundle regex, heavy download per cold start | **UNKNOWN / NOT VERIFIED** |
| 8 | **HStream** | `hstream.moe` | HTML scrape (`/` + `/search?search=`) | Extract `XSRF-TOKEN` + `hstream_session` cookies + CSRF meta + `POST /player/api` | 4K/1080p AV1 DASH (`manifest.mpd`), 720p MP4; `.ass` subs | `Set-Cookie` read, `Cookie`, `X-XSRF-TOKEN`, `X-CSRF-TOKEN`, `Origin`, `Referer`, `X-Requested-With` | **High friction:** stateful cookie/CSRF handshake; no Nuvio CookieJar | **UNKNOWN / NOT VERIFIED** |

---

## 5. Reusable Components vs Required Rewrites

### Reusable Concepts / Patterns (Clean-Room)

- **VERIFIED FACT:** Architectural ideas worth designing cleanly from scratch (without copying unlicensed source):
  - Provider adapter contract (home/catalog, search, detail/episodes, streams).
  - Normalized series key deduplication and multi-mirror reference merging.
  - Per-provider circuit breaker (cooldown after consecutive failures) and bounded concurrency/timeouts (`Unified-Provider` pattern).
  - Optional proxy layer pattern for streams requiring `Referer`/`Origin`/`Cookie` headers or CORS bypass (`LustWave` / Stremio addon pattern).
  - MIT-licensed reference layout from `tapframe/NuvioStreamsAddon` for Stremio-protocol HTTP addon bootstrapping.

### Required Rewrites

- All 8 providers must be **clean-room rewritten** because:
  1. Neither `hpack.js` nor `definatelynagato/*` carries an open-source license.
  2. `hpack.js` relies on Zangetsu Desktop globals (`htmlText`, `absUrl`, `r.body`, `timeoutMs`).
  3. `hpack.js` and `Unified-Provider` expose LustWave/Zangetsu interfaces, **not** Nuvio HTTP Addon routes or Nuvio `getStreams`.
  4. `hpack.test.mjs` has hardcoded paths to another developer's machine and must be replaced with isolated mock/fixture tests.

---

## 6. Licensing, Legal, and Content-Safety Concerns

- **VERIFIED (Licensing Blocker — `BLOCKED` for code reuse):** `LustWave`, `LustWave-Sources`, `Unified-Provider`, and `reference/hentai scraping.zip` contain **no license file** (`license: null`). Under default copyright law, all rights are reserved. **Do not copy, adapt, or redistribute code or substantial fragments from those sources.** Reference materials are strictly isolated in `reference/` and may only inform high-level behavior and interfaces. No upstream provider is currently approved legally or technically.
- **VERIFIED FACT (Ecosystem Licenses):** `NuvioDesktop` and `NuvioMobile` are **GPL-3.0**. `yoruix/nuvio-providers` is **GPL-3.0**. `tapframe/NuvioStreamsAddon` is **MIT**.
- **VERIFIED FACT (Content Safety):** Project policy requires clearly adult-oriented content only and strict exclusion of minors and age-ambiguous sexual content, plus no bypassing of DRM, authentication, paywalls, or access controls.
- **INFERENCE (Operational Risk):** Automated scraping of third-party adult sites introduces substantial risk of encountering prohibited/unmoderated tags, unstable domains, anti-bot protections, or copyright/ToS issues. Any implementation must enforce strict tag/content allowlist+blocklist filtering and never bypass anti-bot/access controls.

---

## 7. Technical Blockers Summary

1. **Licensing:** Unlicensed reference code cannot be copied verbatim.
2. **Protocol Mismatch:** Nuvio local JS plugins (`features/plugins`) are strictly **stream-only** and **TMDB-ID coupled** — they cannot provide catalog, search, metadata, or episodes.
3. **Store-Build Restriction:** Local JS plugins are disabled (`pluginsEnabled = false`) on Nuvio Mobile PlayStore and iOS AppStore builds.
4. **Hosting Requirement:** Full-addon support requires running an HTTP(S) addon server (self-hosted or cloud) rather than static GitHub files.
5. **No CookieJar in Nuvio Clients:** Stateful CSRF/cookie providers (e.g., HStream) cannot rely on client-side cookie jars.
6. **Playback Parity Unknown:** AV1 DASH (`manifest.mpd`), `.ass` external subtitles, and `proxyHeaders` forwarding across Desktop (`libmpv`) and Mobile (ExoPlayer/mpv) have not been empirically verified.
7. **Live Availability Unknown:** None of the 8 upstream sites were probed live during Phase 2; domain changes, rate limiting, or anti-bot walls may exist.
8. **Hardcoded Paths / No Working Tests:** `hpack.test.mjs` cannot run without rewriting.

---

## 8. Feasibility Verdicts

### 8.1 Full-Addon Feasibility (Catalog + Search + Metadata + Episodes + Streams)

- **Via Nuvio Local JS Plugin:** **NOT FEASIBLE (`BLOCKED`).** Platform API is stream-only (`getStreams(tmdbId, ...)`) and disabled on PlayStore/AppStore builds.
- **Via Stremio-Compatible HTTP Addon Server:** **CONDITIONALLY FEASIBLE — `PLANNED` primary architecture.**
  - **VERIFIED:** `NuvioDesktop 0.1.45-beta` and `NuvioMobile 1.1.0-beta.12` (including PlayStore/AppStore builds) natively support `catalog` (with `search`), `meta` (with `videos`/episodes), `stream` (with `proxyHeaders` and `subtitles`), and `behaviorHints.adult: true`.
  - **Conditions & open gates (see [ARCHITECTURE.md](ARCHITECTURE.md)):**
    1. Hosting an HTTP(S) addon server (localhost/LAN for testing, self-hosted container for ongoing use).
    2. Strict clean-room implementation (no copied unlicensed code) with deterministic, persistent `lw:v1:` IDs backed by Node.js built-in `node:sqlite` (`DatabaseSync`, `${DATA_DIR}/app.db`; Stability 1.2 Release Candidate, Node.js `>=22.13.0`, zero external database packages).
    3. Mandatory fail-closed multi-signal content safety gate applied to catalog, search, metadata, episodes, and streams.
    4. Optional proxy remains **disabled by default** with full SSRF protections before any proxy code is enabled.
    5. Staged provider rollout: Stage 1 mock/protocol skeleton first; Stage 2 independent evaluation of **one** provider (Hentaverse candidate — **not** assumed accessible or permitted); Stage 3 incremental additions only after individual review.
    6. Empirical playback testing on Desktop (`libmpv`) and Mobile (ExoPlayer/mpv) remains **`UNKNOWN`** until executed.

### 8.2 Stream-Only Fallback Feasibility

- **Via HTTP Addon (`stream` resource only):** Technically feasible and works on all Nuvio builds, **but weak usability** without a companion catalog/meta addon sharing custom IDs (Cinemeta/TMDB omit most adult anime titles).
- **Via Local JS Plugin (`getStreams`):** Technically feasible on `NuvioDesktop 0.1.45-beta` and `NuvioMobile 1.1.0-beta.12` Full builds (**blocked** on PlayStore/AppStore builds), **poor domain fit** because Nuvio only passes `tmdbId`, `mediaType`, `season`, and `episode`.
