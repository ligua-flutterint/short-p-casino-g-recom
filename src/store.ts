import { readFileSync } from "fs";
import { z } from "zod";
import { EnrichedGameSchema, type EnrichedGame } from "./types.js";

export interface CatalogueStore {
  games: Map<string, EnrichedGame>;
  embeddings: Map<string, number[]>;
}

/**
 * Loads the precomputed enriched catalogue + embeddings into memory.
 *
 * This is deliberately dumb (flat files, loaded once at process start).
 * For ~hundreds to low-thousands of games this is fine and fast. See
 * ADR.md for what would trigger moving this to a real vector store.
 */
export function loadStore(
  enrichedPath = "data/catalogue.enriched.json",
  embeddingsPath = "data/embeddings.json"
): CatalogueStore {
  const enrichedRaw = JSON.parse(readFileSync(enrichedPath, "utf-8"));
  const enrichedGames = z.array(EnrichedGameSchema).parse(enrichedRaw);

  const embeddingsRaw = JSON.parse(readFileSync(embeddingsPath, "utf-8"));
  const embeddingsSchema = z.record(z.string(), z.array(z.number()));
  const embeddingsParsed = embeddingsSchema.parse(embeddingsRaw);

  const games = new Map(enrichedGames.map((g) => [g.id, g]));
  const embeddings = new Map(Object.entries(embeddingsParsed));

  const missing = [...games.keys()].filter((id) => !embeddings.has(id));
  if (missing.length > 0) {
    console.warn(
      `Warning: ${missing.length} games have no embedding and will never be recommended: ${missing.slice(0, 5).join(", ")}${missing.length > 5 ? "..." : ""}`
    );
  }

  return { games, embeddings };
}
