/**
 * certforge-api — accounts, content, learner progress and the tutor gateway, as one process.
 *
 * Boot order matters:
 *   1. validate configuration          (fail loudly, before anything is opened)
 *   2. load + validate bundled content (a bad content edit never reaches a user)
 *   3. wait for the database, then run migrations as the app role
 *   4. only then start listening       (so /readyz is true only when requests can succeed)
 */
import { loadConfig } from "./config.js";
import { createPool, waitForDatabase } from "./db.js";
import { runMigrations } from "./migrate.js";
import { loadStore } from "./content/store.js";
import { createApp } from "./app.js";
import { gracefulShutdown } from "./runtime.js";
import { log } from "./lib.js";

try {
  const config = loadConfig();
  const store = loadStore();
  log("info", "content loaded", store.totals());

  const pool = createPool();
  await waitForDatabase(pool, { log });
  await runMigrations(pool, { log });

  const server = createApp({ pool, store, config }).listen(config.port, () => log("info", "api listening", { port: config.port }));
  gracefulShutdown(server, { name: "api", onClose: () => pool.end() });
} catch (e) {
  log("error", "api failed to start", { err: e.message });
  process.exit(1);
}
