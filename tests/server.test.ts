import { describe, it, expect } from "vitest";
import request from "supertest";
import { createServer } from "../src/server.js";
import type { EnrichedGame } from "../src/types.js";

function fixtureGame(id: string, overrides: Partial<EnrichedGame> = {}): EnrichedGame {
  return {
    id,
    title: `Game ${id}`,
    provider: "Silverleaf Studios",
    category: "slot",
    enrichedDescription: "A fictional slot game.",
    enrichedTheme: "Fantasy",
    enrichedTags: ["fantasy"],
    enrichedVolatility: "medium",
    enrichmentProvenance: {
      description: "source",
      theme: "source",
      tags: "source",
      volatility: "source",
    },
    embeddingText: "fixture",
    ...overrides,
  };
}

function buildTestStore() {
  const games = new Map([
    ["a", fixtureGame("a")],
    ["b", fixtureGame("b")],
    ["c", fixtureGame("c")],
  ]);
  const embeddings = new Map([
    ["a", [1, 0]],
    ["b", [0.95, 0.05]], // similar to a
    ["c", [0, 1]], // dissimilar to a
  ]);
  return { games, embeddings };
}

describe("GET /health", () => {
  it("reports the number of loaded games", async () => {
    const app = createServer(buildTestStore());
    const res = await request(app).get("/health");
    expect(res.status).toBe(200);
    expect(res.body.gamesLoaded).toBe(3);
  });
});

describe("GET /recommendations/:gameId", () => {
  it("returns ranked recommendations for a known game", async () => {
    const app = createServer(buildTestStore());
    const res = await request(app).get("/recommendations/a");
    expect(res.status).toBe(200);
    expect(res.body.recommendations[0].gameId).toBe("b");
  });

  it("returns 404 for an unknown game id", async () => {
    const app = createServer(buildTestStore());
    const res = await request(app).get("/recommendations/does-not-exist");
    expect(res.status).toBe(404);
  });

  it("declines gracefully (200 + empty array) when nothing clears the similarity bar", async () => {
    const games = new Map([
      ["a", fixtureGame("a")],
      ["c", fixtureGame("c")],
    ]);
    const embeddings = new Map([
      ["a", [1, 0]],
      ["c", [0, 1]], // orthogonal - below default minScore
    ]);
    const app = createServer({ games, embeddings });
    const res = await request(app).get("/recommendations/a");
    expect(res.status).toBe(200);
    expect(res.body.recommendations).toEqual([]);
    expect(res.body.reason).toBe("no_confident_matches");
  });

  it("rejects an invalid limit query param", async () => {
    const app = createServer(buildTestStore());
    const res = await request(app).get("/recommendations/a?limit=999");
    expect(res.status).toBe(400);
  });

  it("respects the limit query param", async () => {
    const app = createServer(buildTestStore());
    const res = await request(app).get("/recommendations/a?limit=1");
    expect(res.status).toBe(200);
    expect(res.body.recommendations).toHaveLength(1);
  });
});
