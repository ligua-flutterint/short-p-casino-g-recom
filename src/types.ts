import { z } from "zod";

/**
 * Game schema design notes (see README for full rationale):
 *
 * - Modeled loosely on what a real casino content-management export looks
 *   like: core identity fields are always present (id, title, provider,
 *   category), but everything that requires editorial effort (description,
 *   tags, theme, volatility) is OPTIONAL and frequently missing or terse.
 * - `raw` catalogue records use this schema directly.
 * - `enriched` records extend it with fields the enrichment LLM call fills
 *   in, plus provenance so we always know what was original vs. generated.
 */

export const GameCategory = z.enum([
  "slot",
  "table",
  "live_dealer",
  "video_poker",
  "jackpot",
  "instant_win",
]);
export type GameCategory = z.infer<typeof GameCategory>;

export const Volatility = z.enum(["low", "medium", "high", "very_high"]);
export type Volatility = z.infer<typeof Volatility>;

export const RawGameSchema = z.object({
  id: z.string(),
  title: z.string(),
  provider: z.string(),
  category: GameCategory,
  releaseYear: z.number().int().optional(),
  description: z.string().optional(), // often missing or a single terse line
  theme: z.string().optional(), // e.g. "Egyptian", "Fruit", "Mythology"
  tags: z.array(z.string()).optional(), // free-text tags, inconsistent vocab
  volatility: Volatility.optional(),
  rtp: z.number().min(0).max(100).optional(), // return to player %
  minBet: z.number().optional(),
  maxBet: z.number().optional(),
  features: z.array(z.string()).optional(), // "free spins", "multiplier", ...
  brandAvailability: z.array(z.string()).optional(), // which brands carry it
});
export type RawGame = z.infer<typeof RawGameSchema>;

export const EnrichedGameSchema = RawGameSchema.extend({
  enrichedDescription: z.string(),
  enrichedTheme: z.string(),
  enrichedTags: z.array(z.string()),
  enrichedVolatility: Volatility,
  // Which of the above were *generated* (vs. copied from source) - required
  // for eval, audit, and for deciding whether to trust a field downstream.
  enrichmentProvenance: z.object({
    description: z.enum(["source", "generated"]),
    theme: z.enum(["source", "generated"]),
    tags: z.enum(["source", "generated", "merged"]),
    volatility: z.enum(["source", "generated"]),
  }),
  embeddingText: z.string(), // the exact text that was embedded, for audit
});
export type EnrichedGame = z.infer<typeof EnrichedGameSchema>;

export const RecommendationSchema = z.object({
  gameId: z.string(),
  title: z.string(),
  score: z.number(),
  reason: z.string().optional(),
});
export type Recommendation = z.infer<typeof RecommendationSchema>;
