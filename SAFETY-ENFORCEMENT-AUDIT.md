## CONTENT SAFETY ENFORCEMENT — M3 INDEPENDENT SECURITY AUDIT

**Project:** C:\Users\WALTON\Projects\nuvio-lustwave
**Scope (READ-ONLY):** src/safety/enforcers.ts, src/db/safety-denylist-repository.ts, src/db/migrations.ts, route/boundary modules under src/
**Result: PASS WITH FINDINGS**

Typecheck: PASS  |  Build: PASS  |  Tests: 72/72 PASS

---

> **Historical audit snapshot — not current M3 implementation status.**
>
> This document (`SAFETY-ENFORCEMENT-AUDIT.md`) is a historical audit snapshot captured at the time of the M3 independent security audit. It is not representative of the current M3 implementation status.
>
> - The statements at lines 20–32 that safety boundary enforcers are not wired into request handlers are superseded by the current implementation.
> - Current handler-level enforcer wiring and DTO test coverage across all five boundaries are documented in `docs/ARCHITECTURE.md` (M3 Closeout Notes — M3 Batch 2, route scope + normalizer performance).
> - Handler-level DTO tests do NOT establish production provider integration. They test enforcer behavior with handler-supplied DTOs only.
> - Real provider-to-enforcer integration remains deferred to M4+ (no provider adapter exists to feed real provider data through the enforcers).

### Core finding — enforcer wiring (HIGH)

The five boundary enforcer helpers exist in `src/safety/enforcers.ts` and are unit-tested (tests/safety-gate.test.mjs), but **none are wired into actual request handlers**. Only `checkSearchPreflight` is invoked from a route (src/catalog/index.ts:1,138). Every other boundary calls `safetyGate.evaluate()` directly with empty/partial signals, so all boundaries fail-closed to stub results instead of evaluating real DTOs.

| Boundary | Route handler | Enforcer invoked? | Real route behavior | DTO-level enforcement |
|---|---|---|---|---|
| Catalog | src/catalog/index.ts:126-150 | No (except `checkSearchPreflight` for search extra at L138) | `{"metas":[]}` (200); empty-input eval => UNKNOWN => stub | **No** |
| Search | src/catalog/index.ts:138-141 | Yes (`checkSearchPreflight`) | stub `{"metas":[]}` via handleSearchStub | **No** (no results generated) |
| Metadata | src/metadata/index.ts:33-59 | No | Always 404 "Metadata not found." (signals omitted by router) | **No** |
| Episodes | No route registered (src/router.ts) | No | 404 Resource not found | **No** |
| Streams | src/streams/index.ts:50-75 | No | `{"streams":[]}`; stub regardless | **No** |

Route handlers do **not** invoke `filterCatalogItems`, `filterSearchItems`, `evaluateMetadataItem`, `filterSafeEpisodes`, `evaluateStreamAccess`, or `filterStreams`. Grep confirms these symbols appear only in enforcers.ts, enforcers' own index re-export (src/safety/index.ts:18-31), and safety-gate.test.mjs unit tests.

### Identity integrity (PASS)

Route-level identity validation:
- Malformed IDs -> 400 ValidationError via `assertValidV1AddonId` (src/metadata/index.ts:44, src/streams/index.ts:61, src/catalog/index.ts).
- Episode/series mismatch prevented: `resolveIdContext` (src/safety/classifier.ts:518-595) validates parentSeriesId kind/consistency; episode id inherits `parsed.seriesId` as parentSeriesId (classifier.ts:536-538).
- Caller source identity mismatch impossible at route level: handlers pass NO source/providerFlags/taxonomy/text/signals (router.ts passes only manifest+safetyGate to dispatchRoute; handlers take only manifest/type/id).

### Denylist (PASS — enforced at classifier gate level)

Verified at gate level and via route trace:
- ID-scoped: `findActiveMatch({id})` exact hit => `manual_denylist_match` REJECT (classifier.ts:830-837).
- provider_native-scoped: `findActiveMatch({providerCode, nativeKey})` => REJECT (classifier.ts:840-851).
- Parent-series inheritance: episode id falls back to parent series id match (classifier.ts:621-633).
- REJECT precedence: `markReject` sets `hasHardReject`; `finalizeResult` prioritizes REJECT > UNKNOWN > ALLOW (classifier.ts:927-938). Manual denylist overrides automated ALLOW.
- Removal/restore: `removeEntry` sets active=0 + `syncIdMappingOnRemove` (denylist-repo.ts:519-583); restore via upsert active=1 + `syncIdMappingOnDeny` (denylist-repo.ts:423-500). Removal downgrades id_mappings to UNKNOWN only when no other active scope matches (denylist-repo.ts:352-421).
- Concurrent updates: all writes inside `database.runInTransaction` (BEGIN IMMEDIATE/COMMIT/ROLLBACK) (denylist-repo.ts:430-517, 549-598; id-mapping-repo.ts:171-234).
- Append-only audit integrity: triggers `trg_safety_denylist_audit_no_update`/`_no_delete` abort on UPDATE/DELETE (migrations.ts:80-90); FK `denylist_id REFERENCES safety_denylist(id) ON DELETE RESTRICT` (migrations.ts:69).

