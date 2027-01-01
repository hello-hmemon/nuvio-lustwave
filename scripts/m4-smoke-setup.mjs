import { createHash } from "node:crypto";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { openDatabase } from "../dist/db/database.js";
import { createLogger } from "../dist/utils/logger.js";
import { createIdMappingRepository } from "../dist/db/id-mapping-repository.js";
import { formatEpisodeId } from "../dist/utils/id-codec.js";
import { createM4FixtureComposition } from "../dist/providers/m4-composition.js";
import { createM4RouteService } from "../dist/providers/m4-route-service.js";
import { createM4HttpRouteService } from "../dist/providers/m4-http-route-service.js";
import { createAddonServer } from "../dist/server.js";
import { createContentSafetyGate } from "../dist/safety/classifier.js";
import { buildManifest } from "../dist/manifest.js";
import { createFixtureServer } from "../tests/fixture-server.mjs";

export const FIXTURE_PROVIDER_CODE = "fixture";
export const FIXTURE_SERIES_NATIVE_KEY = "series-1";
export const SMOKE_CATALOG_ID = "fixture-catalog";
export const FIXTURE_SHA256 =
  "F858B741381ABA943AFD3BCEDE7848089D4528A2FE43583B34D1F3EBF673EA54";

export const FIXTURE_PATH = fileURLToPath(
  new URL("../tests/fixtures/m4/fixture.mp4", import.meta.url),
);

export function buildSmokeManifest() {
  const base = buildManifest();
  const first = base.catalogs[0];
  const catalogs = base.catalogs.map((catalog) =>
    catalog.id === first.id ? { ...catalog, id: SMOKE_CATALOG_ID } : catalog,
  );
  return Object.freeze({
    ...base,
    catalogs: Object.freeze(catalogs),
  });
}

async function listenEphemeral(server) {
  await new Promise((resolve, reject) => {
    const onError = (error) => {
      server.removeListener("listening", onListening);
      reject(error);
    };
    const onListening = () => {
      server.removeListener("error", onError);
      resolve();
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(0, "127.0.0.1");
  });
}

export async function startM4SmokeSetup(options = {}) {
  const fixturePath = options.fixturePath ?? FIXTURE_PATH;
  const fixtureSha256 = createHash("sha256").update(fs.readFileSync(fixturePath)).digest("hex").toUpperCase();
  const fixtureSize = fs.statSync(fixturePath).size;
  const fixture = await createFixtureServer(fixturePath);
  let db;
  let addon;

  try {
    const fixtureUrl = `${fixture.url}/fixture.mp4`;
    const fixtureHost = new URL(fixtureUrl).hostname;

    db = openDatabase({ dbPath: ":memory:" });
    const logger = createLogger({ level: options.loggerLevel ?? "info", version: "0.1.0" });
    const repo = createIdMappingRepository(db, logger);

    const streamUrlPolicy = Object.freeze({
      allowedHttpHosts: Object.freeze([fixtureHost]),
    });

    const comp = createM4FixtureComposition(db, logger, {
      fixtureStreamUrl: fixtureUrl,
      streamUrlPolicy,
    });
    const safetyGate = createContentSafetyGate({
      denylistRepository: comp.denylistRepository,
      idMappingRepository: repo,
      logger,
      defaultSourceTrust: "unknown",
    });

    const saved = repo.saveOrGetSeriesMapping({
      providerCode: FIXTURE_PROVIDER_CODE,
      nativeKey: FIXTURE_SERIES_NATIVE_KEY,
    });
    const seriesId = saved.mapping.id;
    const episodeId = formatEpisodeId(seriesId, 1, 1);

    const route = createM4RouteService();
    const httpRoute = createM4HttpRouteService(comp, route);
    const manifest = buildSmokeManifest();

    addon = createAddonServer({
      manifest,
      safetyGate,
      logger,
      routeService: httpRoute,
    });
    await listenEphemeral(addon.server);

    const addonAddr = addon.server.address();
    const addonPort = typeof addonAddr === "object" && addonAddr ? addonAddr.port : 0;
    const baseUrl = `http://127.0.0.1:${addonPort}`;
    const streamUrl = `${baseUrl}/stream/series/${encodeURIComponent(episodeId)}.json`;

    return Object.freeze({
      fixture,
      db,
      logger,
      comp,
      repo,
      seriesId,
      episodeId,
      manifest,
      addon,
      addonPort,
      baseUrl,
      manifestUrl: `${baseUrl}/manifest.json`,
      catalogUrl: `${baseUrl}/catalog/series/${SMOKE_CATALOG_ID}.json`,
      streamUrl,
      fixtureUrl,
      fixtureSha256,
      fixtureSize,
      streamUrlPolicy,
      async shutdown() {
        if (addon !== undefined) {
          await addon.close();
        }
        await fixture.close();
        db.close();
      },
    });
  } catch (error) {
    if (addon !== undefined) {
      try {
        await addon.close();
      } catch {
        // Best-effort cleanup on startup failure.
      }
    }
    await fixture.close();
    db?.close();
    throw error;
  }
}
