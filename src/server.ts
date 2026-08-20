import express, { type Request, type Response, type NextFunction } from "express";
import type { CatalogueStore } from "./store.js";
import { findRelated, GameNotFoundError, DEFAULT_MATCH_OPTIONS } from "./matching.js";

export function createServer(store: CatalogueStore) {
  const app = express();
  app.use(express.json());

  app.get("/health", (_req, res) => {
    res.json({ status: "ok", gamesLoaded: store.games.size });
  });

  app.get("/recommendations/:gameId", (req: Request, res: Response) => {
    const gameId = String(req.params.gameId);
    const topK = req.query.limit ? Number(req.query.limit) : DEFAULT_MATCH_OPTIONS.topK;
    const sameBrandOnly = req.query.sameBrand === "true";

    if (!Number.isFinite(topK) || topK < 1 || topK > 20) {
      res.status(400).json({ error: "limit must be an integer between 1 and 20" });
      return;
    }

    try {
      const recommendations = findRelated(gameId, store.games, store.embeddings, {
        ...DEFAULT_MATCH_OPTIONS,
        topK,
        sameBrandOnly,
      });

      if (recommendations.length === 0) {
        // Deliberate decline: no candidate cleared the similarity bar.
        // Better to show an empty rail than a wrong recommendation on a
        // real-money page. Client is expected to hide the "Because you
        // played..." module entirely when recommendations is empty.
        res.json({
          gameId,
          recommendations: [],
          reason: "no_confident_matches",
        });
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

  // Fallback error handler - never leak stack traces to a player-facing client.
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    console.error(err);
    res.status(500).json({ error: "internal_error" });
  });

  return app;
}
