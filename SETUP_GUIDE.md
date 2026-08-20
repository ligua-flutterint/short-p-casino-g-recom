# Setup Guide — Bally's Game Recommender

Tested end-to-end on Windows (Command Prompt) with a portable, no-install
Node.js and an OpenAI API key. If you're on a machine that allows a
normal Node install, skip straight to step 3.

## 1. Get Node.js running (no-admin-rights version)

If you can install Node normally, just install the LTS release from
[nodejs.org](https://nodejs.org) and skip to step 2.

If you're on a locked-down machine with no install permissions:

1. Go to [nodejs.org/en/download](https://nodejs.org/en/download), and
   under the download table pick **Windows (zip)** for x64 — not the
   `.msi` installer.
2. Extract the zip to a folder you own, e.g. `C:\Users\<you>\nodejs-runtime`.
   Use a name that's clearly *not* going to be confused with a project
   folder — this avoids a real mix-up we hit during setup where the
   Node runtime folder and a project folder both landed under a folder
   named `node`.
3. In Command Prompt, point this session at it:
   ```
   set PATH=C:\Users\<you>\nodejs-runtime\node-vXX.X.X-win-x64;%PATH%
   ```
4. Verify: `node --version` and `npm --version` should both print version
   numbers.
5. **Note:** this only affects the current terminal window. Every new
   Command Prompt window needs that `set PATH=...` line run again, or
   you'll get `'node' is not recognized...` errors.
6. If PowerShell blocks `npm` with a script-execution-policy error
   ("File ... npm.ps1 cannot be loaded... not digitally signed"), either
   call `npm.cmd` explicitly instead of `npm`, or just use Command Prompt
   instead of PowerShell — cmd.exe has no such restriction.

## 2. Approve esbuild's install script

Modern npm blocks post-install scripts by default. This project's test
runner depends on `esbuild`, which needs its post-install step to run:

```
npm install
npm approve-scripts esbuild@0.28.2
```

(If `npm approve-scripts --allow-scripts-pending` alone doesn't work, use
the exact package name as shown above — that's the form that actually
approves it.)

## 3. Get an OpenAI API key with billing enabled

1. Go to [platform.openai.com/api-keys](https://platform.openai.com/api-keys),
   sign in, click **Create new secret key**, and **copy it immediately**
   — OpenAI only shows the full key once.
2. Go to **Settings → Billing** and add a payment method with a small
   top-up (e.g. $5). The free trial tier is too restrictive for this
   exercise's ~200 combined API calls; a paid key with even a few
   dollars of credit handles it with room to spare — actual cost for
   generating + enriching + embedding ~100 games is well under $1.
3. **Security note:** never paste a real API key into a chat window,
   terminal command you're about to screenshot, or anywhere else that
   might get shared or logged. If a key is ever exposed like that,
   revoke it immediately from the API keys page and generate a fresh one.

## 4. Set up the project

```
npm install
copy .env.example .env
notepad .env
```

In the `.env` file, paste your key after `OPENAI_API_KEY=` (no quotes,
no spaces), save, and close.

## 5. Verify the install

```
npm test
```

Expect: `Test Files 2 passed (2)`, `Tests 17 passed (17)`. This uses
fixture data only — no API key or network calls needed, so it's a fast
way to confirm the toolchain itself is healthy before spending any API
budget.

## 6. Generate the catalogue and run enrichment

```
mkdir data
npm run gen:catalogue
npm run gen:enrich
```

- `gen:catalogue` generates ~100 fictional games across 4 deliberate
  data-quality tiers (rich/typical/thin/near-empty). Takes under a
  minute.
- `gen:enrich` fills in missing metadata for thin/typical/near-empty
  games and computes embeddings for all 100. Takes a few minutes (~150
  total API calls). If it fails partway through for any reason, just
  rerun the same command — it resumes from where it left off instead of
  starting over.

Expect to see, at the end:
```
Wrote 100 enriched games and embeddings to data/
```

## 7. Start the service

```
npm run dev
```

Expect:
```
Recommender service listening on http://localhost:3000
Loaded 100 games, 100 embeddings
Try: curl http://localhost:3000/recommendations/game_0001
```

Leave this terminal window running. Open a **second** Command Prompt
window for the next step.

## 8. Try it — three real examples

These are actual verified outputs from a real run against a real
OpenAI-generated catalogue, not illustrative examples.

**A normal recommendation** — a thematically clustered result:
```
curl http://localhost:3000/recommendations/game_0001
```
```json
{"gameId":"game_0001","recommendations":[
  {"gameId":"game_0046","title":"Mystic Forest Quest","score":0.887},
  {"gameId":"game_0026","title":"Mystical Forest Quest","score":0.871},
  {"gameId":"game_0016","title":"Mystic Oak Slots","score":0.83},
  {"gameId":"game_0036","title":"Mystic Valley","score":0.813},
  {"gameId":"game_0056","title":"Mystic Horizon","score":0.804}
]}
```
`game_0001` ("Mystic Forest Adventure") pulls back a tight cluster of
other forest/mystic-themed games, all scoring 0.8+ — the embedding
matching is picking up genuine thematic similarity, not just category.

**A different theme cluster** — card/poker games:
```
curl http://localhost:3000/recommendations/game_0100
```
```json
{"gameId":"game_0100","recommendations":[
  {"gameId":"game_0005","title":"Royal Flush Poker","score":0.683},
  {"gameId":"game_0080","title":"Casino Royale Showdown","score":0.682},
  {"gameId":"game_0017","title":"High Stakes Poker","score":0.619},
  {"gameId":"game_0014","title":"Race to Riches","score":0.618},
  {"gameId":"game_0019","title":"Roulette Royale","score":0.606}
]}
```
`game_0100` ("Casino Royale Poker") clusters with other poker/high-stakes
games. Note the lower scores (0.6–0.68) compared to the "Mystic" cluster
above — a real, informative difference in match confidence, not noise.

**The decline path** — an unknown game ID:
```
curl http://localhost:3000/recommendations/not_a_real_id
```
```json
{"error":"Game not found: not_a_real_id"}
```
Returns a clean `404` with no stack trace or internal detail leaked —
confirms the error handling in `src/server.ts` works as designed.

## 9. Run the evals (optional but recommended before submitting)

```
npm run eval:enrichment
```
Runs structural checks on every enriched record plus an LLM-judged
faithfulness sample. Costs a small number of additional API calls.

```
copy eval\relevance_judgments.example.json eval\relevance_judgments.json
```
Then open the copied file, look at a handful of games in
`data\catalogue.enriched.json`, and hand-label 10–15
`sourceGameId → relevantGameIds` pairs based on what you'd genuinely
consider related. Then:
```
npm run eval:matching
```
gives you a real precision@5 number against your own judgment, not just
the automatic category-agreement proxy.

