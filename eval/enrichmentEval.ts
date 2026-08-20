/**
 * Enrichment eval.
 *
 * What "good" means for enrichment is NOT "does it look plausible" - a
 * fluent, well-formatted, completely made-up description is a failure
 * mode, not a success. So this eval checks two different things:
 *
 * 1. STRUCTURAL correctness (rule-based, fast, runs every time):
 *    - required fields present and well-typed
 *    - tags use consistent lowercase vocabulary
 *    - volatility is one of the enum values
 *    - generated description doesn't contradict fields that WERE present
 *      in the source (e.g. source category "table" but description talks
 *      about "reels" and "free spins" - that's a hallucinated contradiction)
 *
 * 2. FAITHFULNESS (LLM-as-judge, on a sample - this is the expensive,
 *    higher-signal check): given the source record and the enriched
 *    output, does the enrichment introduce claims that are unsupported
 *    or contradictory rather than reasonable, clearly-inferential filler?
 *
 * Gate for release: 100% pass on (1), >= 90% pass on (2) sampled at n>=20.
 * If either drops, that is a signal to look at the enrichment prompt
 * before shipping the next catalogue refresh, not to ignore and reship.
 *
 * Run: npm run eval:enrichment
 */
import { readFileSync } from "fs";
import { z } from "zod";
import { EnrichedGameSchema, type EnrichedGame } from "../src/types.js";
import { generateJSON } from "../src/llm.js";

const REEL_TERMS = ["reel", "spin", "paylines", "scatter"];
const CARD_TERMS = ["dealer", "hand", "chip", "wager against the house"];

function structuralCheck(game: EnrichedGame): string[] {
  const problems: string[] = [];

  const lowerTags = game.enrichedTags.map((t) => t.toLowerCase());
  if (JSON.stringify(lowerTags) !== JSON.stringify(game.enrichedTags)) {
    problems.push("tags are not lowercase-normalized");
  }
  if (new Set(lowerTags).size !== lowerTags.length) {
    problems.push("duplicate tags after normalization");
  }
  if (game.enrichedDescription.length < 10) {
    problems.push("description implausibly short");
  }

  const desc = game.enrichedDescription.toLowerCase();
  if (game.category === "table" && REEL_TERMS.some((t) => desc.includes(t))) {
    problems.push(`table game description uses slot terminology (${REEL_TERMS.join("/")})`);
  }
  if (game.category === "slot" && CARD_TERMS.some((t) => desc.includes(t))) {
    problems.push(`slot description uses table-game terminology`);
  }

  return problems;
}

const JudgeSchema = z.object({
  faithful: z.boolean(),
  issue: z.string().optional(),
});

async function judgeFaithfulness(game: EnrichedGame): Promise<z.infer<typeof JudgeSchema>> {
  const prompt = `You are auditing an AI-generated catalogue enrichment for
a casino game database. Given the SOURCE fields that were actually known,
and the ENRICHED fields that an LLM filled in, judge whether the
enrichment is a REASONABLE INFERENCE or an UNSUPPORTED / CONTRADICTORY
fabrication.

Reasonable inference: plausible generic detail consistent with the known
category/theme (e.g. inferring "medium" volatility for a game with no
other signal).
Unsupported: invents specific claims that cannot be reasonably inferred
(e.g. specific jackpot amounts, specific real-world licensing/IP tie-ins,
numeric RTP values not present in source, contradicts a source field).

SOURCE FIELDS:
${JSON.stringify(
  {
    title: game.title,
    provider: game.provider,
    category: game.category,
    theme: game.theme,
    description: game.description,
    tags: game.tags,
    volatility: game.volatility,
    features: game.features,
  },
  null,
  2
)}

ENRICHED OUTPUT:
${JSON.stringify(
  {
    description: game.enrichedDescription,
    theme: game.enrichedTheme,
    tags: game.enrichedTags,
    volatility: game.enrichedVolatility,
  },
  null,
  2
)}

Return ONLY JSON: {"faithful": boolean, "issue": string (only if faithful is false, one sentence)}`;

  return JudgeSchema.parse(await generateJSON<unknown>(prompt));
}

async function main() {
  const raw = JSON.parse(readFileSync("data/catalogue.enriched.json", "utf-8"));
  const games = z.array(EnrichedGameSchema).parse(raw);

  // 1. Structural check - every record, every run.
  let structuralFailures = 0;
  for (const game of games) {
    const problems = structuralCheck(game);
    if (problems.length > 0) {
      structuralFailures++;
      console.log(`[STRUCTURAL FAIL] ${game.id} (${game.title}): ${problems.join("; ")}`);
    }
  }

  // 2. Faithfulness check - sample of generated-field records (this costs
  // API calls, so we sample rather than running on the full catalogue).
  const generated = games.filter(
    (g) =>
      g.enrichmentProvenance.description === "generated" ||
      g.enrichmentProvenance.tags !== "source"
  );
  const sampleSize = Math.min(20, generated.length);
  const sample = generated.sort(() => Math.random() - 0.5).slice(0, sampleSize);

  let faithfulCount = 0;
  for (const game of sample) {
    const verdict = await judgeFaithfulness(game);
    if (verdict.faithful) {
      faithfulCount++;
    } else {
      console.log(`[FAITHFULNESS FAIL] ${game.id} (${game.title}): ${verdict.issue}`);
    }
  }

  const structuralPassRate = (games.length - structuralFailures) / games.length;
  const faithfulnessPassRate = sample.length > 0 ? faithfulCount / sample.length : 1;

  console.log("\n--- Enrichment Eval Summary ---");
  console.log(`Structural pass rate: ${(structuralPassRate * 100).toFixed(1)}% (${games.length} records)`);
  console.log(`Faithfulness pass rate: ${(faithfulnessPassRate * 100).toFixed(1)}% (sampled n=${sample.length})`);
  console.log(
    `Gate (structural=100%, faithfulness>=90%): ${
      structuralPassRate === 1 && faithfulnessPassRate >= 0.9 ? "PASS" : "FAIL"
    }`
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
