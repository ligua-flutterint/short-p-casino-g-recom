# Code Walkthrough — Bally's Game Recommender

This covers every file in the project, in the order it actually executes:
schema → catalogue generation → enrichment → matching → the online
service → tests/evals → the Part B artifact. Use this to talk through
your own submission confidently — every design decision here has a
reason attached, not just a description of what the code does.

---

## 1. `src/types.ts` — the schema is the load-bearing decision

```ts
export const RawGameSchema = z.object({
  id: z.string(),
  title: z.string(),
  provider: z.string(),
  category: GameCategory,
  releaseYear: z.number().int().optional(),
  description: z.string().optional(), // often missing or a single terse line
  ...
});
```

Only 4 fields are required: `id`, `title`, `provider`, `category`.
Everything else — description, theme, tags, volatility, rtp, features —
is `.optional()`. This single choice is what makes the rest of the
exercise work: if description/tags were required, the catalogue generator
would be forced to invent something for every field, and there'd be
nothing genuinely "thin" for the enrichment step to fill in. The brief
explicitly warns against uniformly clean data, so the schema had to leave
room for genuine absence, not just empty strings.

`EnrichedGameSchema` extends `RawGameSchema` (keeps every raw field) and
adds `enrichedX` versions plus `enrichmentProvenance`:

```ts
enrichmentProvenance: z.object({
  description: z.enum(["source", "generated"]),
  theme: z.enum(["source", "generated"]),
  tags: z.enum(["source", "generated", "merged"]),
  volatility: z.enum(["source", "generated"]),
}),
```

Without provenance, you can't answer "which fields did the LLM actually
touch" — and that's exactly what the enrichment eval needs to know which
records to sample for faithfulness checking, and what a future debugging
session needs when a player reports a weird recommendation.

---

## 2. `src/llm.ts` — one narrow chokepoint for all model calls

Originally this wrapped Google's Gemini SDK; it now wraps OpenAI, but the
exported function signatures (`generateJSON<T>(prompt)`, `embed(text)`)
never changed — every caller (`generateCatalogue.ts`, `enrichCatalogue.ts`,
`enrichmentEval.ts`) is unaffected by which provider sits behind them.
That's the payoff of having a single narrow interface here instead of
scattering SDK calls across the codebase.

```ts
export async function generateJSON<T>(prompt: string): Promise<T> {
  const result = await withRetry(() =>
    client().chat.completions.create({
      model: GENERATION_MODEL,
      messages: [{ role: "user", content: prompt }],
      response_format: { type: "json_object" },
      temperature: 0.9,
    })
  );
  ...
}
```

Two things worth knowing if asked about this:

- **`response_format: { type: "json_object" }`** is OpenAI's structured
  JSON mode. It has one hard requirement that Gemini's equivalent didn't:
  the top-level response must be a JSON *object*, never a bare array.
  This bit us directly — `generateCatalogue.ts`'s original prompt asked
  for `[...]` and got a 400/validation failure, fixed by asking for
  `{"games": [...]}` instead and unwrapping it.
- **`withRetry`** wraps every call with exponential backoff (2s, 4s, 8s,
  16s, up to 30s cap) for transient failures — 429 (rate limit), 500, 503
  (server overload). This exists because during development the daily
  free-tier quota (with a different provider) got exhausted and burned
  through several failed retries before failing outright; the retry logic
  distinguishes between "worth retrying" (transient) and "will never
  succeed on retry" (a hard daily quota) rather than blindly retrying
  everything.

---

## 3. `scripts/generateCatalogue.ts` — messiness by construction

Four explicit data-quality tiers, each with its own prompt instructions:

```ts
const TIER_PLAN: { tier: Tier; count: number }[] = [
  { tier: "rich", count: 15 },
  { tier: "typical", count: 45 },
  { tier: "thin", count: 30 },
  { tier: "near_empty", count: 10 },
];
```

