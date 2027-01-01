# M4 Isolated Nuvio Desktop Playback Smoke

Local/test-only launcher for proving playback of the accepted M4 fixture through the
real M4 composition, Phase 5 gateway/authority, M4 route service, and HTTP addon server.

This step does not modify production `src/index.ts`, default trust policy, or M3/Phase 5
safety/authority logic. The launcher builds an isolated in-memory database and injects
only the fixture route service into the addon server.

## Prerequisites

- Node.js >= 22.13.0
- Existing project build: `npm.cmd run build`
- No new dependencies, admin privileges, firewall changes, LAN binding, or external network
- Loopback only (`127.0.0.1`) with ephemeral ports

## Start

```bat
npm.cmd run build
node scripts/m4-smoke-launcher.mjs
```

The launcher prints:

- `Local manifest URL: http://127.0.0.1:<addon-port>/manifest.json`
- `Catalog URL: .../catalog/series/fixture-catalog.json`
- `Addon stream endpoint: .../stream/series/<episode-id>.json`
- `Fixture URL: http://127.0.0.1:<fixture-port>/fixture.mp4`
- `Fixture SHA-256: F858B741381ABA943AFD3BCEDE7848089D4528A2FE43583B34D1F3EBF673EA54`

Press Ctrl+C (or send SIGTERM) to stop. Both servers and the database are closed cleanly;
no listeners should remain.

## Manual Nuvio Desktop procedure

1. Start the isolated launcher and copy the printed `Local manifest URL`.
2. In the supported Nuvio Desktop build, install/open the local addon using that manifest URL.
   Record the exact Nuvio Desktop version and OS.
3. Find the catalog entry `Fixture Series` and open the series.
4. Open `Episode 1` (season 1, episode 1).
5. Start playback. Confirm visible moving video, not merely a loading spinner or a resolved URL.
6. Seek to a later point in the video.
7. Confirm playback resumes and reaches the end.
8. Record the results below.

The fixture is a synthetic H.264 Constrained Baseline 320x240 24 fps 3-second MP4 with no
audio. It is a transport/player compatibility fixture only, not representative adult content.

## Recording fields

- Nuvio Desktop version:
- OS:
- Manifest URL:
- Playback started (visible moving video):
- Seek worked:
- Playback reached the end:
- Error message (if any):

## What automated tests verify

`tests/m4-smoke.test.mjs` uses the real fixture HTTP server and real M4 composition/route
integration and verifies:

- manifest addon identity, types, resources, and the `fixture-catalog` catalog id
- catalog contains the canonical fixture series ID
- episode metadata contains the canonical episode ID with season 1 / episode 1
- stream returns the actual local fixture URL on the exact allowlisted host
- fetching that URL returns bytes with the expected SHA-256
- a valid byte-range request returns 206 with byte-correct content
- unknown catalog/episode/series-as-stream authorization returns 404 with no playable URL
- shutdown closes both servers and leaves no listeners

The automated tests prove the transport/route path. They do not replace manual verification
that the Nuvio Desktop player decodes and displays the video.