### Database (PASS)

- Migrations v1 (id_mappings) -> v2 (safety_denylist + audit) preserve existing rows (db.test.mjs migration tests pass).
- Foreign keys enabled (`PRAGMA foreign_keys = ON`), indexes on mappings/denylist, CHECK constraints on safety_status/scope/active/action (migrations.ts:14-89).
- Migration validation: ordering/uniqueness checked before application; schema_migrations table; BEGIN IMMEDIATE per migration with ROLLBACK on failure (migrations.ts:98-200); database.ts enforces FKs, WAL journal, synchronous FULL.
- Fail-closed error handling: `toSafeDatabaseError` wraps exceptions; missing mapping returns undefined (not ALLOW); denylist lookup failure marks UNKNOWN — never ALLOW (classifier.ts:853-856).

### Malformed inputs / DTOs / spoofed identities (PASS)

Route traces confirm:
- `/meta/series/not-an-id.json` -> 400 "Content identifier must use the lw: prefix."
- `/meta/series/lw:v2:hv:abc.json` -> 404 Unsupported identifier version.
- Catalog empty evaluation -> UNKNOWN fail-closed (missing_identity, untrusted_source_posture, missing_adult_signal, missing_taxonomy, missing_metadata).
- No provider/native-key spoofing possible at route level (no source fields passed).

### Catalog/search DTO full safety evaluation (NOT IMPLEMENTED)

Requirement #7 is **not met**: catalog/search DTOs do not receive full safety evaluation at route level. Catalog returns stub `{"metas":[]}` regardless of content; no DTO cross-check runs. Search preflight (`checkSearchPreflight`) only validates the query and never authorizes returned items — per design, but there are no returned items to evaluate (stub).

---

### Exact reproduction evidence

Route trace executed against built dist:

1. `GET /catalog/series/lw-catalog.json` => 200 `{"metas":[]}` (stub; gate eval UNKNOWN).
2. `GET /catalog/series/lw-catalog/search=adult%20romance.json` => preflight passed, stub.
3. `GET /catalog/series/lw-catalog/search=l0li%20kid.json` => preflight blocked, stub.
4. `GET /meta/series/<valid-series-id>.json` => 404 "Metadata not found." (UNKNOWN due to missing signals).
5. After `denyRepo.addOrUpdateEntry({id: seriesId})`: same request => 404; denylist hit confirmed (`audit_repro`).
6. `GET /stream/series/<valid-episode-id>.json` => 200 `{"streams":[]}` (stub).
7. Malformed IDs => 400 / 404.
8. `/episodes/...` => 404 Resource not found (no route).

Gate detail for meta with NO signals: `UNKNOWN` (missing_identity + untrusted_source_posture + missing_adult_signal + missing_taxonomy + missing_metadata). Catalog NO signals: `UNKNOWN` (missing_identity + ...).

---

### Summary table

| Focus area | Status |
|---|---|
| Catalog enforcement | FAIL-CLOSED STUB (enforcer not wired) |
| Search preflight enforcement | Invoked (checkSearchPreflight) |
| Search result enforcement | Not implemented (stub) |
| Metadata enforcement | FAIL-CLOSED STUB (enforcer not wired) |
| Episodes enforcement | No route exists |
| Streams enforcement | FAIL-CLOSED STUB (enforcer not wired) |
| Identity integrity | PASS |
| Denylist scopes/inheritance/precedence | PASS |
| Removal/restore/concurrency/audit | PASS |
| DB migrations/constraints/trigger | PASS |
| Malformed DTOs/fail-closed | PASS |
| Catalog/search DTO full eval | NOT IMPLEMENTED |

### Recommendation

Wire `filterCatalogItems`, `filterSearchItems`, `evaluateMetadataItem`, `filterSafeEpisodes`, `evaluateStreamAccess`/`filterStreams` into `handleCatalogRequest`, `handleMetaRequest`, `handleStreamRequest` (and add an episodes route) so real DTOs are cross-checked at each boundary instead of being stubbed. Until then, all boundaries are safe-by-stub but perform no content-level enforcement.