LLMs are bad at self-imposed variance — ask for "realistic messy data"
once in a single prompt and you get uniform mild messiness, not a genuine
long tail. Forcing separate batched calls per tier, each with concrete
instructions ("near-empty: ONLY id/title/provider/category, omit every
other key entirely"), is what guarantees the long tail actually exists.

Batching at `BATCH_SIZE = 10` per call rather than one giant request is a
reliability choice: smaller JSON payloads are far less likely to get
truncated or malformed, and a failed batch only costs 10 records' worth
of API calls, not 100. The script also writes to disk after every batch
(not just at the end), so a failure partway through never loses already-
generated games:

```ts
writeFileSync(outPath, JSON.stringify(allGames, null, 2));
```

IDs are assigned in code *after* generation, not by the model — this
avoids the model inventing colliding or malformed IDs.

---

## 4. `scripts/enrichCatalogue.ts` — the core productionization logic

This is the file doing the actual "R&D capability → production" work the
brief asks for. The key branch:

```ts
const needsDescription = !game.description || game.description.length < 20;
...
if (!needsDescription && !needsTheme && !needsTags && !needsVolatility) {
  // already rich — normalize into enriched shape, skip the LLM call entirely
}
```

Rich records (~15% of the catalogue) never hit the LLM at all — they're
copied into the enriched shape with `provenance: "source"` everywhere.
This isn't just a cost optimization; it's a correctness property: the
enrichment model should never *overwrite* good source data, only fill
genuine gaps. Trusting the model's judgment on "leave this alone" would
be an unnecessary risk when the code already knows deterministically
which fields are missing.

For tags, there's a merge path (not pure overwrite):

```ts
enrichedTags: needsTags
  ? Array.from(new Set([...(game.tags ?? []), ...parsed.data.tags]))
  : game.tags!,
```

A thin record with 1–2 existing tags keeps them and unions in the
model's suggestions (deduped) — hence `provenance: "merged"` as a third
option beyond source/generated.

**Resume support** (added after a real quota-exhaustion incident during
development):

```ts
const enriched: EnrichedGame[] = existsSync(enrichedPath)
  ? z.array(EnrichedGameSchema).parse(JSON.parse(readFileSync(enrichedPath, "utf-8")))
  : [];
...
for (const [i, game] of games.entries()) {
  if (alreadyDone.has(game.id)) continue;
  ...
  writeFileSync(enrichedPath, JSON.stringify(enriched, null, 2));
  writeFileSync(embeddingsPath, JSON.stringify(embeddings, null, 2));
}
```

Writes after *every single game*, and on startup loads whatever's
already on disk and skips those IDs. A failure on game 47 of 100 costs
at most one game's worth of API spend on the rerun, not the whole batch.

`buildEmbeddingText` is a small but important coupling point — this
exact string is what gets embedded, and it's stored verbatim on the
record (`embeddingText`) specifically so a surprising similarity result
can be traced back to exactly what text produced that vector, rather than
reverse-engineered from scratch.

---

## 5. `src/matching.ts` — the online, latency-sensitive logic

No LLM calls anywhere in this file — pure vector math.

```ts
export function cosineSimilarity(a: number[], b: number[]): number {
  ...
  if (normA === 0 || normB === 0) return 0;
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}
```

Returns `0` rather than `NaN` for a zero-vector edge case (division by
zero) — a small defensive detail, but one that avoids a `NaN` silently
propagating into a sort comparison and producing undefined ordering
behavior.

The decision that matters most in this file:

```ts
export const DEFAULT_MATCH_OPTIONS: MatchOptions = {
  topK: 5,
  minScore: 0.55,
};
```

`minScore` is a hard floor. Below it, a candidate is excluded entirely —
never force-fit into a top-K just because the code asked for 5 results.
On a real-money, regulated surface, showing a player a "related game"
that isn't genuinely related is a worse outcome than showing nothing.
This one line is the mechanism behind the "decline over guess" principle
stated in `CLAUDE.md`.

`sameBrandOnly` is a simple post-filter (check brand overlap before
scoring), not a partitioned index — a known, documented scaling
compromise (see ADR section 5).

---

## 6. `src/store.ts` — loads precomputed data once, at process start

```ts
export function loadStore(
  enrichedPath = "data/catalogue.enriched.json",
  embeddingsPath = "data/embeddings.json"
): CatalogueStore {
  ...
  const missing = [...games.keys()].filter((id) => !embeddings.has(id));
  if (missing.length > 0) {
    console.warn(`Warning: ${missing.length} games have no embedding...`);
  }
  return { games, embeddings };
}
```

Deliberately dumb: flat JSON files, loaded once, held in memory as `Map`s
for O(1) lookup. At hundreds-to-low-thousands of games this is trivially
fast and has zero infrastructure. The warning about games missing an
embedding is a cheap early-warning signal at startup rather than a silent
failure discovered later when a specific game's recommendations
mysteriously never appear.

---

## 7. `src/server.ts` — the actual player-facing endpoint

```ts
app.get("/recommendations/:gameId", (req, res) => {
  const gameId = String(req.params.gameId);
  const topK = req.query.limit ? Number(req.query.limit) : DEFAULT_MATCH_OPTIONS.topK;
  ...
  try {
    const recommendations = findRelated(gameId, store.games, store.embeddings, {...});
    if (recommendations.length === 0) {
      res.json({ gameId, recommendations: [], reason: "no_confident_matches" });
      return;
    }
    res.json({ gameId, recommendations });
  } catch (err) {
    if (err instanceof GameNotFoundError) {
      res.status(404).json({ error: err.message });
      return;
    }
    throw err;
  }
});
```

Three distinct response shapes, each meaning something different to the
client:
- **200 with results** — normal case.
- **200 with an empty array + `reason`** — the game exists, but nothing
  cleared the similarity bar. The client is expected to hide the
  "Because you played..." module entirely rather than render an empty
  rail — an invisible module is fine, a broken-looking one isn't.
- **404** — the game ID itself doesn't exist in the catalogue/embedding
  store.

The fallback error handler strips stack traces from any unexpected
error before it reaches the client — never leak internals to a
player-facing response, even on a genuine bug.

---

## 8. `tests/` — pure logic, zero API dependency

`tests/matching.test.ts` and `tests/server.test.ts` (17 tests total) use
hand-built fixture games and embeddings, never call `llm.ts`, and run in
under a second. This matters for two reasons: they run identically
whether or not you have an API key configured, and they're fast enough to
run on every save during development without friction. Coverage
includes: ranking order, minScore filtering, sameBrandOnly filtering,
self-exclusion, 404 on unknown ID, 200+empty-array on no confident
matches, and query-param validation (`limit` bounds).

---

## 9. `eval/` — two evals, deliberately not one blended score

`eval/enrichmentEval.ts` checks whether the *enrichment* step fabricated
things it shouldn't have — two layers:
1. **Structural** (rule-based, every record, every run): lowercase tag
   normalization, no duplicate tags, category/terminology consistency
   (a "table" game description shouldn't talk about "reels" or "scatter"
   symbols).
2. **Faithfulness** (LLM-as-judge, sampled): given the source fields and
   the enriched output, is this a reasonable inference or an unsupported
   fabrication? Sampled rather than run on the whole catalogue because
   it costs real API calls.

`eval/matchingEval.ts` checks whether the *ranking* is any good — a
completely different failure mode:
1. **Precision@5** against hand-curated relevance judgments
   (`eval/relevance_judgments.json` — you fill this in by hand after
   inspecting the real catalogue).
2. **Category-agreement proxy** — cheap, automatic, runs on the whole
   catalogue, but explicitly documented as a monitoring signal only, not
   a release gate (two slot games about different themes both being
   "slot" category tells you almost nothing about whether they're
   actually related).

Keeping these as two separate scripts (not one merged "quality score") is
deliberate — a single blended number would hide *which* stage broke when
it drops.

---

## 10. `scripts/validateCatalogue.ts` — the Part B reusable artifact

A generic CLI: point it at any JSON array + a Zod schema name, get back
schema conformance, duplicate-ID detection, and a per-field
missing-rate report:

```ts
const rates = fieldMissingRates(data);
for (const [field, rate] of Object.entries(rates).sort((a, b) => b[1] - a[1])) {
  console.log(`  ${field.padEnd(20)} ${(rate * 100).toFixed(0)}% missing`);
}
```

