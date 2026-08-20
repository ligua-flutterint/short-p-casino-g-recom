import "dotenv/config";
import { createServer } from "./server.js";
import { loadStore } from "./store.js";

const PORT = process.env.PORT ? Number(process.env.PORT) : 3000;

const store = loadStore();
const app = createServer(store);

app.listen(PORT, () => {
  console.log(`Recommender service listening on http://localhost:${PORT}`);
  console.log(`Loaded ${store.games.size} games, ${store.embeddings.size} embeddings`);
  console.log(`Try: curl http://localhost:${PORT}/recommendations/game_0001`);
});
