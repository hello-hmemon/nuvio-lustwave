# Nuvio LustWave

Clean-room Node.js + TypeScript Stremio-compatible HTTP addon server for Nuvio Desktop and Nuvio Mobile.

## Project overview

Nuvio LustWave is a clean-room addon server workspace for Nuvio Desktop and Mobile. It provides a Stremio-compatible HTTP surface for catalog, search, metadata, episodes, and streaming, with stable `lw:v1` IDs, SQLite-backed identity mappings, fail-closed adult-content safety, and a provider authority foundation.

The M4 smoke path integrates a mock fixture provider; no real provider is integrated. Hentaverse and all other real providers are not integrated. M5 is an audit/planning effort; M6 is planned.

> Current status: this README reflects the current repository state at the time of writing. M5 audit/planning is in progress. M6 is planned, not implemented or authorized for production.

## Goals and supported capabilities

### Goals

- Catalog
- Search
- Metadata
- Episodes
- Streaming

### Implemented and verified

- **M1 — HTTP addon server foundation:** Node.js + TypeScript server with manifest, health, catalog, metadata, stream, and episodes route handling, including fail-closed behavior when no provider is configured.
- **M2 — Stable IDs and persistence:** `lw:v1` ID codec, canonical episode IDs, SQLite persistence via `node:sqlite`/`DatabaseSync`, and parameterized identity mappings.
- **M3 — Fail-closed content safety:** tri-state `ALLOW`/`REJECT`/`UNKNOWN` gate; adult-eligibility and prohibited/minor safeguards; fail-closed enforcement across relevant content operations.
- **B1+B2 / Phase 5 — Provider authority foundation:** host-bound authority, trusted provider registry, exact endpoint bindings, provenance, response validation, sealed proof handles, and lifecycle controls.
- **M4 — Mock fixture provider and Nuvio smoke:** end-to-end fixture catalog/metadata/episodes/streams through the actual M4 composition, Phase 5 gateway, and M3 safety path. Automated tests cover the transport/route path. Playback, seeking, and final-frame behavior were manually verified by the project owner in Nuvio Desktop. The linked `docs/m4-smoke.md` documents the procedure and automated coverage but does not contain the completed environment/result record. This verifies the fixture integration only, not a real provider.

### Current integration

- The M4 smoke path uses a mock fixture provider. It is isolated/test-only and does not modify production composition, default trust policy, or M3/Phase 5 safety/authority logic.
- Real-provider catalog/search/metadata/episodes/streams integration is not implemented.

## Architecture and safety principles

- **Clean-room requirement:** clean-room development is a project policy and implementation requirement; code must not be copied from unlicensed reference materials in `reference/` (git-ignored).
- **Strict adult-content policy:** only clearly adult-oriented content is eligible. Minors, age-ambiguous sexual content, and prohibited content are excluded. The safety gate is fail-closed: `UNKNOWN` and `REJECT` are not served at enforced boundaries.
- **Stable identity:** canonical `lw:v1` IDs are versioned and derived from provider-native keys; episode IDs embed the parent series and exact season/episode coordinates. Identity mappings are persisted and validated rather than relying on volatile in-memory state.
- **Provider authority:** adapters cannot assert trust, safety verdicts, canonical IDs, policy state, or authorization. Phase 5 uses host-owned trusted registration, exact endpoint bindings, provenance, sealed proof handles, and lifecycle controls.
- **Fixture scope:** the M4 fixture is a synthetic H.264 320x240 24 fps, 3-second, no-audio MP4 used for transport/player compatibility. It is not representative adult content and does not validate a real provider.
- **Optional proxy:** the optional stream proxy is not implemented and remains disabled (`ENABLE_PROXY=false`); no `/proxy` route is registered.

## Milestone status

| Milestone | Status | Notes |
| --- | --- | --- |
| M1 — HTTP Addon Server Foundation | Complete | Node.js + TypeScript Stremio-compatible HTTP addon foundation. |
| M2 — Stable IDs and Persistence | Complete | `lw:v1` ID codec and SQLite persistence. |
| M3 — Fail-Closed Content Safety | Complete | Tri-state safety gate, adult/prohibited/minor safeguards, and fail-closed enforcement across relevant content operations. |
| B1+B2 / Phase 5 — Provider Authority Foundation | Complete and committed | Host-bound authority, trusted registry, endpoint bindings, provenance, response validation, sealed proof handles, and lifecycle controls. |
| M4 — Mock Fixture Provider and Nuvio Smoke | Complete | Fixture catalog/metadata/episodes/streams through the actual gateway and M3 path; manual Nuvio Desktop playback by the project owner, including seeking and reaching the final frame. Fixture-only; not a real provider. |
| M5 — Hentaverse Provider Audit | In progress — audit/planning | Specification refinement and independent review. M5 is not an implemented provider; no live provider validation or extraction is claimed; Hentaverse is not integrated. |
| M6 — First Real Provider Adapter | Planned | Not implemented or authorized for production. Requires successful provider feasibility, safety, authority, legal/access, and playback gates. |

## Current limitations

- No real provider is integrated. Hentaverse and all other real providers remain outside the implemented surface.
- M5 is audit/planning only. It has not produced an implemented adapter, live provider validation, endpoint invocation, or stream extraction.
- M6 is planned and not authorized for production.
- M4 fixture playback is Nuvio Desktop-only and fixture-only. It does not verify Hentaverse, any real provider, real content, production content, or production playback reliability.
- Real-provider catalog/search/metadata/episodes/streams integration is not implemented.
- No production readiness or production playback reliability is claimed.
- The optional stream proxy is not implemented; no proxy route is exposed.

## Runtime requirements

- Node.js `>=22.13.0` (per `package.json`); built-in `node:sqlite`/`DatabaseSync` is used.
- Verified locally with Node `v26.13.1`.

## Development / validation commands

Windows examples; use `npm` directly on other shells.

```bat
npm.cmd run typecheck
npm.cmd run build
npm.cmd test
```

- `npm.cmd run typecheck` — TypeScript no-emit check.
- `npm.cmd run build` — compile to `dist/`.
- `npm.cmd test` — build, then run the Node test suite.

For the isolated M4 fixture/Nuvio Desktop smoke:

```bat
npm.cmd run build
node scripts/m4-smoke-launcher.mjs
```

The launcher prints a loopback manifest URL and uses ephemeral ports. See [M4 Isolated Nuvio Desktop Playback Smoke](docs/m4-smoke.md).

## Documentation

Some repository documents are historical baselines; the milestone status and limitations above reflect the current repository state at the time of writing.

- [Feasibility Audit](docs/FEASIBILITY.md) — static feasibility audit; live status is not claimed.
- [Architecture Specification](docs/ARCHITECTURE.md) — architecture baseline; use the milestone table above for current status.
- [M4 Isolated Nuvio Desktop Playback Smoke](docs/m4-smoke.md) — M4 fixture launcher, manual procedure, and automated coverage.
- [Phase 5 Implementation Plan](docs/architecture/PHASE-5-IMPLEMENTATION-PLAN.md) — provider authority foundation and audit history.
