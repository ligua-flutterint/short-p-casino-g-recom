/**
 * Offline enrichment pipeline.
 *
 * PRODUCTION NOTE (see ADR.md for full reasoning): this is a BATCH job, not
 * something the live recommendation endpoint calls. It runs whenever the
 * catalogue changes (new game onboarded, or on a schedule) and writes
 * enriched records + embeddings to disk / a store. The player-facing
 * endpoint only ever does vector lookup against pre-computed data - it
 * never waits on an LLM call. That's the single most important production
 * decision in this exercise given the stated latency budget.
 *
 * Run: npm run gen:enrich
 * Requires: GEMINI_API_KEY in .env, data/catalogue.raw.json to exist.
 */
import { readFileSync, writeFileSync, existsSync } from "fs";
import { generateJSON, embed } from "../src/llm.js";
import {
  RawGameSchema,
  EnrichedGameSchema,
  type RawGame,
  type EnrichedGame,
} from "../src/types.js";
import { z } from "zod";

const EnrichmentResultSchema = z.object({
  description: z.string(),
  theme: z.string(),
  tags: z.array(z.string()).min(3).max(6),
  volatility: z.enum(["low", "medium", "high", "very_high"]),
});

async function enrichOne(game: RawGame): Promise<EnrichedGame> {
  const needsDescription = !game.description || game.description.length < 20;
  const needsTheme = !game.theme;
  const needsTags = !game.tags || game.tags.length < 3;
  const needsVolatility = !game.volatility;

  // Nothing to do - source data was already rich. Still normalize into the
  // enriched shape so downstream code has one consistent type to work with.
  if (!needsDescription && !needsTheme && !needsTags && !needsVolatility) {
    const enriched: EnrichedGame = {
      ...game,
      enrichedDescription: game.description!,
      enrichedTheme: game.theme!,
      enrichedTags: game.tags!,
      enrichedVolatility: game.volatility!,
      enrichmentProvenance: {
        description: "source",
        theme: "source",
        tags: "source",
        volatility: "source",
      },
      embeddingText: "",
    };
    enriched.embeddingText = buildEmbeddingText(enriched);
    return enriched;
  }

  const prompt = `You are enriching a casino game catalogue record that is
missing or has thin metadata. Given the SOURCE record below, produce the
missing fields. Be consistent with what IS present - do not contradict
existing fields. Keep the tone factual/CMS-style, not marketing hype.

SOURCE RECORD:
${JSON.stringify(game, null, 2)}

Return ONLY a JSON object with exactly these fields:
- description: string, 1-2 sentences, factual description of the game
- theme: string, a short theme label (e.g. "Egyptian mythology", "Classic fruit")
- tags: array of 3-6 lowercase, consistent-vocabulary tags
- volatility: one of "low", "medium", "high", "very_high" - infer a
  plausible value from category/theme/features if no other signal exists

If the source already has a good value for a field, you may return it
unchanged, but you must still include all four fields.`;

  const result = await generateJSON<unknown>(prompt);
  const parsed = EnrichmentResultSchema.safeParse(result);
  if (!parsed.success) {
    throw new Error(
      `Enrichment output for ${game.id} failed validation: ${JSON.stringify(
        parsed.error.format()
      )}`
    );
  }

  const enriched: EnrichedGame = {
    ...game,
    enrichedDescription: needsDescription ? parsed.data.description : game.description!,
    enrichedTheme: needsTheme ? parsed.data.theme : game.theme!,
    enrichedTags: needsTags
      ? Array.from(new Set([...(game.tags ?? []), ...parsed.data.tags]))
      : game.tags!,
    enrichedVolatility: needsVolatility ? parsed.data.volatility : game.volatility!,
    enrichmentProvenance: {
      description: needsDescription ? "generated" : "source",
      theme: needsTheme ? "generated" : "source",
      tags: needsTags ? (game.tags && game.tags.length > 0 ? "merged" : "generated") : "source",
      volatility: needsVolatility ? "generated" : "source",
    },
    embeddingText: "",
  };
  enriched.embeddingText = buildEmbeddingText(enriched);
  return enriched;
}

function buildEmbeddingText(g: EnrichedGame): string {
  return [
    g.title,
    g.category,
    g.enrichedTheme,
    g.enrichedDescription,
    g.enrichedTags.join(", "),
    (g.features ?? []).join(", "),
  ]
    .filter(Boolean)
    .join(". ");
}

async function main() {
  const raw = JSON.parse(readFileSync("data/catalogue.raw.json", "utf-8"));
  const games = z.array(RawGameSchema).parse(raw);

  const enrichedPath = "data/catalogue.enriched.json";
  const embeddingsPath = "data/embeddings.json";

  // Resume support: if a previous run got partway through and failed, skip
  // games we've already enriched instead of re-spending API calls on them.
  const enriched: EnrichedGame[] = existsSync(enrichedPath)
    ? z.array(EnrichedGameSchema).parse(JSON.parse(readFileSync(enrichedPath, "utf-8")))
    : [];
  const embeddings: Record<string, number[]> = existsSync(embeddingsPath)
    ? JSON.parse(readFileSync(embeddingsPath, "utf-8"))
    : {};
  const alreadyDone = new Set(enriched.map((e) => e.id));

  if (alreadyDone.size > 0) {
    console.log(`Resuming: ${alreadyDone.size}/${games.length} games already enriched.\n`);
  }

  for (const [i, game] of games.entries()) {
    if (alreadyDone.has(game.id)) continue;
    console.log(`Enriching ${i + 1}/${games.length}: ${game.id} (${game.title})`);
    const e = EnrichedGameSchema.parse(await enrichOne(game));
    enriched.push(e);
    embeddings[e.id] = await embed(e.embeddingText);

    // Write after every game, not just at the end - a failure partway
    // through a 100-game run should lose at most one game's progress.
    writeFileSync(enrichedPath, JSON.stringify(enriched, null, 2));
    writeFileSync(embeddingsPath, JSON.stringify(embeddings, null, 2));
  }

  console.log(`\nWrote ${enriched.length} enriched games and embeddings to data/`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
