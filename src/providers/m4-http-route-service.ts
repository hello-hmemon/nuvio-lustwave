import type { HttpRouteService } from "../router.js";
import type { M4RouteService } from "./m4-route-service.js";
import type { IdMappingRepository } from "../db/id-mapping-repository.js";
import type { ProviderGatewayFacade } from "./authority-runtime.js";
import type { StreamUrlPolicy } from "./authority-runtime.js";
import { parseAddonId } from "../utils/id-codec.js";
import { NotFoundError } from "../utils/errors.js";

export interface M4HttpComposition {
  readonly idMappingRepository: IdMappingRepository;
  readonly gateway: ProviderGatewayFacade;
  readonly streamUrlPolicy: StreamUrlPolicy;
}

export function createM4HttpRouteService(
  composition: M4HttpComposition,
  route: M4RouteService,
): HttpRouteService {
  const { idMappingRepository, gateway, streamUrlPolicy } = composition;

  return {
    async catalog(type: string, id: string, signal: AbortSignal): Promise<unknown> {
      const result = await route.getCatalog(
        type,
        id,
        gateway,
        signal,
      );
      if (result.status !== "ok") {
        throw new NotFoundError("Catalog not found.");
      }
      return result.payload;
    },
    async metadata(type: string, id: string, signal: AbortSignal): Promise<unknown> {
      const parsed = parseAddonId(id);
      let meta;
      if (parsed.kind === "episode") {
        const base = await route.getMetadata(parsed.seriesId, idMappingRepository, gateway, signal);
        if (base.status !== "ok") {
          throw new NotFoundError("Metadata not found.");
        }
        const episodes = await route.getEpisodes(id, idMappingRepository, gateway, signal);
        if (episodes.status !== "ok") {
          throw new NotFoundError("Metadata not found.");
        }
        meta = { ...base.payload, videos: episodes.payload };
      } else {
        const base = await route.getMetadata(id, idMappingRepository, gateway, signal);
        if (base.status !== "ok") {
          throw new NotFoundError("Metadata not found.");
        }
        const episodes = await route.getEpisodesForSeries(
          id,
          idMappingRepository,
          gateway,
          signal,
        );
        if (episodes.status !== "ok") {
          throw new NotFoundError("Metadata not found.");
        }
        meta = { ...base.payload, videos: episodes.payload };
      }
      void type;
      return { meta };
    },
    async streams(id: string, signal: AbortSignal): Promise<unknown> {
      const result = await route.getStreams(
        id,
        idMappingRepository,
        gateway,
        signal,
        streamUrlPolicy,
      );
      if (result.status !== "ok") {
        throw new NotFoundError("Stream not found.");
      }
      return { streams: result.payload };
    },
  };
}
