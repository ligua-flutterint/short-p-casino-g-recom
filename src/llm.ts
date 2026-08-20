import OpenAI from "openai";
import "dotenv/config";

const apiKey = process.env.OPENAI_API_KEY;

function client(): OpenAI {
  if (!apiKey) {
    throw new Error(
      "OPENAI_API_KEY is not set. Get a key at https://platform.openai.com/api-keys " +
        "and put it in a .env file (see .env.example)."
    );
  }
  return new OpenAI({ apiKey });
}

const GENERATION_MODEL = "gpt-4o-mini";
const EMBEDDING_MODEL = "text-embedding-3-small";

/** Calls the generation model and expects raw JSON back. */
export async function generateJSON<T>(prompt: string): Promise<T> {
  const result = await withRetry(() =>
    client().chat.completions.create({
      model: GENERATION_MODEL,
      messages: [{ role: "user", content: prompt }],
      response_format: { type: "json_object" },
      temperature: 0.9,
    })
  );
  const text = result.choices[0]?.message?.content ?? "";
  try {
    return JSON.parse(text) as T;
  } catch (err) {
    throw new Error(
      `Failed to parse model output as JSON. Raw output:\n${text.slice(0, 500)}`
    );
  }
}

/** Returns a single embedding vector for a piece of text. */
export async function embed(text: string): Promise<number[]> {
  const result = await withRetry(() =>
    client().embeddings.create({
      model: EMBEDDING_MODEL,
      input: text,
    })
  );
  return result.data[0].embedding;
}

/**
 * Retries transient API failures (rate limit, server overload) with
 * exponential backoff.
 */
async function withRetry<T>(fn: () => Promise<T>, maxAttempts = 5): Promise<T> {
  let lastErr: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      const status = (err as { status?: number })?.status;
      const retryable = status === 429 || status === 500 || status === 503;
      if (!retryable || attempt === maxAttempts) throw err;
      const delayMs = Math.min(2000 * 2 ** (attempt - 1), 30000);
      console.log(
        `  (status ${status}, retrying in ${delayMs / 1000}s - attempt ${attempt}/${maxAttempts})`
      );
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
  throw lastErr;
}
