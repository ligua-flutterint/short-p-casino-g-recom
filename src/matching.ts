import type { EnrichedGame, Recommendation } from "./types.js";

export function cosineSimilarity(a: number[], b: number[]): number {
  if (a.length !== b.length) {
    throw new Error(`Embedding dimension mismatch: ${a.length} vs ${b.length}`);
  }
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  if (normA === 0 || normB === 0) return 0;
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

export interface MatchOptions {
  topK: number;
  /**
   * Minimum cosine similarity to be considered a real recommendation.
   * Below this, we'd rather show nothing than show a player a "related
   * game" that isn't actually related - wrong recommendations on a
   * real-money surface are a worse outcome than an empty rail.
   */
  minScore: number;
  /** Optionally restrict candidates to the same brand as the source game. */
  sameBrandOnly?: boolean;
}

export const DEFAULT_MATCH_OPTIONS: MatchOptions = {
  topK: 5,
  minScore: 0.55,
};

export function findRelated(
  sourceId: string,
  games: Map<string, EnrichedGame>,
  embeddings: Map<string, number[]>,
  options: MatchOptions = DEFAULT_MATCH_OPTIONS
): Recommendation[] {
  const source = games.get(sourceId);
  const sourceEmbedding = embeddings.get(sourceId);
  if (!source || !sourceEmbedding) {
    throw new GameNotFoundError(sourceId);
  }

  const scored: Recommendation[] = [];
  for (const [id, embedding] of embeddings) {
    if (id === sourceId) continue;
    const candidate = games.get(id);
    if (!candidate) continue;
    if (options.sameBrandOnly && source.brandAvailability && candidate.brandAvailability) {
      const overlap = source.brandAvailability.some((b) =>
        candidate.brandAvailability!.includes(b)
      );
      if (!overlap) continue;
    }
    const score = cosineSimilarity(sourceEmbedding, embedding);
    if (score < options.minScore) continue;
    scored.push({
      gameId: id,
      title: candidate.title,
      score: Math.round(score * 1000) / 1000,
    });
  }

  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, options.topK);
}

export class GameNotFoundError extends Error {
  constructor(public gameId: string) {
    super(`Game not found: ${gameId}`);
    this.name = "GameNotFoundError";
  }
}
