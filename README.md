# Nuvio LustWave

Clean-room Node.js + TypeScript Stremio-compatible HTTP addon server workspace for Nuvio Desktop and Nuvio Mobile.

## Goals

- Catalog
- Search
- Metadata
- Episodes
- Streaming

## Status

- **Current status:** M1 complete (`2026-12-29`) — the **M1 HTTP addon server skeleton** is implemented and verified (`typecheck`, `build`, `38/38` tests, and HTTP smoke check passing)
- **Not yet implemented (M2+):** SQLite database persistence (`node:sqlite`), real provider adapters, full content-safety classification/blocklists, and optional stream proxy functionality remain unimplemented
- **Runtime requirement:** Node.js `>=22.13.0` (built-in `node:sqlite` / `DatabaseSync`, Stability 1.2 Release Candidate; verified locally on Node `v26.13.1`)

## Policy

- Clean-room development only — no code is copied from unlicensed reference materials in `reference/` (git-ignored).
- Strictly adult-oriented content policy (fail-closed filtering; minors and age-ambiguous sexual content excluded).
- Optional stream proxy is disabled by default (`ENABLE_PROXY=false`).

## Documentation

- [Feasibility Audit](docs/FEASIBILITY.md)
- [Architecture Specification](docs/ARCHITECTURE.md)
