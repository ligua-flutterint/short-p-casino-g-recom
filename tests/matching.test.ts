import { describe, it, expect } from "vitest";
import { cosineSimilarity, findRelated, GameNotFoundError } from "../src/matching.js";
import type { EnrichedGame } from "../src/types.js";

function fixtureGame(id: string, overrides: Partial<EnrichedGame> = {}): EnrichedGame {
  return {
    id,
    title: `Game ${id}`,
    provider: "Silverleaf Studios",
    category: "slot",
    enrichedDescription: "A fictional slot game.",
    enrichedTheme: "Fantasy",
    enrichedTags: ["fantasy", "free spins"],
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

describe("cosineSimilarity", () => {
  it("returns 1 for identical vectors", () => {
    expect(cosineSimilarity([1, 0, 0], [1, 0, 0])).toBeCloseTo(1);
  });

  it("returns 0 for orthogonal vectors", () => {
    expect(cosineSimilarity([1, 0], [0, 1])).toBeCloseTo(0);
  });

  it("returns -1 for opposite vectors", () => {
    expect(cosineSimilarity([1, 0], [-1, 0])).toBeCloseTo(-1);
  });

  it("throws on dimension mismatch", () => {
    expect(() => cosineSimilarity([1, 0], [1, 0, 0])).toThrow(/dimension mismatch/);
  });

  it("returns 0 for a zero vector rather than NaN", () => {
    expect(cosineSimilarity([0, 0], [1, 1])).toBe(0);
  });
});

describe("findRelated", () => {
  const games = new Map([
    ["a", fixtureGame("a")],
    ["b", fixtureGame("b")],
    ["c", fixtureGame("c")],
    ["d", fixtureGame("d")],
  ]);

  it("throws GameNotFoundError for unknown source game", () => {
    const embeddings = new Map([["a", [1, 0]]]);
    expect(() => findRelated("nope", games, embeddings)).toThrow(GameNotFoundError);
  });

  it("excludes the source game from its own results", () => {
    const embeddings = new Map([
      ["a", [1, 0]],
      ["b", [1, 0]], // identical - would be top match
      ["c", [0, 1]],
    ]);
    const results = findRelated("a", games, embeddings, { topK: 5, minScore: -1 });
    expect(results.every((r) => r.gameId !== "a")).toBe(true);
  });

  it("ranks by descending similarity", () => {
    const embeddings = new Map([
      ["a", [1, 0]],
      ["b", [0.9, 0.1]], // close
      ["c", [0, 1]], // orthogonal
    ]);
    const results = findRelated("a", games, embeddings, { topK: 5, minScore: -1 });
    expect(results[0].gameId).toBe("b");
  });

  it("filters out matches below minScore (decline weak recommendations)", () => {
    const embeddings = new Map([
      ["a", [1, 0]],
      ["b", [0, 1]], // orthogonal, score ~0
    ]);
    const results = findRelated("a", games, embeddings, { topK: 5, minScore: 0.5 });
    expect(results).toHaveLength(0);
  });

  it("respects topK", () => {
    const embeddings = new Map([
      ["a", [1, 0]],
      ["b", [0.99, 0.01]],
      ["c", [0.98, 0.02]],
      ["d", [0.97, 0.03]],
    ]);
    const results = findRelated("a", games, embeddings, { topK: 2, minScore: -1 });
    expect(results).toHaveLength(2);
  });

  it("respects sameBrandOnly filter", () => {
    const brandedGames = new Map([
      ["a", fixtureGame("a", { brandAvailability: ["Bally Casino"] })],
      ["b", fixtureGame("b", { brandAvailability: ["Monopoly Casino"] })],
      ["c", fixtureGame("c", { brandAvailability: ["Bally Casino"] })],
    ]);
    const embeddings = new Map([
      ["a", [1, 0]],
      ["b", [0.99, 0.01]],
      ["c", [0.98, 0.02]],
    ]);
    const results = findRelated("a", brandedGames, embeddings, {
      topK: 5,
      minScore: -1,
      sameBrandOnly: true,
    });
    expect(results.map((r) => r.gameId)).toEqual(["c"]);
  });
});
