# Bally's Game Recommender - Take-Home

A locally runnable "Because you played X, you might like..." service:
fictional catalogue generation, offline LLM enrichment of thin metadata,
embedding-based semantic matching, and a small TypeScript API in front of
it. See `ADR.md` for the production architecture and reasoning, and
`CLAUDE.md` for the Part B reusable artifact writeup.

## Quick start

```bash
npm install
cp .env.example .env
# Add an OpenAI key to .env - get one at https://platform.openai.com/api-keys
# (requires a small payment method top-up, e.g. $5)

npm run gen:catalogue     # generates ~100 fictional games -> data/catalogue.raw.json
npm run gen:enrich        # enriches thin records + computes embeddings -> data/catalogue.enriched.json, data/embeddings.json
npm run dev                # starts the API on http://localhost:3000

curl http://localhost:3000/recommendations/game_0001
curl "http://localhost:3000/recommendations/game_0001?limit=3&sameBrand=true"
```

Run tests (no API key needed - pure logic + fixtures):
```bash
npm test
```

Run evals (needs the generated catalogue; enrichment eval needs an API
key for the faithfulness sample):
```bash
npm run eval:matching       # precision@k (needs eval/relevance_judgments.json - see below) + proxy metric
npm run eval:enrichment     # structural checks + LLM-judged faithfulness sample
```

To get a meaningful `precision@k` from `eval:matching`, copy
`eval/relevance_judgments.example.json` to `eval/relevance_judgments.json`
and hand-label ~10-15 source games with which candidates are genuinely
related, after inspecting your generated catalogue. Instructions are in
the file.

Validate any catalogue-shaped JSON file (the Part B artifact):
```bash
npx tsx scripts/validateCatalogue.ts data/catalogue.raw.json --schema=raw
npx tsx scripts/validateCatalogue.ts data/catalogue.enriched.json --schema=enriched
```

## Approach

**Game schema** (`src/types.ts`): core identity fields (id, title,
provider, category) are always required; everything requiring editorial
effort (description, theme, tags, volatility, rtp, features) is optional.
The catalogue generator deliberately produces four data-quality tiers
(rich/typical/thin/near-empty, see `scripts/generateCatalogue.ts`) so the
enrichment step actually has something to do, rather than generating
uniformly clean synthetic data that wouldn't exercise the rest of the
exercise.

**Two distinct AI stages, deliberately separated in time:**
1. *Enrichment* (`scripts/enrichCatalogue.ts`) - offline, batch, fills
   missing/thin fields, tags provenance per field.
2. *Matching* (`src/matching.ts`) - online, pure vector similarity, no
   LLM call. This split is the central production decision - see ADR
   section 1.

**Decline behavior:** below-threshold matches and unknown/unembedded
games return an explicit empty result with a `reason`, not a forced
top-K. See `src/server.ts` and the corresponding tests.

## What I intentionally left out (given the 4-hour box)
- **No real vector store / persistence layer** - flat JSON files loaded
  into memory at startup. Fine at this catalogue size; ADR section 2
  states the concrete trigger to change this.
- **No caching/rate-limiting/auth layer on the API** - would add before
  any real traffic, omitted here since the brief says not to build actual
  infra.
- **No incremental enrichment** (re-running `gen:enrich` re-enriches
  everything rather than only changed/new records) - fine for a ~100 game
  prototype, would need a diffing step against previously enriched output
  before this scales to a real catalogue-refresh cadence.
- **`sameBrandOnly` is a post-filter, not a partitioned index** - noted
  as a scaling trigger in the ADR rather than solved now.
- **No LLM-based query rewriting/reranking on top of embeddings** - kept
  matching to pure cosine similarity; a reranking pass is a reasonable
  next iteration but adds latency/cost that should be justified with eval
  data first, not assumed.

## Assumptions
- "Related games" means catalogue-content similarity (theme, category,
  features), not personalized-to-player-history recommendations - the
  brief's example ("Because you played X, you might like...") is
  single-item-anchored, not a personalization system.
- A declined/empty recommendation set is an acceptable, even preferred,
  outcome over a low-confidence one, given the regulated real-money
  context - this shaped both the matching threshold and the failure
  behavior in the ADR.
- AWS is the target cloud (per the brief's allowance), but the design
  doesn't hard-couple to AWS-specific primitives anywhere in the code
  itself - only the ADR's proposed deployment shape references AWS
  services.

## Time allocation (~4 hours)
- Schema + scaffold: ~20 min
- Catalogue generator + enrichment pipeline: ~75 min
- Matching logic + API + decline behavior: ~50 min
- Tests: ~30 min
- Evals (both stages): ~40 min
- ADR: ~30 min
- Part B artifact + README: ~15 min


