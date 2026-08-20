# ADR: Casino Game Recommender - Production Path

## Status
Proposed. This describes the target production shape; the local prototype
in this repo implements a scoped-down version of it (see README for what
was cut for the 4-hour timebox).

## Context
R&D has a working approach for recommending related games from
descriptions/metadata. Product wants a "Because you played X, you might
like..." module on a live, regulated, real-money casino site, on a page
with a latency budget. The catalogue is uneven (some records rich, many
thin/missing fields) and changes over time as games are added, removed,
and re-categorized. Multiple brands share (overlapping, not identical)
catalogues.

## Decision

### 1. Split the pipeline into an offline (batch) stage and an online (request) stage
- **Offline, scheduled/event-triggered:** LLM enrichment of thin/missing
  metadata, followed by embedding generation. Writes to a store.
- **Online, per-request:** vector similarity lookup against pre-computed
  embeddings only. No LLM call in the request path.

This is the single most important decision in this ADR. An LLM call
(even a fast one) adds 200ms-2s of unpredictable latency and a new
failure mode (provider outage, rate limit, cost spike under traffic) to a
page that has a defined latency budget and is player-facing on a
real-money surface. Vector lookup against pre-computed data is
sub-millisecond and has no external dependency at request time.

**Architecture diagram:**
```
OFFLINE (batch, on catalogue change or schedule)
  ┌──────────────┐    ┌───────────────────┐    ┌──────────────────┐
  │ Raw catalogue │ -> │ LLM enrichment    │ -> │ Embedding model   │
  │ (CMS export)  │    │ (fills thin/      │    │ (per enriched     │
  │               │    │  missing fields)  │    │  record)          │
  └──────────────┘    └───────────────────┘    └──────────────────┘
                                                          │
                                                          v
                                              ┌────────────────────┐
                                              │ Enriched catalogue  │
                                              │ + embedding vectors │
                                              │ (store)             │
                                              └────────────────────┘
                                                          │
ONLINE (per request, latency-budgeted)                   │
  ┌──────────────┐    ┌───────────────────┐    ┌─────────v─────────┐
  │ Player views  │ -> │ Recommender API   │ -> │ Vector similarity  │
  │ game page     │    │ (Node/TS service) │    │ lookup + rerank    │
  └──────────────┘    └───────────────────┘    └────────────────────┘
```

### 2. Store: start with an in-memory flat file, move to a managed vector index only when a concrete trigger is hit
For the prototype and initial production rollout, a few hundred to low
thousands of games with embeddings fit comfortably in memory (a ~1500
game catalogue at 768 dimensions is a few megabytes). Loading once at
process start and doing brute-force cosine similarity in-process is
simple, has zero additional infrastructure, and is fast enough (brute
force over low thousands of vectors is sub-millisecond).

**Trigger to revisit:** catalogue size crossing roughly 20-50k active
games (brute force cosine over that many vectors, done per-request across
many concurrent requests, starts costing meaningful CPU), or a requirement
for sub-second reflection of catalogue changes across a multi-instance
fleet without a redeploy. At that point, move to a managed vector store
(e.g. OpenSearch k-NN or a dedicated vector DB) fronted by the same API
shape, so the online service's public interface doesn't change - only
`store.ts`'s implementation would need to change.

### 3. AWS shape (since AWS is assumed available)
- **Offline enrichment/embedding job:** a scheduled or event-triggered
  Lambda (or Step Functions workflow if it needs to be broken into
  smaller steps with retries per record) triggered off catalogue-change
  events, writing enriched output + embeddings to S3.
- **Online service:** containerized (ECS Fargate or Lambda behind API
  Gateway, depending on request volume/latency-tail requirements) loading
  the S3 artifact at startup / on a refresh interval.
- **Alternative considered - SageMaker endpoint for the LLM calls:**
  rejected for this use case. SageMaker real-time endpoints make sense
  when you're hosting a custom/fine-tuned model with predictable request
  patterns; here the LLM calls are infrequent, batch, off the critical
  path, and a hosted provider API is simpler operationally with no
  endpoint to keep warm.
- **Alternative considered - synchronous enrichment on cache miss:**
  i.e., only enrich a game the first time it's requested, cache
  thereafter. Rejected as the default because it means the *first* player
  to view a newly-added or newly-thin game hits LLM latency directly.
  Acceptable as a fallback path (see failure behavior below), not as the
  primary design.

### 4. Failure behavior
- **Online service can't reach its data store at startup:** fails health
  check, doesn't come up. Standard readiness-gate behavior - never serve
  traffic with no data loaded.
- **Requested game exists but has no embedding** (e.g. added to the raw
  catalogue but the enrichment job hasn't run yet): service returns an
  empty recommendation list with a `reason` field rather than an error.
  Client hides the "Because you played..." module. A missing module is
  invisible to the player; a wrong or broken one is not.
- **No candidate clears the similarity threshold:** same behavior -
  empty list + reason, not a forced top-K of weak matches. Already
  implemented in the prototype (`minScore` in `matching.ts`).
- **Downstream LLM provider is down during the offline job:** the batch
  job fails/retries; the ONLINE service is unaffected because it doesn't
  call the LLM. Worst case, the catalogue's enrichment goes stale for
  newly added games until the job succeeds - degraded coverage, not an
  outage.

### 5. Scaling triggers
- **Catalogue size** (see store decision above) - the concrete trigger to
  move off brute-force in-memory lookup.
- **Request volume** - the online service is stateless and horizontally
  scalable behind a load balancer / API Gateway from day one; scale-out
  is a capacity decision (autoscaling policy on CPU/request latency), not
  an architecture change.
- **Multi-brand catalogue divergence** - if brands' catalogues diverge
  significantly rather than mostly overlapping, the `sameBrandOnly` filter
  implemented in the prototype may need to become a first-class
  partitioning of the embedding index per brand rather than a post-filter,
  to avoid wasted compute scoring candidates that get filtered out anyway.

### 6. What would cause us to revisit this decision
- Enrichment eval faithfulness pass rate (see `eval/enrichmentEval.ts`)
  dropping below the 90% gate on a sustained basis - signal the
  enrichment prompt or model needs rework, not that the pipeline shape is
  wrong.
- Matching eval precision@5 (see `eval/matchingEval.ts`) dropping below
  the 0.60 gate - signal to revisit the embedding model, the
  `embeddingText` construction, or the similarity threshold.
- Player-facing metrics once live: click-through rate on the
  recommendation module, and critically, the *empty-rail rate* (how often
  we show nothing because nothing cleared the bar) - a persistently high
  empty-rail rate means the threshold is too conservative or catalogue
  coverage is too thin, and is worth investigating even though it's a
  "safe" failure mode.
- A move to real-time personalization (using player history, not just the
  single viewed game) would be a different system, not an extension of
  this one - worth flagging now so it isn't assumed to be a small addition
  later.

## Consequences
- We accept that the online service can return a *stale* recommendation
  set for a newly-added game until the next enrichment run, in exchange
  for zero LLM dependency on the hot path. This is the right trade for a
  real-money, latency-budgeted surface.
- We accept the operational cost of running a separate offline job
  (rather than "just call the LLM inline") in exchange for predictable
  latency and no live dependency on an LLM provider's availability/cost
  during peak traffic.
- We accept brute-force in-memory similarity search now, with a known,
  concrete trigger to move to a managed vector index later, rather than
  over-building index infrastructure for a catalogue size that doesn't
  need it yet.
