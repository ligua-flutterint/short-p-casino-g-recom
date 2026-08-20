/**
 * Generates a fictional casino game catalogue using an LLM (Gemini).
 *
 * Design choice: we generate in small batches, each targeting a different
 * "data quality tier" (rich / typical / thin / near-empty). This mirrors
 * how a real catalogue actually looks - some games get full marketing
 * copy, most get a basic CMS entry, and long-tail/legacy titles get almost
 * nothing. Asking the model for one giant uniform batch tends to produce
 * uniformly clean output, which would not exercise the enrichment step.
 *
 * Run: npm run gen:catalogue
 * Requires: GEMINI_API_KEY in .env
 */
import { writeFileSync } from "fs";
import { generateJSON } from "../src/llm.js";
import { RawGameSchema, type RawGame } from "../src/types.js";
import { z } from "zod";

const PROVIDERS = [
  "Silverleaf Studios",
  "Redline Gaming",
  "Nightjar Interactive",
  "Copper & Stone",
  "Vantage Play",
  "Hollow Moon Games",
  "Crown & Anchor Studios",
  "Bright Coin Labs",
];

type Tier = "rich" | "typical" | "thin" | "near_empty";

const TIER_PLAN: { tier: Tier; count: number }[] = [
  { tier: "rich", count: 15 },
  { tier: "typical", count: 45 },
  { tier: "thin", count: 30 },
  { tier: "near_empty", count: 10 },
];

const BATCH_SIZE = 10;

function tierInstructions(tier: Tier): string {
  switch (tier) {
    case "rich":
      return `Full marketing-quality entries: a 2-3 sentence description, a
clear theme, 4-6 consistent tags, volatility, rtp, minBet, maxBet, 2-4
features, and brandAvailability. This is how a flagship new release looks
in the CMS.`;
    case "typical":
      return `Normal CMS entries: short 1-sentence description OR none,
theme present, 1-3 tags with SOME inconsistency in vocabulary (mix
"free spins" and "Free Spins Bonus" style casing, mix singular/plural),
volatility present about half the time, rtp present most of the time,
features array present but short or missing.`;
    case "thin":
      return `Thin legacy entries: description missing more often than not,
tags are sparse (0-2) or use odd/inconsistent vocabulary, theme sometimes
just a single vague word, volatility and rtp frequently missing, features
frequently missing, minBet/maxBet sometimes present sometimes not.`;
    case "near_empty":
      return `Near-empty entries: ONLY id, title, provider, category are
guaranteed. Almost everything else should be omitted entirely (not empty
string - actually omit the key). This simulates old titles migrated from a
legacy system with minimal metadata.`;
  }
}

const BatchSchema = z.object({ games: z.array(RawGameSchema.omit({ id: true })) });

async function generateBatch(tier: Tier, n: number, startIndex: number): Promise<RawGame[]> {
  const prompt = `You are generating a FICTIONAL casino game catalogue for a
take-home engineering exercise. None of these games are real; do not copy
real slot/table game names or provider names.

Generate exactly ${n} fictional casino games. Providers must
be chosen from this list: ${JSON.stringify(PROVIDERS)}.
Categories must be one of: slot, table, live_dealer, video_poker, jackpot, instant_win.
Volatility if present must be one of: low, medium, high, very_high.

Data quality tier for THIS batch: ${tier.toUpperCase()}
${tierInstructions(tier)}

Return ONLY a JSON object of the shape {"games": [...]}, where "games" is
a JSON array of exactly ${n} game objects. Each object may include these
fields where the tier calls for it: title, provider, category, releaseYear,
description, theme, tags (array of strings), volatility, rtp (0-100),
minBet, maxBet, features (array of strings), brandAvailability (array of
strings, pick from ["Bally Casino", "Bally Sports Bet", "Monopoly Casino", "Vera&John"]).
Do not include an "id" field - it will be assigned separately.`;

  const raw = await generateJSON<unknown>(prompt);
  const parsed = BatchSchema.safeParse(raw);
  if (!parsed.success) {
    console.error(`Batch validation failed for tier=${tier}:`, parsed.error.format());
    throw new Error("Model output did not match schema - see above.");
  }
  return parsed.data.games.map((g, i) => ({
    id: `game_${String(startIndex + i).padStart(4, "0")}`,
    ...g,
  }));
}

async function main() {
  const allGames: RawGame[] = [];
  let index = 1;
  const outPath = "data/catalogue.raw.json";

  for (const { tier, count } of TIER_PLAN) {
    let remaining = count;
    while (remaining > 0) {
      const n = Math.min(BATCH_SIZE, remaining);
      console.log(`Generating ${n} "${tier}" games (index ${index})...`);
      const batch = await generateBatch(tier, n, index);
      allGames.push(...batch);
      index += n;
      remaining -= n;

      // Write after every batch, not just at the end - so a transient
      // failure partway through never loses already-generated games.
      writeFileSync(outPath, JSON.stringify(allGames, null, 2));
    }
  }

  console.log(`\nWrote ${allGames.length} games to ${outPath}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
