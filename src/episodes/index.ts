// Episode DTO aligned with Nuvio MetaDetailsParser.kt (videos[] entries).
// No episode mapping, normalization, or scraping logic in M1.

export interface VideoEntry {
  readonly id: string;
  readonly title?: string;
  readonly name?: string;
  readonly season?: number;
  readonly episode?: number;
  readonly released?: string;
  readonly available?: boolean;
  readonly thumbnail?: string;
  readonly seasonPoster?: string;
  readonly overview?: string;
  readonly runtime?: string;
  readonly rating?: string;
  readonly imdb_id?: string;
  readonly imdbSeason?: number;
  readonly imdbEpisode?: number;
}
