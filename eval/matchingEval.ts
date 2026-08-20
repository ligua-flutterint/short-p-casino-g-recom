/**
 * Matching eval.
 *
 * This measures something different from the enrichment eval: not "is the
 * generated text faithful" but "are the RANKED RESULTS actually related,
 * in a way a player would recognize." Two complementary measures:
 *
 * 1. PRECISION@K against hand-curated relevance judgments
 *    (data/relevance_judgments.json). This is the ground truth metric and
 *    the one to actually gate a release on, but it requires a human to
 *    look at ~15-20 source games and mark which candidates are genuinely
 *    related. A stub/example file with instructions is included -
 *    generate the catalogue, spot-check a handful of games, and fill it
 *    in. Small n is fine; the point is a repeatable regression check, not
 *    statistical power.
 *
 * 2. AUTOMATIC PROXY: category agreement rate @k. Cheap, requires no
 *    labeling, runs on the full catalogue every time. It is NOT a
 *    substitute for (1) - a slot game about pirates and a slot game about
 *    space both being "slot" category tells you almost nothing about
 *    whether they're actually related - but a sudden drop in this number
 *    across catalogue refreshes is a fast smoke-test signal something
 *    broke (e.g. embeddings not regenerated, category field dropped).
 *
 * Gate for release: precision@5 >= 0.6 on judgment set (if present).
 * The proxy metric is monitoring, not a gate.
 *
 * Run: npm run eval:matching
 */
import { readFileSync, existsSync } from "fs";
import { z } from "zod";
import { EnrichedGameSchema } from "../src/types.js";
import { findRelated, DEFAULT_MATCH_OPTIONS } from "../src/matching.js";

const JudgmentSchema = z.object({
  sourceGameId: z.string(),
  // Games a human confirmed ARE genuinely related to sourceGameId.
  relevantGameIds: z.array(z.string()),
});
const JudgmentsFileSchema = z.array(JudgmentSchema);

function precisionAtK(recommended: string[], relevant: Set<string>, k: number): number {
  const top = recommended.slice(0, k);
  if (top.length === 0) return 0;
  const hits = top.filter((id) => relevant.has(id)).length;
  return hits / top.length;
}

async function main() {
  const rawCatalogue = JSON.parse(readFileSync("data/catalogue.enriched.json", "utf-8"));
  const games = z.array(EnrichedGameSchema).parse(rawCatalogue);
  const gamesMap = new Map(games.map((g) => [g.id, g]));

  const embeddingsRaw = JSON.parse(readFileSync("data/embeddings.json", "utf-8"));
  const embeddings = new Map(
    Object.entries(z.record(z.string(), z.array(z.number())).parse(embeddingsRaw))
  );

  // --- 1. Precision@k against hand-curated judgments (if available) ---
  const judgmentsPath = "eval/relevance_judgments.json";
  if (existsSync(judgmentsPath)) {
    const judgments = JudgmentsFileSchema.parse(
      JSON.parse(readFileSync(judgmentsPath, "utf-8"))
    );
    let totalP5 = 0;
    for (const j of judgments) {
      const recs = findRelated(j.sourceGameId, gamesMap, embeddings, {
        ...DEFAULT_MATCH_OPTIONS,
        minScore: -1, // don't let the decline threshold hide ranking quality here
      });
      const p5 = precisionAtK(
        recs.map((r) => r.gameId),
        new Set(j.relevantGameIds),
        5
      );
      totalP5 += p5;
      console.log(`${j.sourceGameId}: precision@5 = ${p5.toFixed(2)}`);
    }
    const meanP5 = judgments.length > 0 ? totalP5 / judgments.length : 0;
    console.log(`\nMean precision@5 over ${judgments.length} labeled queries: ${meanP5.toFixed(2)}`);
    console.log(`Gate (>= 0.60): ${meanP5 >= 0.6 ? "PASS" : "FAIL"}`);
  } else {
    console.log(
      `No ${judgmentsPath} found - skipping precision@k. See eval/relevance_judgments.example.json ` +
        `for the format; copy it, fill in real judgments after inspecting your generated catalogue.`
    );
  }

  // --- 2. Automatic proxy: category agreement rate @k ---
  let totalChecked = 0;
  let totalAgree = 0;
  for (const game of games) {
    const recs = findRelated(game.id, gamesMap, embeddings, DEFAULT_MATCH_OPTIONS);
    for (const r of recs) {
      const candidate = gamesMap.get(r.gameId)!;
      totalChecked++;
      if (candidate.category === game.category) totalAgree++;
    }
  }
  const proxyRate = totalChecked > 0 ? totalAgree / totalChecked : 0;
  console.log(`\nCategory agreement proxy @k: ${(proxyRate * 100).toFixed(1)}% over ${totalChecked} recommendation slots`);
  console.log(`(Monitoring signal only - not a release gate. See file header comment.)`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
